//! OAuth 2.0 gegen Microsoft Entra: Autorisierungscode + PKCE (S256), Token tauschen/erneuern,
//! Konto aus dem ID-Token, Admin-Zustimmung. Reines HTTP (ureq, rustls) – keine MSAL-Bibliothek nötig.

use crate::i18n::tr;
use std::collections::HashMap;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::config::AuthConfig;

/// Persönliche Microsoft-Konten (outlook.com): keine IT, die Person stimmt selbst zu (docs/GRAPH.md §3)
pub const SCOPES_PERSONAL: &[&str] = &["User.Read", "Mail.ReadWrite", "Mail.Send", "MailboxSettings.Read", "Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite", "Files.ReadWrite.All"];
/// Arbeitskonten: **eine** Liste, **eine** Zustimmung, danach geht alles (Rückmeldung 20.12.2026: eine einzige
/// Zustimmung statt mehrerer nacheinander; keine Rechte streichen, wenn die Bedienung darunter leidet). Nur delegiert – berg:work kann nie mehr als die angemeldete Person. Seit Microsofts
/// Standardrichtlinie (`microsoft-user-default-recommended`, 2025/2026) dürfen Nutzer Mail-, Kalender-, Kontakt-,
/// Aufgaben-, Chat-, Datei- und Site-Rechte nicht mehr selbst freigeben; praktisch gibt die IT diese Liste einmal frei.
/// Begründung je Recht: docs/onboarding/FUER-DIE-IT.md, docs/GRAPH.md §3. Gegenstück: src/graph/scopes.ts (Test).
/// Früher eigene stille Stufen, jetzt in der Liste: TeamMember.ReadWrite.All, Channel.Delete.All, Sites.Manage.All.
/// Gestrichen, weil vollständig abgedeckt: Notes.ReadWrite (von Notes.ReadWrite.All), TeamMember.Read.All (von
/// TeamMember.ReadWrite.All, „List members of team“) – siehe [`LEGACY_SCOPES`].
pub const SCOPES_WORK: &[&str] = &[
    "User.Read",
    "Mail.ReadWrite",
    "Mail.Send",
    "MailboxSettings.Read",
    "Calendars.ReadWrite",
    "Contacts.ReadWrite",
    "Tasks.ReadWrite",
    "Files.ReadWrite.All",
    "Sites.Read.All",
    "Sites.Manage.All",
    "Mail.ReadWrite.Shared",
    "Mail.Send.Shared",
    "Calendars.ReadWrite.Shared",
    "Contacts.ReadWrite.Shared",
    "Team.ReadBasic.All",
    "Channel.ReadBasic.All",
    "Channel.Create",
    "Channel.Delete.All",
    "ChannelMessage.Read.All",
    "ChannelMessage.Send",
    "ChannelMessage.ReadWrite",
    "Chat.ReadWrite",
    "Notes.ReadWrite.All",
    "TeamMember.ReadWrite.All",
];
/// Früher angefragt, heute von einem Recht der Liste abgedeckt: Bestehende Büros haben sie oft noch statt des
/// stärkeren erteilt (z. B. TeamMember.Read.All ohne TeamMember.ReadWrite.All). Beim Rückfall (`.default`) zählen sie
/// mit, damit nichts verloren geht, bis die IT den einen Link geöffnet hat.
pub const LEGACY_SCOPES: &[&str] = &["TeamMember.Read.All", "Notes.ReadWrite"];
/// Stufe 1 der Anmeldung (inkrementelle Zustimmung): nur Konto und Mandant. Das dürfen Nutzer nach den meisten
/// Zustimmungsrichtlinien selbst freigeben; die Graph-Berechtigungen folgen still über das Refresh-Token.
pub const SCOPES_SIGNIN: &[&str] = &["User.Read"];
const OIDC: &[&str] = &["openid", "profile", "offline_access"];
/// „Alles, was für diese App gerade erteilt ist“ – Rückfall, wenn die IT eine Berechtigung zurücknimmt: Erneuern mit
/// den gespeicherten Berechtigungen scheitert dann an AADSTS65001, `.default` liefert den Rest (ohne Browser).
pub const SCOPE_DEFAULT: &str = "https://graph.microsoft.com/.default";
/// Vorlagen-ID der Rolle „Globaler Administrator“ (Entra, in `wids` des ID-Tokens)
/// https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/permissions-reference#global-administrator
pub const ROLE_GLOBAL_ADMIN: &str = "62e90394-69f5-4237-9190-012177145e10";
/// Rollen, die delegierte Graph-Rechte für die ganze Firma freigeben dürfen: Globaler Administrator, Administrator für
/// privilegierte Rollen, Cloudanwendungsadministrator, Anwendungsadministrator
/// https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent#prerequisites
pub const CONSENT_ROLES: &[&str] = &[ROLE_GLOBAL_ADMIN, "e8611ab8-c189-46e8-94e1-60213ab1f814", "158c047a-c907-4556-b7ef-446551a6b5f7", "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3"];

