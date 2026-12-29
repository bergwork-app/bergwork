//! Ganzer Anmeldeablauf gegen einen kleinen Entra-Nachbau (Authorize-Redirect, Token mit PKCE-Prüfung, Refresh,
//! OpenID-Discovery, Zustimmungsrichtlinien). Der „Browser“ folgt dem Redirect selbst.
//!
//! Die Fehlerantworten sind die echten von Microsoft (Stand 18.11.2026):
//! - Rückkehr von „Administratorgenehmigung erforderlich“ → „ohne Zustimmung zurückkehren“:
//!   `?error=access_denied&error_subcode=cancel&state=…` – ohne `error_description`, ohne AADSTS-Code.
//! - Token-Endpunkt bei fehlender Zustimmung: `invalid_grant` mit „AADSTS65001: The user or administrator has not
//!   consented to use the application …“.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};

use super::log::LOG_FILE;
use super::oauth::{dec, parse_query};
use super::store::Chunked;
use super::*;

const AADSTS65001: &str = "AADSTS65001: The user or administrator has not consented to use the application with ID '11111111-2222-3333-4444-555555555555' named 'berg:work Projects'. Send an interactive authorization request for this user and resource. Trace ID: 0000aaaa-11bb-cccc-dd22-eeeeee333333";

#[derive(Default)]
struct Entra {
    tenant: String,
    email: String,
    /// Admin-Berechtigungen kann nur ein Admin freigeben (großzügige Firma: Nutzer dürfen den Rest selbst)
    admin_blocked: bool,
    /// Microsoft lässt Nutzer *gar nicht* zustimmen (unverifizierter Herausgeber, Empfehlung „nur verifizierte
    /// Herausgeber“) – jede Anmeldung kehrt mit diesem Redirect zurück (Query ohne `state`)
    block_all: Option<&'static str>,
    /// Nutzer dürfen nur Konto/Profil selbst freigeben, alles andere braucht die IT (Mail, Kalender, Dateien …)
    signin_only: bool,
    codes: HashMap<String, (String, String, String)>, // code → (challenge, redirect, scope)
    consented: Vec<String>,
    authorize_calls: Vec<String>,
    /// Query jedes Authorize-Aufrufs (Scopes, Hinweise)
    authorize_queries: Vec<HashMap<String, String>>,
    token_calls: Vec<String>,
    refresh_ok: bool,
    /// Ein Administrator hat über /adminconsent für den ganzen Mandanten zugestimmt (`.default`)
    admin_consented: bool,
    /// Token-Tausch scheitert an fehlender Zustimmung (z. B. widerrufen zwischen Redirect und Tausch)
    exchange_consent_error: bool,
    /// Person lehnt im Zustimmungsfenster ab (persönliches Konto)
    declines: bool,
    /// Refresh-Tokens so lang wie bei echten Firmenkonten (> 1280 Zeichen, Windows-Grenze)
    long_rt: bool,
    /// Berechtigungen, die die IT nachträglich zurückgenommen hat (Erneuern damit → AADSTS65001)
    revoked: Vec<String>,
    /// `wids` im ID-Token (App-Manifest `groupMembershipClaims: DirectoryRole`); None = Claim fehlt
    wids: Option<Vec<String>>,
    /// Nachsichtiger Server (#382, wie der Mock vor dem Fix): nicht erteilte Rechte kommen nicht als AADSTS65001,
    /// sondern als 200 mit nur dem Erteilten
    lenient: bool,
    /// Rechte, die der Mandant zusätzlich zur Liste erteilt hat (z. B. früher angefragte, heute abgedeckte) – `.default`
    /// liefert sie mit
    extra_granted: Vec<String>,
    /// Aufrufe von `/adminconsent` (Mandant)
    admin_consent_calls: Vec<String>,
    /// Refresh-Tokens, mit denen erneuert wurde (welches Konto?)
    refreshed_with: Vec<String>,
}

impl Entra {
    /// Refresh-Token je Konto (Adresse am Ende, damit der Nachbau weiß, wessen Token es ist)
    fn rt(&self) -> String {
        if self.long_rt {
            format!("rt-1.{}~{}", "0.AXwA-abcDEF_123".repeat(240), self.email)
        } else {
            format!("rt-1~{}", self.email)
        }
    }
}

const OIDC: &[&str] = &["openid", "profile", "offline_access"];

fn serve(entra: Arc<Mutex<Entra>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let host = format!("http://127.0.0.1:{port}");
    let h = host.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let entra = entra.clone();
            let host = h.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut len = 0usize;
                loop {
                    let mut h = String::new();
                    reader.read_line(&mut h).unwrap();
                    if h.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0u8; len];
                reader.read_exact(&mut body).unwrap();
                let target = line.split_whitespace().nth(1).unwrap().to_string();
                let (status, headers, out) = handle(&entra, &host, &target, &String::from_utf8_lossy(&body));
                let mut s = stream;
                let _ = write!(s, "HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{out}", out.len());
            });
        }
    });
    host
}

/// Objekt-ID aus dem Namen vor dem @ (Domainwechsel = dasselbe Konto, anderer Name = anderes Konto)
fn oid_of(email: &str) -> String {
    format!("oid-{}", email.split('@').next().unwrap_or_default())
}

fn id_token(tenant: &str, email: &str, wids: Option<&Vec<String>>) -> String {
    let mut claims = serde_json::json!({ "tid": tenant, "oid": oid_of(email), "name": "Alex Weber", "preferred_username": email });
    if let Some(w) = wids {
        claims["wids"] = serde_json::json!(w);
    }
    format!("e30.{}.", URL_SAFE_NO_PAD.encode(claims.to_string()))
}