/// Darf dieses Konto für die ganze Firma zustimmen? Nur bekannt, wenn das ID-Token `wids` trägt (Manifest
/// `groupMembershipClaims`); ohne Claim nein – die Oberfläche bietet „Ich bin Administrator“ trotzdem an.
pub fn can_consent_for_org(account: &Account) -> bool {
    account.directory_roles.as_ref().is_some_and(|r| r.iter().any(|x| CONSENT_ROLES.iter().any(|c| c.eq_ignore_ascii_case(x))))
}

/// Nur Rechte, die berg:work kennt (Liste, persönliche Liste, [`LEGACY_SCOPES`]); `.default` liefert alles, was im
/// Mandanten für die App erteilt ist – auch Fremdes aus eigenen Registrierungen der IT.
pub fn known(scopes: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in scopes {
        if SCOPES_WORK.iter().chain(SCOPES_PERSONAL).chain(LEGACY_SCOPES).any(|k| k.eq_ignore_ascii_case(s)) && !out.iter().any(|o| o.eq_ignore_ascii_case(s)) {
            out.push(s.clone());
        }
    }
    out
}

/// Die Liste für den Zustimmungslink: ausdrücklich statt `.default`, damit die IT genau diese Rechte sieht und erteilt –
/// auch solange die App-Registrierung (API-Berechtigungen) noch nicht nachgezogen ist (dynamische Zustimmung)
pub fn consent_scope() -> String {
    SCOPES_WORK.iter().map(|s| format!("https://graph.microsoft.com/{s}")).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub name: String,
    pub email: String,
    pub tenant_id: String,
    /// Objekt-ID des Benutzers (Entra) bzw. des persönlichen Kontos
    pub user_id: String,
    /// Tatsächlich erteilte Berechtigungen
    pub scopes: Vec<String>,
    /// Verzeichnisrollen (Vorlagen-IDs) aus dem `wids`-Claim des ID-Tokens – nur, wenn die App-Registrierung ihn
    /// ausgibt (Manifest `groupMembershipClaims: "DirectoryRole"`, keine Graph-Berechtigung). `None` = unbekannt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory_roles: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub id_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    /// Anmeldung nötig (kein/abgelaufenes Refresh-Token)
    InteractionRequired(String),
    /// Nur ein Administrator kann zustimmen (AADSTS65001/90094/90095, `consent_required`)
    AdminConsentRequired(String),
    /// Zustimmung nicht erteilt: `access_denied` aus dem Browser – AADSTS65004 oder, so wie Microsoft es nach
    /// „Administratorgenehmigung erforderlich“ → „Zur Anwendung zurückkehren, ohne Zustimmung zu erteilen“ tatsächlich
    /// schickt, ganz ohne Beschreibung (`error_subcode=cancel`). Von außen nicht von „abgebrochen“ zu unterscheiden; die
    /// App zeigt den Weg über die IT und daneben „Nur abgebrochen? Erneut anmelden“.
    ConsentDeclined(String),
    /// Abgebrochen/Zeit abgelaufen
    Cancelled(String),
    Other(String),
}

impl std::fmt::Display for AuthError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AuthError::InteractionRequired(m) => write!(f, "interaction_required: {m}"),
            AuthError::AdminConsentRequired(m) => write!(f, "admin_consent_required: {m}"),
            AuthError::ConsentDeclined(m) => write!(f, "consent_declined: {m}"),
            AuthError::Cancelled(m) => write!(f, "cancelled: {m}"),
            AuthError::Other(m) => write!(f, "{m}"),
        }
    }
}