fn handle(entra: &Arc<Mutex<Entra>>, host: &str, target: &str, body: &str) -> (String, String, String) {
    let mut e = entra.lock().unwrap();
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let json = "Content-Type: application/json\r\n".to_string();
    if path.ends_with("/v2.0/.well-known/openid-configuration") {
        let domain = path.trim_start_matches('/').split('/').next().unwrap_or_default();
        if domain == "firma.example" {
            let issuer = format!("{host}/{}/v2.0", e.tenant);
            return ("200 OK".into(), json, serde_json::json!({ "issuer": issuer }).to_string());
        }
        return ("400 Bad Request".into(), json, serde_json::json!({ "error": "invalid_tenant" }).to_string());
    }
    if path.ends_with("/v2.0/adminconsent") {
        // Administratorzustimmung (`.default`): nur Rollen aus `CONSENT_ROLES` dürfen; sonst „Genehmigung erforderlich“
        // → zurück ohne Zustimmung, so wie Microsoft es schickt
        let q = parse_query(query);
        e.admin_consent_calls.push(path.trim_start_matches('/').split('/').next().unwrap_or_default().to_string());
        let (redirect, state) = (q["redirect_uri"].clone(), q["state"].clone());
        let admin = e.wids.as_ref().is_some_and(|w| w.iter().any(|r| oauth::CONSENT_ROLES.contains(&r.as_str())));
        if admin && !e.declines {
            e.admin_consented = true;
            return ("302 Found".into(), format!("Location: {redirect}?admin_consent=True&tenant={}&state={state}\r\n", e.tenant), String::new());
        }
        return ("302 Found".into(), format!("Location: {redirect}?error=access_denied&error_subcode=cancel&state={state}\r\n"), String::new());
    }
    if path.ends_with("/oauth2/v2.0/authorize") {
        let q = parse_query(query);
        e.authorize_calls.push(path.to_string());
        e.authorize_queries.push(q.clone());
        let scope = q["scope"].clone();
        let redirect = q["redirect_uri"].clone();
        let state = q["state"].clone();
        let wanted: Vec<&str> = scope.split(' ').filter(|x| !OIDC.contains(x)).collect();
        let deny = |loc: String| ("302 Found".to_string(), format!("Location: {loc}\r\n"), String::new());
        // so kommt Microsofts „ohne Zustimmung zurückkehren“ wirklich an: ohne Beschreibung
        let cancel = format!("{redirect}?error=access_denied&error_subcode=cancel&state={state}");
        if let Some(q) = e.block_all.filter(|_| !e.admin_consented) {
            return deny(format!("{redirect}?{q}&state={state}"));
        }
        if e.signin_only && !e.admin_consented && wanted.iter().any(|w| *w != "User.Read") {
            return deny(cancel);
        }
        if e.admin_blocked && !e.admin_consented && wanted.iter().any(|w| ADMIN_ONLY.contains(w)) {
            return deny(cancel);
        }
        if e.declines {
            return deny(cancel);
        }
        let code = format!("code-{}", e.codes.len() + 1);
        e.codes.insert(code.clone(), (q["code_challenge"].clone(), redirect.clone(), scope));
        return ("302 Found".into(), format!("Location: {redirect}?code={code}&state={state}\r\n"), String::new());
    }
    if path.ends_with("/oauth2/v2.0/token") {
        let f = parse_query(body);
        e.token_calls.push(format!("{} {}", path, f["grant_type"]));
        let scope_of = |s: &str| s.split(' ').filter(|x| !OIDC.contains(x)).map(String::from).collect::<Vec<_>>();
        let ok = |e: &Entra, scopes: Vec<String>| {
            let body = serde_json::json!({ "access_token": format!("at-{}", e.token_calls.len()), "refresh_token": e.rt(), "id_token": id_token(&e.tenant, &e.email, e.wids.as_ref()), "expires_in": 3600, "scope": scopes.join(" ") });
            ("200 OK".to_string(), "Content-Type: application/json\r\n".to_string(), body.to_string())
        };
        let bad = |code: &str, desc: &str| ("400 Bad Request".to_string(), "Content-Type: application/json\r\n".to_string(), serde_json::json!({ "error": code, "error_description": desc, "error_codes": [65001] }).to_string());
        match f["grant_type"].as_str() {
            "authorization_code" => {
                let Some((challenge, redirect, scope)) = e.codes.remove(&f["code"]) else { return bad("invalid_grant", "AADSTS70008 code") };
                if e.exchange_consent_error {
                    return bad("invalid_grant", AADSTS65001);
                }
                if URL_SAFE_NO_PAD.encode(Sha256::digest(f["code_verifier"].as_bytes())) != challenge {
                    return bad("invalid_grant", "AADSTS501481 verifier");
                }
                if f["redirect_uri"] != redirect {
                    return bad("invalid_grant", "AADSTS50011 redirect");
                }
                let granted = scope_of(&scope);
                e.consented.extend(granted.iter().cloned());
                return ok(&e, granted);
            }
            "refresh_token" => {
                let want = scope_of(&dec(&f["scope"]));
                let rt = f["refresh_token"].clone();
                if !e.refresh_ok || !rt.starts_with("rt-1") {
                    return bad("invalid_grant", "AADSTS700082: The refresh token has expired due to inactivity.");
                }
                e.refreshed_with.push(rt.rsplit('~').next().unwrap_or_default().to_string());
                // Antwort für das Konto dieses Refresh-Tokens (nicht für das zuletzt angemeldete)
                let owner = rt.rsplit('~').next().unwrap_or_default().to_string();
                let mut e2 = Entra { tenant: e.tenant.clone(), email: owner, wids: e.wids.clone(), long_rt: e.long_rt, token_calls: e.token_calls.clone(), ..Default::default() };
                if !e.email.is_empty() && oid_of(&e.email) == oid_of(&e2.email) {
                    // Adresse geändert (UPN), dasselbe Konto
                    e2.email = e.email.clone();
                }
                let all: Vec<String> = oauth::SCOPES_WORK.iter().map(|s| s.to_string()).chain(e.extra_granted.iter().cloned()).collect();
                let granted_now = |e: &Entra| -> Vec<String> { (if e.admin_consented { all.clone() } else { e.consented.clone() }).into_iter().filter(|s| !e.revoked.contains(s)).collect() };
                if want.iter().any(|w| w == oauth::SCOPE_DEFAULT) {
                    let g = granted_now(&e);
                    if g.is_empty() {
                        return bad("invalid_grant", AADSTS65001);
                    }
                    return ok(&e2, g);
                }
                if e.lenient && !e.admin_consented {
                    let g: Vec<String> = want.iter().filter(|w| e.consented.contains(w)).cloned().collect();
                    return ok(&e2, g);
                }
                if want.iter().any(|w| e.revoked.contains(w)) || (!e.admin_consented && want.iter().any(|w| !e.consented.contains(w))) {
                    return bad("invalid_grant", AADSTS65001);
                }
                if e.admin_consented && want.iter().any(|w| !all.contains(w) && !e.consented.contains(w)) {
                    return bad("invalid_grant", AADSTS65001);
                }
                return ok(&e2, want);
            }
            _ => return bad("unsupported_grant_type", ""),
        }
    }
    ("404 Not Found".into(), String::new(), String::new())
}

fn entra(tenant: &str) -> Entra {
    Entra { tenant: tenant.into(), email: if tenant == MSA_TENANT_ID { "alex@outlook.com".into() } else { "alex@firma.example".into() }, refresh_ok: true, ..Default::default() }
}

fn auth(host: &str, tenant: &str) -> (Auth, std::path::PathBuf) {
    auth_with(host, tenant, Box::new(MemoryStore::default()))
}

fn auth_with(host: &str, tenant: &str, store: Box<dyn TokenStore>) -> (Auth, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("bergwork-auth-{}-{}", std::process::id(), oauth::random_string(4)));
    std::fs::create_dir_all(&dir).unwrap();
    let a = Auth::new(&dir, store);
    *a.cfg.lock().unwrap() = AuthConfig { client_id: "11111111-2222-3333-4444-555555555555".into(), tenant_id: tenant.into(), authority_host: host.into(), ..Default::default() };
    (a, dir)
}

fn browser(url: &str) -> Result<(), String> {
    follow_without_browser(url)
}

fn loopback(_: &AuthConfig) -> Result<Box<dyn RedirectReceiver>, AuthError> {
    Ok(Box::new(Loopback::bind(None)?))
}

fn scopes_of(q: &HashMap<String, String>) -> Vec<String> {
    q["scope"].split(' ').filter(|x| !OIDC.contains(x)).map(String::from).collect()
}

const ADMIN: &str = "ChannelMessage.Read.All";
/// Rechte, die laut Microsoft nur ein Administrator freigeben kann
const ADMIN_ONLY: &[&str] = &["TeamMember.Read.All", "TeamMember.ReadWrite.All", "Channel.Create", "Channel.Delete.All", "ChannelMessage.Read.All", "ChannelMessage.ReadWrite"];
/// Was bestehende Büros heute erteilt haben: die App-Registrierung bis 0.1.92 (`.default`), ohne die beiden Rechte, die
/// vorher nur als stille Stufe angefragt wurden (TeamMember.ReadWrite.All, Channel.Delete.All)
const TODAYS_REGISTRATION: &[&str] = &["User.Read", "Mail.ReadWrite", "Mail.Send", "MailboxSettings.Read", "Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite", "Files.ReadWrite.All", "Mail.ReadWrite.Shared", "Mail.Send.Shared", "Calendars.ReadWrite.Shared", "Contacts.ReadWrite.Shared", "Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Send", "Chat.ReadWrite", "Notes.ReadWrite.All", "Sites.Read.All", "TeamMember.Read.All", "Channel.Create", "ChannelMessage.Read.All", "ChannelMessage.ReadWrite", "Sites.Manage.All"];
/// Was Nutzer bis 0.1.x in großzügigen Firmen selbst freigeben konnten (frühere Nutzer-Stufe)
const OLD_USER_TIER: &[&str] = &["User.Read", "Mail.ReadWrite", "Mail.Send", "MailboxSettings.Read", "Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite", "Files.ReadWrite.All", "Mail.ReadWrite.Shared", "Mail.Send.Shared", "Calendars.ReadWrite.Shared", "Contacts.ReadWrite.Shared", "Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Send", "Chat.ReadWrite", "Notes.ReadWrite.All", "Sites.Read.All"];

// ---------------------------------------------------------------- Firmenkonto, Freigabe schon da