impl AuthError {
    /// Fehler aus Entra einordnen (`error` + `error_description` der Antwort bzw. des Redirects).
    /// Fehlercodes: https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes
    /// – 65001 DelegationDoesNotExist, 90094 AdminConsentRequired, 90095 AdminConsentRequiredRequestAccess (Workflow:
    /// Anfrage an den Admin), 90008 TokenForItselfRequiresGraphPermission, 65004 UserDeclinedConsent.
    pub fn from_entra(error: &str, description: &str) -> Self {
        let text = if description.is_empty() { error.to_string() } else { format!("{error}: {description}") };
        if text.contains("AADSTS65004") {
            AuthError::ConsentDeclined(text)
        } else if ["AADSTS65001", "AADSTS90094", "AADSTS90095", "AADSTS90008"].iter().any(|c| text.contains(c))
            || error == "consent_required"
            || text.contains("consent_required")
            || (text.contains("admin") && text.contains("consent"))
        {
            AuthError::AdminConsentRequired(text)
        } else if error == "invalid_grant" || error == "interaction_required" || error == "login_required" {
            AuthError::InteractionRequired(text)
        } else if error == "access_denied" {
            // auch ohne Beschreibung und mit `error_subcode=cancel`: die Rückkehr von „Genehmigung erforderlich“
            AuthError::ConsentDeclined(text)
        } else {
            AuthError::Other(text)
        }
    }

    /// Zustimmung fehlt (Admin nötig oder nicht erteilt): Die Oberfläche bietet den Weg über die IT an
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn needs_consent(&self) -> bool {
        matches!(self, AuthError::AdminConsentRequired(_) | AuthError::ConsentDeclined(_))
    }
}

// ---------------------------------------------------------------- PKCE

pub fn random_string(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("Zufallszahlen des Betriebssystems");
    URL_SAFE_NO_PAD.encode(buf)
}

pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

impl Pkce {
    pub fn new() -> Self {
        let verifier = random_string(48); // 64 Zeichen, RFC 7636: 43–128
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        Self { verifier, challenge }
    }
}

// ---------------------------------------------------------------- Adressen

fn base(cfg: &AuthConfig, tenant: &str) -> String {
    format!("{}/{}", cfg.authority_host.trim_end_matches('/'), tenant)
}

pub fn scope_string(scopes: &[&str]) -> String {
    OIDC.iter().chain(scopes.iter()).copied().collect::<Vec<_>>().join(" ")
}

pub struct AuthorizeParams<'a> {
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub challenge: &'a str,
    pub scopes: &'a [&'a str],
    pub login_hint: Option<&'a str>,
    /// Mandant (`tid` einer früheren Anmeldung) bzw. Domain: überspringt die Kontosuche auf der Anmeldeseite
    pub domain_hint: Option<&'a str>,
    pub prompt: Option<&'a str>,
}

pub fn authorize_url(cfg: &AuthConfig, p: &AuthorizeParams<'_>) -> String {
    let mut url = url_with(
        &format!("{}/oauth2/v2.0/authorize", base(cfg, &cfg.tenant_id)),
        &[
            ("client_id", cfg.client_id.as_str()),
            ("response_type", "code"),
            ("response_mode", "query"),
            ("redirect_uri", p.redirect_uri),
            ("scope", &scope_string(p.scopes)),
            ("state", p.state),
            ("code_challenge", p.challenge),
            ("code_challenge_method", "S256"),
        ],
    );
    if let Some(h) = p.login_hint {
        url.push_str(&format!("&login_hint={}", enc(h)));
    }
    if let Some(d) = p.domain_hint {
        url.push_str(&format!("&domain_hint={}", enc(d)));
    }
    if let Some(pr) = p.prompt {
        url.push_str(&format!("&prompt={}", enc(pr)));
    }
    url
}

/// Link für die IT (zum Weitergeben, Mail, PDF): `.default` = die Liste der App-Registrierung, kurz genug für Mail und
/// Zwischenablage. https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent
pub fn admin_consent_url(cfg: &AuthConfig, tenant: Option<&str>, redirect_uri: &str, state: &str) -> String {
    admin_consent_url_for(cfg, tenant, redirect_uri, state, "https://graph.microsoft.com/.default")
}

/// Zustimmung direkt in der App (Administrator, für die ganze Firma): die Liste ausdrücklich ([`consent_scope`]), damit
/// alles erteilt wird, auch solange die App-Registrierung noch nicht nachgezogen ist
pub fn admin_consent_url_explicit(cfg: &AuthConfig, tenant: Option<&str>, redirect_uri: &str, state: &str) -> String {
    admin_consent_url_for(cfg, tenant, redirect_uri, state, &consent_scope())
}

fn admin_consent_url_for(cfg: &AuthConfig, tenant: Option<&str>, redirect_uri: &str, state: &str, scope: &str) -> String {
    let tenant = match tenant.unwrap_or(&cfg.tenant_id) {
        "common" | "consumers" => "organizations",
        t => t,
    };
    url_with(
        &format!("{}/v2.0/adminconsent", base(cfg, tenant)),
        &[("client_id", cfg.client_id.as_str()), ("scope", scope), ("redirect_uri", redirect_uri), ("state", state)],
    )
}

fn url_with(base: &str, params: &[(&str, &str)]) -> String {
    let q: Vec<String> = params.iter().map(|(k, v)| format!("{k}={}", enc(v))).collect();
    format!("{base}?{}", q.join("&"))
}

pub fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn dec(s: &str) -> String {
    let bytes = s.as_bytes();
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => match (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                (Some(h), Some(l)) => {
                    out.push(h * 16 + l);
                    i += 2;
                }
                _ => out.push(b'%'),
            },
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_query(query: &str) -> HashMap<String, String> {
    query.trim_start_matches('?').split('&').filter(|p| !p.is_empty()).filter_map(|p| p.split_once('=').map(|(k, v)| (dec(k), dec(v))).or(Some((dec(p), String::new())))).collect()
}

// ---------------------------------------------------------------- Token

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).timeout_global(Some(std::time::Duration::from_secs(30))).build().into()
}

fn post_form(cfg: &AuthConfig, form: &[(&str, &str)]) -> Result<TokenResponse, AuthError> {
    let url = format!("{}/oauth2/v2.0/token", base(cfg, &cfg.tenant_id));
    let mut res = agent().post(&url).send_form(form.iter().copied()).map_err(|e| AuthError::Other(trf!("Anmeldedienst nicht erreichbar: {e}", "Sign-in service not reachable: {e}")))?;
    let status = res.status().as_u16();
    let text = res.body_mut().read_to_string().map_err(|e| AuthError::Other(e.to_string()))?;
    if status >= 400 {
        let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        return Err(AuthError::from_entra(v["error"].as_str().unwrap_or("error"), v["error_description"].as_str().unwrap_or(&text)));
    }
    serde_json::from_str(&text).map_err(|e| AuthError::Other(trf!("Antwort des Anmeldedienstes: {e}", "Sign-in service response: {e}")))
}