#[test]
fn stage_one_asks_only_for_the_account_and_the_rest_comes_silently() {
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(Some("alex@firma.example"), &browser, &loopback).unwrap();
    let calls = e.lock().unwrap();
    // genau ein Browser-Schritt, nur Konto und Mandant
    assert_eq!(calls.authorize_calls, vec!["/common/oauth2/v2.0/authorize"]);
    assert_eq!(scopes_of(&calls.authorize_queries[0]), vec!["User.Read"]);
    assert_eq!(calls.authorize_queries[0]["login_hint"], "alex@firma.example");
    assert_eq!(calls.authorize_queries[0]["prompt"], "select_account");
    // Stufe 2 still im Heimatmandanten
    assert_eq!(calls.token_calls.last().unwrap(), "/t-firma/oauth2/v2.0/token refresh_token");
    drop(calls);
    for s in ["Mail.ReadWrite", "Files.ReadWrite.All", "Chat.ReadWrite", ADMIN] {
        assert!(account.scopes.contains(&s.to_string()), "{s}");
    }
    assert!(a.pending().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn work_account_login_refresh_logout() {
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "organizations");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert_eq!(account.email, "alex@firma.example");
    assert!(account.scopes.contains(&ADMIN.to_string()));
    let first = a.token(false).unwrap();
    // erzwungen erneuern → Refresh-Token
    assert_ne!(a.token(true).unwrap(), first);
    assert!(e.lock().unwrap().token_calls.last().unwrap().ends_with("refresh_token"));
    // Konto übersteht Neustart (Datei), Token im Speicher nicht
    assert!(dir.join("graph-account.json").exists());
    a.logout();
    assert!(a.account().is_none());
    assert!(matches!(a.token(false), Err(AuthError::InteractionRequired(_))));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---------------------------------------------------------------- Firmenkonto, Freigabe fehlt (AADSTS65001 still)

#[test]
fn missing_approval_is_known_in_the_app_with_the_exact_tenant() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, ..entra("11111111-2222-4333-8444-555555555555") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let err = a.login(None, &browser, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::AdminConsentRequired(_)), "{err}");
    // die Oberfläche erkennt den Fall am Präfix (src/domain/consent.ts), die echte Microsoft-Antwort steht dabei
    let text = err.to_string();
    assert!(text.starts_with("admin_consent_required: "), "{text}");
    assert!(text.contains("AADSTS65001"));
    // genau ein Browser-Schritt; kein Konto, aber eine wartende Anmeldung mit Mandant für den Link
    assert_eq!(e.lock().unwrap().authorize_calls.len(), 1);
    assert!(a.account().is_none());
    let pending = a.pending().unwrap();
    assert_eq!(pending.tenant_id, "11111111-2222-4333-8444-555555555555");
    assert_eq!(pending.email, "alex@firma.example");
    assert!(a.admin_consent_url(Some(&pending.tenant_id)).starts_with(&format!("{host}/11111111-2222-4333-8444-555555555555/v2.0/adminconsent?client_id=11111111-2222-3333-4444-555555555555")));
    // Refresh-Token liegt im sicheren Speicher, nicht in der Datei
    assert!(!std::fs::read_to_string(dir.join("graph-pending.json")).unwrap().contains("rt-1"));
    assert!(matches!(a.token(false), Err(AuthError::InteractionRequired(_))));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn silent_check_turns_green_once_it_has_approved() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    assert!(a.login(None, &browser, &loopback).unwrap_err().needs_consent());
    // IT hat noch nicht zugestimmt: still, kein Browser
    assert_eq!(a.check_consent().unwrap(), None);
    assert_eq!(a.check_consent().unwrap(), None);
    assert!(a.pending().is_some());
    // IT öffnet den Link → beim nächsten stillen Prüfen angemeldet
    e.lock().unwrap().admin_consented = true;
    let account = a.check_consent().unwrap().expect("Freigabe ist da");
    assert!(account.scopes.contains(&"Mail.ReadWrite".to_string()));
    assert!(account.scopes.contains(&ADMIN.to_string()));
    assert_eq!(e.lock().unwrap().authorize_calls.len(), 1, "kein neues Durchklicken");
    assert!(a.pending().is_none());
    assert_eq!(a.account().unwrap().email, "alex@firma.example");
    assert!(a.token(false).is_ok());
    // keine wartende Anmeldung mehr → Prüfen meldet das
    assert!(matches!(a.check_consent(), Err(AuthError::InteractionRequired(_))));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn expired_pending_refresh_token_ends_the_wait() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    a.login(None, &browser, &loopback).unwrap_err();
    e.lock().unwrap().refresh_ok = false;
    assert!(matches!(a.check_consent(), Err(AuthError::InteractionRequired(_))));
    assert!(a.pending().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn not_an_admin_clicking_i_am_admin_keeps_waiting_for_it() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    a.login(None, &browser, &loopback).unwrap_err();
    let err = a.consent_interactive(None, &browser, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::AdminConsentRequired(_)), "{err}");
    // für genau den Mandanten der wartenden Anmeldung, kein zweites Anmelden
    assert_eq!(e.lock().unwrap().admin_consent_calls, vec!["t-firma"]);
    assert_eq!(e.lock().unwrap().authorize_calls.len(), 1);
    // die wartende Anmeldung bleibt (stille Prüfung läuft weiter)
    assert!(a.pending().is_some());
    assert!(a.account().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admin_without_wids_claim_consents_for_the_company_from_the_it_page() {
    // Manifest ohne `wids`: die App erkennt den Admin nicht von selbst; „Ich bin Administrator“ genügt
    let e = Arc::new(Mutex::new(Entra { signin_only: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    assert!(a.login(None, &browser, &loopback).unwrap_err().needs_consent());
    e.lock().unwrap().wids = Some(vec![oauth::ROLE_GLOBAL_ADMIN.into()]);
    let account = a.consent_interactive(None, &browser, &loopback).unwrap();
    assert_eq!(account.scopes.len(), oauth::SCOPES_WORK.len());
    assert!(a.pending().is_none());
    assert_eq!(e.lock().unwrap().authorize_calls.len(), 1, "nur einmal angemeldet");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn admin_of_a_small_company_approves_for_everyone_right_after_signing_in() {
    // Hauptzielgruppe (≤ 3 Personen): wer sich anmeldet, ist Globaler Administrator. Ein Anmeldefenster, ein
    // Zustimmungsfenster für die ganze Firma, danach geht alles – ohne Umweg über die IT-Seite.
    let e = Arc::new(Mutex::new(Entra { signin_only: true, wids: Some(vec![oauth::ROLE_GLOBAL_ADMIN.into()]), ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(Some("alex@firma.example"), &browser, &loopback).unwrap();
    for s in oauth::SCOPES_WORK {
        assert!(account.scopes.contains(&s.to_string()), "{s}");
    }
    let g = e.lock().unwrap();
    assert_eq!(g.authorize_calls.len(), 1);
    assert_eq!(g.admin_consent_calls, vec!["t-firma"]);
    drop(g);
    assert!(a.pending().is_none());
    assert!(a.token(true).is_ok());
    // auch Cloudanwendungsadministrator darf
    let e2 = Arc::new(Mutex::new(Entra { signin_only: true, wids: Some(vec!["158c047a-c907-4556-b7ef-446551a6b5f7".into()]), ..entra("t-zwei") }));
    let (b, dir2) = auth(&serve(e2.clone()), "common");
    assert_eq!(b.login(None, &browser, &loopback).unwrap().scopes.len(), oauth::SCOPES_WORK.len());
    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(dir2).unwrap();
}

#[test]
fn admin_who_declines_lands_on_the_it_page_with_the_sign_in_waiting() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, wids: Some(vec![oauth::ROLE_GLOBAL_ADMIN.into()]), ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let entra_ref = e.clone();
    // Anmelden ja, im Zustimmungsfenster „Abbrechen“
    let open = move |url: &str| {
        if url.contains("/adminconsent") {
            entra_ref.lock().unwrap().declines = true;
        }
        browser(url)
    };
    let err = a.login(None, &open, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::AdminConsentRequired(_)), "{err}");
    assert!(a.pending().is_some());
    // später doch zugestimmt → still angemeldet
    e.lock().unwrap().admin_consented = true;
    assert!(a.check_consent().unwrap().is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn old_partial_approval_keeps_working_and_full_approval_arrives_silently() {
    // Altkonto aus der Zeit der Nutzer-Stufe (großzügige Firma, ohne Admin-Zustimmung): die Anmeldung scheitert nicht
    // an der einen Liste, sondern arbeitet mit dem Erteilten weiter (.default) und zeigt einen Hinweis mit dem einen Link
    let e = Arc::new(Mutex::new(Entra { consented: OLD_USER_TIER.iter().map(|s| s.to_string()).collect(), ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert!(account.scopes.contains(&"Mail.ReadWrite".to_string()));
    assert!(!account.scopes.contains(&ADMIN.to_string()));
    assert!(a.pending().is_none());
    assert!(a.token(true).is_ok());
    // IT stimmt über den einen Link zu → „Neu prüfen“ holt alles still
    let browsers = e.lock().unwrap().authorize_calls.len();
    e.lock().unwrap().admin_consented = true;
    let now = a.refresh_scopes().unwrap().unwrap();
    assert_eq!(now.scopes.len(), oauth::SCOPES_WORK.len());
    assert_eq!(e.lock().unwrap().authorize_calls.len(), browsers, "kein Browser");
    let saved: Account = serde_json::from_str(&std::fs::read_to_string(dir.join("graph-account.json")).unwrap()).unwrap();
    assert!(saved.scopes.contains(&ADMIN.to_string()));
    let log = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
    assert!(log.contains("[refresh_scopes]") && log.contains("neu: ") && log.contains("TeamMember.ReadWrite.All"), "{log}");
    assert!(!log.contains("rt-1"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn refresh_scopes_without_account_or_pending_is_none() {
    let e = Arc::new(Mutex::new(entra("t-firma")));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    assert_eq!(a.refresh_scopes().unwrap(), None);
    std::fs::remove_dir_all(dir).unwrap();
}

// ---------------------------------------------------------------- Firma lässt gar keine Nutzerzustimmung zu (Florians Fall)

#[test]
fn real_microsoft_cancel_without_description_is_not_swallowed() {
    // „Administratorgenehmigung erforderlich – nicht überprüft“ → „ohne Zustimmung zurückkehren“ (18.11.2026)
    let e = Arc::new(Mutex::new(Entra { block_all: Some("error=access_denied&error_subcode=cancel"), ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let err = a.login(None, &browser, &loopback).unwrap_err();
    assert_eq!(err, AuthError::ConsentDeclined("access_denied: error_subcode=cancel".into()));
    assert!(err.needs_consent());
    assert_eq!(err.to_string(), "consent_declined: access_denied: error_subcode=cancel");
    assert!(a.pending().is_none() && a.account().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn tenant_of_resolves_the_company_domain_without_sign_in() {
    let e = Arc::new(Mutex::new(entra("11111111-2222-4333-8444-555555555555")));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    assert_eq!(a.tenant_of("Anna@firma.example").as_deref(), Some("11111111-2222-4333-8444-555555555555"));
    assert_eq!(a.tenant_of("firma.example").as_deref(), Some("11111111-2222-4333-8444-555555555555"));
    assert_eq!(a.tenant_of("anna@unbekannt.example"), None);
    assert_eq!(a.tenant_of("alex@outlook.com"), None);
    assert_eq!(a.tenant_of("kein mail"), None);
    assert!(e.lock().unwrap().authorize_calls.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn consent_error_while_exchanging_the_code_is_recognised() {
    let e = Arc::new(Mutex::new(Entra { exchange_consent_error: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let err = a.login(None, &browser, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::AdminConsentRequired(_)), "{err}");
    assert!(a.account().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

// ---------------------------------------------------------------- persönliche Konten

#[test]
fn personal_account_consents_itself_in_a_second_step() {
    let e = Arc::new(Mutex::new(entra(MSA_TENANT_ID)));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert_eq!(account.tenant_id, MSA_TENANT_ID);
    assert_eq!(account.scopes.len(), oauth::SCOPES_PERSONAL.len());
    let ent = e.lock().unwrap();
    assert_eq!(ent.authorize_calls.len(), 2);
    assert_eq!(scopes_of(&ent.authorize_queries[0]), vec!["User.Read"]);
    assert_eq!(scopes_of(&ent.authorize_queries[1]).len(), oauth::SCOPES_PERSONAL.len());
    assert_eq!(ent.authorize_queries[1]["login_hint"], "alex@outlook.com");
    assert_eq!(ent.authorize_queries[1]["domain_hint"], "consumers");
    drop(ent);
    assert!(a.pending().is_none());
    // Erneuern im Mandanten des Kontos
    a.token(true).unwrap();
    assert!(e.lock().unwrap().token_calls.last().unwrap().starts_with(&format!("/{MSA_TENANT_ID}/")));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn personal_account_that_declines_has_just_cancelled() {
    let e = Arc::new(Mutex::new(entra(MSA_TENANT_ID)));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    // Stufe 1 geht durch, im zweiten Schritt lehnt die Person ab
    let entra_ref = e.clone();
    let open = move |url: &str| {
        if entra_ref.lock().unwrap().authorize_calls.len() == 1 {
            entra_ref.lock().unwrap().declines = true;
        }
        browser(url)
    };
    let err = a.login(None, &open, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::Cancelled(_)), "{err}");
    assert!(!err.needs_consent());
    assert!(a.pending().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn personal_only_registration_asks_directly() {
    let e = Arc::new(Mutex::new(entra(MSA_TENANT_ID)));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "consumers");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert_eq!(account.scopes.len(), oauth::SCOPES_PERSONAL.len());
    assert_eq!(e.lock().unwrap().authorize_calls, vec!["/consumers/oauth2/v2.0/authorize"]);
    std::fs::remove_dir_all(dir).unwrap();
}

// ---------------------------------------------------------------- Allgemeines

#[test]
fn expired_refresh_token_requires_interaction() {
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "organizations");
    a.login(None, &browser, &loopback).unwrap();
    e.lock().unwrap().refresh_ok = false;
    assert!(matches!(a.token(true), Err(AuthError::InteractionRequired(_))));
    // Konto bleibt sichtbar (Hinweis „neu anmelden“), Token ist weg
    assert!(a.account().is_some());
    assert!(matches!(a.token(true), Err(AuthError::InteractionRequired(_))));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn logout_and_new_sign_in_forget_the_pending_one() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    a.login(None, &browser, &loopback).unwrap_err();
    assert!(a.pending().is_some());
    a.logout();
    assert!(a.pending().is_none());
    assert!(matches!(a.check_consent(), Err(AuthError::InteractionRequired(_))));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rejects_foreign_state() {
    let (a, dir) = auth("http://127.0.0.1:9", "organizations");
    struct Fake;
    impl RedirectReceiver for Fake {
        fn redirect_uri(&self) -> String {
            "http://localhost:1".into()
        }
        fn wait(self: Box<Self>, _: std::time::Duration) -> Result<HashMap<String, String>, AuthError> {
            Ok(parse_query("code=x&state=fremd"))
        }
    }
    let r = a.login(None, &|_| Ok(()), &|_| Ok(Box::new(Fake)));
    assert!(matches!(r, Err(AuthError::Other(m)) if m.contains("state")));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---------------------------------------------------------------- Windows: Schlüsselbund mit Längengrenze (0.1.6)

#[test]
fn windows_keychain_limit_without_chunks_failed_after_stage_one() {
    // 0.1.5 unter Windows: Browser sagt „Angemeldet“, danach scheitert das Speichern – jetzt mit lesbarer Meldung
    let e = Arc::new(Mutex::new(Entra { signin_only: true, long_rt: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth_with(&host, "common", Box::new(store::WindowsLike::default()));
    let err = a.login(None, &browser, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::Other(_)), "{err}");
    assert!(err.to_string().contains("platform limit"), "{err}");
    let log = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
    assert!(log.contains("[login] Stufe 1 ok"), "{log}");
    assert!(log.contains("[login] Fehler:") && log.contains("platform limit"), "{log}");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn windows_keychain_long_refresh_tokens_in_chunks_whole_flow() {
    let e = Arc::new(Mutex::new(Entra { signin_only: true, long_rt: true, ..entra("t-firma") }));
    let rt = e.lock().unwrap().rt();
    assert!(rt.len() > 4000);
    let host = serve(e.clone());
    let (a, dir) = auth_with(&host, "common", Box::new(Chunked::new(store::WindowsLike::default())));
    // Freigabe fehlt: wartende Anmeldung wird gespeichert (save_pending), Oberfläche zeigt die IT-Seite
    let err = a.login(None, &browser, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::AdminConsentRequired(_)), "{err}");
    assert!(a.pending().is_some());
    assert_eq!(a.check_consent().unwrap(), None);
    // IT gibt frei: still verbunden (check_consent → finish → remember), Token erneuert über das lange Refresh-Token
    e.lock().unwrap().admin_consented = true;
    let account = a.check_consent().unwrap().unwrap();
    assert_eq!(account.email, "alex@firma.example");
    assert!(a.pending().is_none());
    assert!(a.token(true).unwrap().starts_with("at-"));
    // Protokoll ohne Token
    let log = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
    assert!(log.contains("[check_consent] ok"), "{log}");
    assert!(!log.contains("0.AXwA-abcDEF_1230.AXwA"), "{log}");
    a.logout();
    assert!(a.token(true).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn windows_keychain_personal_account_remembers_long_token() {
    let e = Arc::new(Mutex::new(Entra { long_rt: true, ..entra(MSA_TENANT_ID) }));
    let host = serve(e.clone());
    let (a, dir) = auth_with(&host, "common", Box::new(Chunked::new(store::WindowsLike::default())));
    a.login(None, &browser, &loopback).unwrap();
    assert!(a.token(true).unwrap().starts_with("at-"));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---------------------------------------------------------------- Prüfung An-/Abmeldung 20.11.2026

/// Erneuerungen des Token-Endpunkts bisher
fn refreshes(e: &Arc<Mutex<Entra>>) -> usize {
    e.lock().unwrap().token_calls.iter().filter(|c| c.ends_with("refresh_token")).count()
}

#[test]
fn it_revokes_a_permission_token_falls_back_and_scopes_shrink() {
    // Befund 2: IT nimmt eine Berechtigung zurück → bisher AADSTS65001 bei jedem Erneuern, alles stand still
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    a.login(None, &browser, &loopback).unwrap();
    assert!(a.account().unwrap().scopes.contains(&ADMIN.to_string()));
    e.lock().unwrap().revoked = vec![ADMIN.into(), "Mail.Send".into()];
    let token = a.token(true).expect("Rückfall auf .default");
    assert!(token.starts_with("at-"));
    let now = a.account().unwrap();
    assert!(!now.scopes.contains(&ADMIN.to_string()) && !now.scopes.contains(&"Mail.Send".to_string()));
    assert!(now.scopes.contains(&"Mail.ReadWrite".to_string()));
    // gespeichert (Neustart) und protokolliert
    let saved: Account = serde_json::from_str(&std::fs::read_to_string(dir.join("graph-account.json")).unwrap()).unwrap();
    assert!(!saved.scopes.contains(&ADMIN.to_string()));
    let log = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
    assert!(log.contains("zurückgenommen: ") && log.contains(ADMIN), "{log}");
    // danach erneuert es normal mit den verbliebenen Berechtigungen (kein zweiter Rückfall)
    let before = refreshes(&e);
    a.token(true).unwrap();
    assert_eq!(refreshes(&e), before + 1);
    // „Neu prüfen“ ebenso (refresh_scopes fragt alle, dann ohne Admin, dann .default)
    e.lock().unwrap().revoked.push("Files.ReadWrite.All".into());
    let checked = a.refresh_scopes().unwrap().unwrap();
    assert!(!checked.scopes.contains(&"Files.ReadWrite.All".to_string()));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn everything_revoked_is_a_consent_error_and_the_refresh_token_stays() {
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    {
        let mut g = e.lock().unwrap();
        g.admin_consented = false;
        g.consented.clear();
    }
    let err = a.token(true).unwrap_err();
    assert!(err.needs_consent(), "{err}");
    assert!(a.account().is_some(), "Konto bleibt (Hinweis statt Abmelden)");
    // IT gibt wieder frei → ohne Browser weiter
    e.lock().unwrap().admin_consented = true;
    let browsers = e.lock().unwrap().authorize_calls.len();
    assert!(a.token(true).is_ok());
    assert_eq!(e.lock().unwrap().authorize_calls.len(), browsers);
    assert!(a.store.get(&Auth::token_key(&a.config(), &account)).is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn interaction_required_keeps_the_refresh_token() {
    // Befund 14: MFA/bedingter Zugriff → bisher Refresh-Token gelöscht; jetzt bleibt es, ein Browser-Schritt genügt
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "organizations");
    let account = a.login(None, &browser, &loopback).unwrap();
    e.lock().unwrap().refresh_ok = false;
    assert!(matches!(a.token(true), Err(AuthError::InteractionRequired(_))));
    assert!(a.store.get(&Auth::token_key(&a.config(), &account)).is_some());
    e.lock().unwrap().refresh_ok = true;
    assert!(a.token(true).is_ok());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn second_account_keeps_the_first_and_staying_restores_it() {
    // Befund 4: „Bei X bleiben“ meldete beide ab (gleicher Schlüssel im Schlüsselbund)
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let alex = a.login(None, &browser, &loopback).unwrap();
    e.lock().unwrap().email = "it@firma.example".into();
    let it = a.login(None, &browser, &loopback).unwrap();
    assert_ne!(alex.user_id, it.user_id);
    assert_eq!(a.account().unwrap().email, "it@firma.example");
    let cfg = a.config();
    assert!(a.store.get(&Auth::token_key(&cfg, &alex)).is_some(), "Token von Alex bleibt");
    // bleiben: Alex wieder angemeldet, mit seinem eigenen Refresh-Token, die IT-Anmeldung ist weg
    let back = a.decide_switch(false).expect("Alex zurück");
    assert_eq!(back.email, "alex@firma.example");
    assert_eq!(a.account().unwrap().user_id, alex.user_id);
    assert!(a.store.get(&Auth::token_key(&cfg, &it)).is_none());
    a.token(true).unwrap();
    assert_eq!(e.lock().unwrap().refreshed_with.last().unwrap(), "alex@firma.example");
    assert_eq!(a.account().unwrap().email, "alex@firma.example");
    // nach Neustart ebenso (Datei)
    let again = Auth::new(&dir, Box::new(MemoryStore::default()));
    assert_eq!(again.account().unwrap().user_id, alex.user_id);
    // wechseln: das alte Token wird gelöscht
    a.login(None, &browser, &loopback).unwrap();
    assert_eq!(a.decide_switch(true).unwrap().email, "it@firma.example");
    assert!(a.store.get(&Auth::token_key(&cfg, &alex)).is_none());
    assert!(!dir.join(PREVIOUS_FILE).exists());
    // Abmelden räumt alles
    a.logout();
    assert!(a.store.get(&Auth::token_key(&cfg, &it)).is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn staying_without_the_old_token_needs_a_new_sign_in() {
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let alex = a.login(None, &browser, &loopback).unwrap();
    e.lock().unwrap().email = "it@firma.example".into();
    a.login(None, &browser, &loopback).unwrap();
    a.store.delete(&Auth::token_key(&a.config(), &alex));
    assert_eq!(a.decide_switch(false), None);
    assert!(a.account().is_none());
    assert!(matches!(a.token(false), Err(AuthError::InteractionRequired(_))));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn token_under_the_old_key_is_moved_to_the_account() {
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    let cfg = a.config();
    // Stand bis 0.1.11: ein Schlüssel für alle
    let rt = a.store.get(&Auth::token_key(&cfg, &account)).unwrap();
    a.store.delete(&Auth::token_key(&cfg, &account));
    a.store.set(&Auth::legacy_token_key(&cfg), &rt).unwrap();
    assert!(a.token(true).is_ok());
    assert!(a.store.get(&Auth::legacy_token_key(&cfg)).is_none());
    assert!(a.store.get(&Auth::token_key(&cfg, &account)).is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn changed_address_stays_the_same_account() {
    // Befund 6: UPN/Domain geändert – Objekt-ID und Mandant bleiben, die Adresse zieht nach
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let before = a.login(None, &browser, &loopback).unwrap();
    e.lock().unwrap().email = "alex@neue-firma.example".into();
    a.token(true).unwrap();
    let after = a.account().unwrap();
    assert_eq!(after.user_id, before.user_id);
    assert_eq!(after.email, "alex@neue-firma.example");
    assert!(!dir.join(PREVIOUS_FILE).exists(), "kein Kontowechsel");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn directory_roles_come_from_wids_and_follow_changes() {
    // Befund 8: Globaler Admin über `wids` im ID-Token (App-Manifest, keine Graph-Berechtigung)
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, wids: Some(vec![oauth::ROLE_GLOBAL_ADMIN.into()]), ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert_eq!(account.directory_roles.as_deref(), Some(&[oauth::ROLE_GLOBAL_ADMIN.to_string()][..]));
    // Rolle in Microsoft entzogen → beim nächsten Erneuern weg
    e.lock().unwrap().wids = Some(vec!["b79fbf4d-3ef9-4689-8143-76b194e85509".into()]);
    a.token(true).unwrap();
    assert!(!a.account().unwrap().directory_roles.unwrap().iter().any(|r| r == oauth::ROLE_GLOBAL_ADMIN));
    // ohne Claim (Manifest nicht geändert): unbekannt, nicht „keine Rolle“ – bisheriger Wert bleibt
    e.lock().unwrap().wids = None;
    a.token(true).unwrap();
    assert!(a.account().unwrap().directory_roles.is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn concurrent_token_requests_refresh_only_once() {
    // Befund 11: ohne Sperre erneuerten mehrere Anfragen gleichzeitig und schrieben Tokens durcheinander
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, long_rt: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth_with(&host, "common", Box::new(Chunked::new(store::WindowsLike::default())));
    a.login(None, &browser, &loopback).unwrap();
    *a.session.lock().unwrap() = None;
    let before = refreshes(&e);
    let tokens: Vec<String> = std::thread::scope(|s| (0..6).map(|_| s.spawn(|| a.token(false).unwrap())).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
    assert_eq!(refreshes(&e), before + 1);
    assert!(tokens.windows(2).all(|w| w[0] == w[1]));
    // nach 401 erzwungen: zwei gleichzeitige Anfragen teilen sich ein frisches Token
    let before = refreshes(&e);
    std::thread::scope(|s| {
        let h: Vec<_> = (0..3).map(|_| s.spawn(|| a.token(true).unwrap())).collect();
        h.into_iter().for_each(|h| drop(h.join().unwrap()));
    });
    assert_eq!(refreshes(&e), before + 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn cancel_ends_a_waiting_sign_in_at_once() {
    // Befund 9: Tab geschlossen → bisher 300 s gesperrt
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let started = std::time::Instant::now();
    let r = std::thread::scope(|s| {
        let h = s.spawn(|| a.login(None, &|_| Ok(()), &loopback));
        std::thread::sleep(std::time::Duration::from_millis(300));
        a.cancel_login();
        h.join().unwrap()
    });
    assert!(matches!(r, Err(AuthError::Cancelled(_))), "{r:?}");
    assert!(started.elapsed() < std::time::Duration::from_secs(10));
    // eine neue Anmeldung bricht eine wartende ab und klappt selbst
    let (first, second) = std::thread::scope(|s| {
        let h = s.spawn(|| a.login(None, &|_| Ok(()), &loopback));
        std::thread::sleep(std::time::Duration::from_millis(300));
        let second = a.login(None, &browser, &loopback);
        (h.join().unwrap(), second)
    });
    assert!(matches!(first, Err(AuthError::Cancelled(_))), "{first:?}");
    assert_eq!(second.unwrap().email, "alex@firma.example");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn consent_page_is_live_since_0_1_17() {
    // Florian hat die Adresse am 22.11.2026 für die berg:work-Registrierung eingetragen, die Seite ist online
    const { assert!(CONSENT_PAGE_LIVE) };
    assert_eq!(consent_link_redirect(BERGWORK_CLIENT_ID, None), CONSENT_PAGE_URL);
    assert_eq!(consent_link_redirect(&BERGWORK_CLIENT_ID.to_uppercase(), Some(5123)), CONSENT_PAGE_URL);
}

#[test]
fn own_registration_keeps_localhost() {
    // eigene App-Registrierung der Firma (IT-Anleitung) kennt nur localhost – die Seite wäre AADSTS50011
    let own = "11111111-2222-3333-4444-555555555555";
    assert_eq!(consent_link_redirect(own, None), "http://localhost");
    assert_eq!(consent_link_redirect(own, Some(5123)), "http://localhost:5123");
}

#[test]
fn office_with_todays_approval_keeps_working_and_one_link_brings_the_rest() {
    // Altbüro (Rückmeldung 20.12.): Admin-Zustimmung von heute, ohne TeamMember.ReadWrite.All und Channel.Delete.All.
    // Nach dem Update läuft alles weiter (Rückfall `.default`, TeamMember.Read.All zählt als Rollen-Lesen), nur
    // „Aufnehmen“/„Kanal mitlöschen“ warten auf den einen Link; danach ist alles da, ohne neues Anmelden.
    let e = Arc::new(Mutex::new(Entra { consented: TODAYS_REGISTRATION.iter().map(|s| s.to_string()).collect(), ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert!(a.pending().is_none(), "kein Warten auf die IT");
    for s in ["Mail.ReadWrite", "Files.ReadWrite.All", "Sites.Manage.All", "TeamMember.Read.All", ADMIN] {
        assert!(account.scopes.contains(&s.to_string()), "{s}");
    }
    for s in ["TeamMember.ReadWrite.All", "Channel.Delete.All"] {
        assert!(!account.scopes.contains(&s.to_string()), "{s}");
    }
    assert!(a.token(true).is_ok());
    // die IT öffnet den einen Link → „Neu prüfen“ holt den Rest still
    let browsers = e.lock().unwrap().authorize_calls.len();
    e.lock().unwrap().admin_consented = true;
    let now = a.refresh_scopes().unwrap().unwrap();
    for s in oauth::SCOPES_WORK {
        assert!(now.scopes.contains(&s.to_string()), "{s}");
    }
    assert_eq!(e.lock().unwrap().authorize_calls.len(), browsers, "kein Browser");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn foreign_permissions_from_default_are_not_kept() {
    // `.default` liefert alles, was für die App erteilt ist – auch Fremdes (eigene Registrierung der IT); berg:work
    // merkt sich nur, was es kennt, und erneuert nur damit
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, extra_granted: vec!["Directory.Read.All".into()], revoked: vec!["Mail.Send".into()], ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert!(!account.scopes.contains(&"Directory.Read.All".to_string()));
    assert!(!account.scopes.contains(&"Mail.Send".to_string()));
    assert_eq!(account.scopes.len(), oauth::SCOPES_WORK.len() - 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn it_left_out_one_permission_on_purpose_and_the_rest_still_works() {
    // Schutz der früheren Stufen, jetzt über `.default`: Die IT gibt alles außer Chats frei (z. B. Chat.ReadWrite
    // bewusst ausgelassen) – die Anmeldung klappt mit dem Erteilten, nur Chats fehlen
    let e = Arc::new(Mutex::new(Entra { admin_consented: true, revoked: vec!["Chat.ReadWrite".into()], ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert!(!account.scopes.contains(&"Chat.ReadWrite".to_string()));
    assert!(account.scopes.contains(&ADMIN.to_string()));
    assert_eq!(account.scopes.len(), oauth::SCOPES_WORK.len() - 1);
    assert!(a.pending().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn server_that_grants_only_the_account_without_error_still_means_approval_missing() {
    // #382 (Windows-Abnahme 0.1.95): Der Mock antwortete im Code-Weg mit 200 und nur User.Read statt AADSTS65001 –
    // die App meldete das Konto an (Einrichtung statt IT-Seite, kein /adminconsent für den Admin)
    let e = Arc::new(Mutex::new(Entra { lenient: true, ..entra("t-firma") }));
    let host = serve(e.clone());
    let (a, dir) = auth(&host, "common");
    let err = a.login(None, &browser, &loopback).unwrap_err();
    assert!(matches!(err, AuthError::AdminConsentRequired(_)), "{err}");
    assert!(a.account().is_none(), "nicht angemeldet");
    assert!(a.pending().is_some(), "wartet auf die IT");
    assert_eq!(a.check_consent().unwrap(), None, "stilles Prüfen bleibt bei „fehlt“");
    // Globaler Administrator: gleich zur Firmenzustimmung, danach alles da
    let e2 = Arc::new(Mutex::new(Entra { lenient: true, wids: Some(vec![oauth::ROLE_GLOBAL_ADMIN.into()]), ..entra("t-admin") }));
    let (b, dir2) = auth(&serve(e2.clone()), "common");
    let account = b.login(None, &browser, &loopback).unwrap();
    assert_eq!(e2.lock().unwrap().admin_consent_calls, vec!["t-admin"]);
    assert_eq!(account.scopes.len(), oauth::SCOPES_WORK.len());
    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(dir2).unwrap();
}

#[test]
fn lenient_server_still_signs_in_an_older_office_and_a_personal_account() {
    // #382, Gegenprobe: „nur das Konto“ heißt wirklich nur User.Read (und OIDC), nicht „irgendetwas fehlt“.
    // Altbüro (Freigabe von vor 0.1.93, drei neue Rechte fehlen): angemeldet, keine wartende Anmeldung, keine Zustimmung
    let e = Arc::new(Mutex::new(Entra { lenient: true, consented: TODAYS_REGISTRATION.iter().map(|s| s.to_string()).collect(), wids: Some(vec![oauth::ROLE_GLOBAL_ADMIN.into()]), ..entra("t-firma") }));
    let (a, dir) = auth(&serve(e.clone()), "common");
    let account = a.login(None, &browser, &loopback).unwrap();
    assert!(account.scopes.contains(&"Mail.ReadWrite".to_string()));
    assert!(!account.scopes.contains(&"Channel.Delete.All".to_string()));
    assert!(a.pending().is_none());
    assert!(e.lock().unwrap().admin_consent_calls.is_empty(), "auch ein Admin wird im Altbüro nicht ungefragt zur Zustimmung geschickt");
    // persönliches Konto: stimmt selbst zu, nie die IT-Seite
    let p = Arc::new(Mutex::new(Entra { lenient: true, ..entra(MSA_TENANT_ID) }));
    let (b, dir2) = auth(&serve(p.clone()), "common");
    assert_eq!(b.login(None, &browser, &loopback).unwrap().scopes.len(), oauth::SCOPES_PERSONAL.len());
    assert!(b.pending().is_none());
    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(dir2).unwrap();
}

#[test]
fn running_office_that_suddenly_gets_only_the_account_stays_signed_in() {
    // Freigabe entzogen oder Aussetzer: die strengere Regel gilt nur für Anmeldung und Warten. Angemeldet bleibt das
    // Konto mit Refresh-Token, ohne wartende Anmeldung; kommt die Freigabe zurück, ist alles still wieder da.
    for lenient in [false, true] {
        let e = Arc::new(Mutex::new(Entra { admin_consented: true, lenient, ..entra("t-firma") }));
        let (a, dir) = auth(&serve(e.clone()), "common");
        let before = a.login(None, &browser, &loopback).unwrap();
        {
            let mut g = e.lock().unwrap();
            g.admin_consented = false;
            g.consented = vec!["User.Read".into()];
        }
        let now = a.refresh_scopes().unwrap().expect("bleibt angemeldet");
        assert_eq!((now.user_id.as_str(), now.scopes.clone()), (before.user_id.as_str(), vec!["User.Read".to_string()]), "lenient {lenient}");
        assert!(a.token(true).is_ok());
        assert!(a.account().is_some() && a.pending().is_none());
        e.lock().unwrap().admin_consented = true;
        assert_eq!(a.refresh_scopes().unwrap().unwrap().scopes.len(), oauth::SCOPES_WORK.len());
        assert_eq!(e.lock().unwrap().authorize_calls.len(), 1, "kein Browser");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

/// Die echte Desktop-Anmeldung gegen den echten JS-Mock (Lücke aus #382: e2e nutzen `mockAuth`, die Tests oben den
/// Nachbau). Je Stufe ein laufender Mock, `npx vite-node mock-graph/serve.ts -- --port <p> <Schalter>`:
/// `BERGWORK_JS_MOCKS="nur-konto=http://127.0.0.1:4601,admin=…,altbuero=…,alles=…,privat=…" cargo test --lib js_mock -- --ignored`
#[test]
#[ignore = "braucht laufende Mocks (BERGWORK_JS_MOCKS)"]
fn desktop_sign_in_against_the_js_mock() {
    let mocks = std::env::var("BERGWORK_JS_MOCKS").expect("BERGWORK_JS_MOCKS");
    let mut failed = Vec::new();
    for (stage, host) in mocks.split(',').filter_map(|m| m.split_once('=')) {
        let (a, dir) = auth(host, "common");
        let r = a.login(None, &browser, &loopback);
        let n = r.as_ref().map(|x| x.scopes.len()).unwrap_or(0);
        let waiting = a.pending().is_some();
        let ok = match stage {
            "nur-konto" => matches!(r, Err(AuthError::AdminConsentRequired(_))) && waiting && a.account().is_none() && a.check_consent() == Ok(None),
            "admin" | "alles" => n == oauth::SCOPES_WORK.len() && !waiting,
            "altbuero" => r.as_ref().is_ok_and(|x| x.scopes.iter().any(|s| s == "Mail.ReadWrite") && !x.scopes.iter().any(|s| s == "Channel.Delete.All")) && !waiting,
            "privat" => n == oauth::SCOPES_PERSONAL.len() && !waiting,
            other => panic!("unbekannte Stufe {other}"),
        };
        println!("{stage}: {} ({n} Rechte, wartet {waiting}, {})", if ok { "ok" } else { "ROT" }, r.err().map(|e| e.to_string()).unwrap_or_default());
        if !ok {
            failed.push(stage.to_string());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
    assert!(failed.is_empty(), "rot: {failed:?}");
}

#[test]
fn old_refresh_cannot_replace_a_new_login_443() {
    struct PausedStore(MemoryStore, Arc<std::sync::Barrier>);
    impl TokenStore for PausedStore {
        fn get(&self, key: &str) -> Option<String> {
            let value = self.0.get(key);
            if key.ends_with(":oid-alex") && value.is_some() {
                self.1.wait();
                self.1.wait();
            }
            value
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.0.set(key, value)
        }
        fn delete(&self, key: &str) {
            self.0.delete(key);
        }
        fn persistent(&self) -> bool {
            false
        }
    }
    for scopes in [false, true] {
        let e = Arc::new(Mutex::new(Entra { admin_consented: true, ..entra("t-firma") }));
        let gate = Arc::new(std::sync::Barrier::new(2));
        let (a, dir) = auth_with(&serve(e.clone()), "common", Box::new(PausedStore(MemoryStore::default(), gate.clone())));
        a.login(None, &browser, &loopback).unwrap();
        std::thread::scope(|s| {
            let old = s.spawn(|| if scopes { a.refresh_scopes().is_ok() } else { a.token(true).is_ok() });
            gate.wait();
            e.lock().unwrap().email = "leo@firma.example".into();
            let next = a.login(None, &browser, &loopback).unwrap();
            let access = a.token(false).unwrap();
            gate.wait();
            let accepted = old.join().unwrap();
            assert_eq!(a.account().unwrap().user_id, next.user_id);
            assert_eq!(a.token(false).unwrap(), access);
            assert!(!accepted);
        });
        std::fs::remove_dir_all(dir).unwrap();
    }
}