pub fn exchange_code(cfg: &AuthConfig, code: &str, redirect_uri: &str, verifier: &str, scopes: &[&str]) -> Result<TokenResponse, AuthError> {
    let scope = scope_string(scopes);
    post_form(cfg, &[("client_id", &cfg.client_id), ("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirect_uri), ("code_verifier", verifier), ("scope", &scope)])
}

pub fn refresh(cfg: &AuthConfig, refresh_token: &str, scopes: &[String]) -> Result<TokenResponse, AuthError> {
    let s: Vec<&str> = scopes.iter().map(String::as_str).collect();
    let scope = scope_string(&s);
    post_form(cfg, &[("client_id", &cfg.client_id), ("grant_type", "refresh_token"), ("refresh_token", refresh_token), ("scope", &scope)])
}

/// Mandanten-ID (GUID) zu einer Domain – ohne Anmeldung, über Microsofts öffentliches OpenID-Dokument
/// (`/{domain}/v2.0/.well-known/openid-configuration`, `issuer` = `…/{tid}/v2.0`). `None`: Domain gehört zu keinem
/// Firmenmandanten (freie Anbieter, persönliche Konten) oder der Dienst ist nicht erreichbar.
/// https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc#find-your-apps-openid-configuration-document-uri
pub fn tenant_of(cfg: &AuthConfig, domain: &str) -> Option<String> {
    let domain = domain.trim().rsplit('@').next()?.to_ascii_lowercase();
    if !domain.contains('.') || !domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return None;
    }
    let url = format!("{}/v2.0/.well-known/openid-configuration", base(cfg, &domain));
    let mut res = agent().get(&url).call().ok()?;
    if res.status().as_u16() != 200 {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(&res.body_mut().read_to_string().ok()?).ok()?;
    let tid = v["issuer"].as_str()?.trim_end_matches('/').trim_end_matches("/v2.0").rsplit('/').next()?.to_string();
    (super::config::is_guid(&tid) && tid != super::config::MSA_TENANT_ID).then_some(tid)
}

/// Konto aus dem ID-Token (Signatur prüft Entra beim Token-Tausch über TLS; hier nur Anzeige/Zuordnung)
pub fn account_from(token: &TokenResponse) -> Result<Account, AuthError> {
    let id = token.id_token.as_deref().ok_or_else(|| AuthError::Other(tr("Kein ID-Token", "No ID token").into()))?;
    let payload = id.split('.').nth(1).ok_or_else(|| AuthError::Other("ID-Token unlesbar".into()))?;
    let raw = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).map_err(|e| AuthError::Other(e.to_string()))?;
    let c: serde_json::Value = serde_json::from_slice(&raw).map_err(|e| AuthError::Other(e.to_string()))?;
    let s = |k: &str| c[k].as_str().unwrap_or_default().to_string();
    let email = [s("preferred_username"), s("email"), s("upn")].into_iter().find(|v| !v.is_empty()).unwrap_or_default();
    let directory_roles = c["wids"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect());
    Ok(Account { name: s("name"), email, tenant_id: s("tid"), user_id: s("oid"), scopes: granted(token), directory_roles })
}

/// Erteilte Graph-Berechtigungen aus `scope` (ohne Ressourcen-Präfix und OIDC)
pub fn granted(token: &TokenResponse) -> Vec<String> {
    token
        .scope
        .as_deref()
        .unwrap_or_default()
        .split_whitespace()
        .map(|s| s.trim_start_matches("https://graph.microsoft.com/").to_string())
        .filter(|s| !OIDC.contains(&s.as_str()) && s != "email")
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_is_s256_of_verifier() {
        let p = Pkce::new();
        assert_eq!(p.verifier.len(), 64);
        assert_eq!(p.challenge, URL_SAFE_NO_PAD.encode(Sha256::digest(p.verifier.as_bytes())));
        assert_ne!(Pkce::new().verifier, p.verifier);
    }

    #[test]
    fn builds_authorize_and_consent_urls() {
        let cfg = AuthConfig { client_id: "11111111-2222-3333-4444-555555555555".into(), tenant_id: "common".into(), ..Default::default() };
        let url = authorize_url(&cfg, &AuthorizeParams { redirect_uri: "http://localhost:5123", state: "s1", challenge: "c1", scopes: &["Mail.ReadWrite"], login_hint: Some("a@b.c"), domain_hint: Some("t-1"), prompt: None });
        assert!(url.starts_with("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=11111111-2222-3333-4444-555555555555&response_type=code"));
        assert!(url.contains("redirect_uri=http%3A%2F%2Flocalhost%3A5123"));
        assert!(url.contains("scope=openid%20profile%20offline_access%20Mail.ReadWrite"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("login_hint=a%40b.c"));
        assert!(url.contains("domain_hint=t-1"));
        let consent = admin_consent_url(&cfg, None, "http://localhost:1", "x");
        assert!(consent.starts_with("https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id="));
        // Link zum Weitergeben: kurz, `.default`
        assert!(consent.contains("scope=https%3A%2F%2Fgraph.microsoft.com%2F.default"));
        // in der App: die Liste ausdrücklich
        let inapp = admin_consent_url_explicit(&cfg, Some("t-1"), "http://localhost:1", "x");
        assert!(inapp.starts_with("https://login.microsoftonline.com/t-1/v2.0/adminconsent?"));
        for s in SCOPES_WORK {
            assert!(inapp.contains(&format!("graph.microsoft.com%2F{s}")), "{s}");
        }
        assert!(!inapp.contains(".default"));
    }

    #[test]
    fn parses_queries_and_errors() {
        let q = parse_query("?code=abc%2Bdef&state=x&error_description=AADSTS65001%3A+consent");
        assert_eq!(q["code"], "abc+def");
        assert_eq!(q["error_description"], "AADSTS65001: consent");
        assert!(matches!(AuthError::from_entra("invalid_grant", "AADSTS700082 expired"), AuthError::InteractionRequired(_)));
        assert!(matches!(AuthError::from_entra("consent_required", "AADSTS65001"), AuthError::AdminConsentRequired(_)));
        assert!(matches!(AuthError::from_entra("access_denied", "user cancelled"), AuthError::ConsentDeclined(_)));
    }

    #[test]
    fn classifies_consent_errors_from_the_redirect() {
        // „Genehmigung erforderlich“ → „Ohne Zustimmung zur App zurückkehren“
        let declined = AuthError::from_entra("access_denied", "AADSTS65004: User declined to consent to access the app.");
        assert!(matches!(declined, AuthError::ConsentDeclined(_)));
        assert!(declined.to_string().starts_with("consent_declined: "));
        assert!(declined.needs_consent());
        for desc in ["AADSTS90094: The grant requires admin permission.", "AADSTS90095: Admin consent is required for the permissions requested by this application. An admin consent request may be sent to the admin."] {
            let e = AuthError::from_entra("access_denied", desc);
            assert!(matches!(e, AuthError::AdminConsentRequired(_)), "{desc}");
            assert!(e.to_string().starts_with("admin_consent_required: "));
        }
        assert!(matches!(AuthError::from_entra("invalid_grant", "AADSTS65001: The user or administrator has not consented"), AuthError::AdminConsentRequired(_)));
        assert!(matches!(AuthError::from_entra("access_denied", "the user did not consent"), AuthError::ConsentDeclined(_)));
        // echte Rückkehr von „Administratorgenehmigung erforderlich“ (18.11.2026): ohne Beschreibung, nur Subcode
        let real = AuthError::from_entra("access_denied", "");
        assert_eq!(real, AuthError::ConsentDeclined("access_denied".into()));
        assert!(real.needs_consent());
        assert!(!AuthError::from_entra("invalid_grant", "AADSTS700082 expired").needs_consent());
    }

    #[test]
    fn reads_account_from_id_token() {
        let claims = URL_SAFE_NO_PAD.encode(br#"{"tid":"9188040d-6c67-4c5b-b112-36a304b66dad","oid":"o1","name":"Alex","preferred_username":"alex@outlook.com"}"#);
        let t = TokenResponse { access_token: "a".into(), refresh_token: None, id_token: Some(format!("e30.{claims}.")), expires_in: Some(3600), scope: Some("https://graph.microsoft.com/Mail.ReadWrite User.Read openid offline_access".into()) };
        let a = account_from(&t).unwrap();
        assert_eq!(a.email, "alex@outlook.com");
        assert_eq!(a.tenant_id, super::super::config::MSA_TENANT_ID);
        assert_eq!(a.scopes, vec!["Mail.ReadWrite", "User.Read"]);
        assert_eq!(a.directory_roles, None, "ohne wids-Claim unbekannt, nicht „keine Rollen“");
    }

    #[test]
    fn one_list_without_duplicates_and_only_delegated_names() {
        let mut seen = std::collections::HashSet::new();
        for s in SCOPES_WORK {
            assert!(seen.insert(s.to_ascii_lowercase()), "doppelt: {s}");
            assert!(!s.contains("Directory") && !s.contains("Group.") && !s.contains("RoleManagement") && !s.contains("Application"), "{s}");
        }
        // abgedeckte Rechte stehen nicht doppelt in der Liste
        for s in LEGACY_SCOPES {
            assert!(!SCOPES_WORK.contains(s), "{s}");
        }
        // Rückfall: Altbüros mit TeamMember.Read.All behalten es
        assert_eq!(known(&["TeamMember.Read.All".into(), "Directory.Read.All".into(), "Mail.ReadWrite".into()]), vec!["TeamMember.Read.All".to_string(), "Mail.ReadWrite".to_string()]);
    }

    #[test]
    fn org_consent_roles_from_wids() {
        let mut a = Account { name: String::new(), email: String::new(), tenant_id: "t".into(), user_id: "o".into(), scopes: vec![], directory_roles: None };
        assert!(!can_consent_for_org(&a), "ohne Claim unbekannt");
        a.directory_roles = Some(vec!["b79fbf4d-3ef9-4689-8143-76b194e85509".into()]);
        assert!(!can_consent_for_org(&a));
        for r in CONSENT_ROLES {
            a.directory_roles = Some(vec![r.to_uppercase()]);
            assert!(can_consent_for_org(&a), "{r}");
        }
    }

    #[test]
    fn reads_directory_roles_from_wids() {
        let claims = URL_SAFE_NO_PAD.encode(format!(r#"{{"tid":"t","oid":"o","preferred_username":"a@b.c","wids":["{ROLE_GLOBAL_ADMIN}","b79fbf4d-3ef9-4689-8143-76b194e85509"]}}"#));
        let t = TokenResponse { access_token: "a".into(), refresh_token: None, id_token: Some(format!("e30.{claims}.")), expires_in: None, scope: None };
        let roles = account_from(&t).unwrap().directory_roles.unwrap();
        assert!(roles.iter().any(|r| r == ROLE_GLOBAL_ADMIN));
        // .default trägt das Präfix; erteilt wird ohne
        assert_eq!(scope_string(&[SCOPE_DEFAULT]), "openid profile offline_access https://graph.microsoft.com/.default");
    }
}
