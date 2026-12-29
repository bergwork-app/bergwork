//! Microsoft-Anmeldung für Microsoft Graph (E2). Die ganze Graph-Logik läuft im Frontend (src/graph);
//! hier nur, was ein Geheimnis berührt: Auth-Code + PKCE im System-Browser, Token tauschen und erneuern,
//! Refresh-Token im Schlüsselbund des Betriebssystems, Admin-Zustimmung.
//!
//! Einhängen (src-tauri/src/lib.rs):
//! - in `.setup(|app| …)`: `auth::setup(app)?;`
//! - in `generate_handler![…]`: die Befehle aus [`commands`] (Liste in docs/GRAPH.md)
//! - mobil zusätzlich im Deep-Link-Handler: `auth::deliver_redirect(&url)` (src/mobile.rs)
//!
//! Persönliche Konten (outlook.com) und Arbeitskonten: Mandant `common` lässt beide zu. Ablauf zweistufig
//! (inkrementelle Zustimmung, [`Auth::login`]); fehlt die Freigabe der IT, sagt es die App selbst und prüft still nach.

pub mod commands;
mod config;
mod hint;
pub(crate) mod log;
mod oauth;
mod redirect;
pub(crate) mod store;

use crate::i18n::tr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

pub use config::{AuthConfig, ConfigPatch, MSA_TENANT_ID};
pub use hint::system_account_hint;
pub use oauth::{Account, AuthError};
#[cfg(mobile)]
pub use redirect::{deliver_redirect, DeepLink};
#[cfg(any(desktop, test))]
pub use redirect::Loopback;
pub use redirect::{NoticeReturn, RedirectReceiver, APP_LINK};
#[cfg(test)]
pub use store::MemoryStore;
pub use store::TokenStore;

use config::Audience;
use oauth::{SCOPES_PERSONAL, SCOPES_SIGNIN, SCOPES_WORK, SCOPE_DEFAULT};

const ACCOUNT_FILE: &str = "graph-account.json";
/// Konto vor der letzten Anmeldung eines *anderen* Kontos (ohne Geheimnis): „Bei X bleiben“ stellt es wieder her
/// ([`Auth::decide_switch`]); sein Refresh-Token liegt unter eigenem Schlüssel weiter im Schlüsselbund.
const PREVIOUS_FILE: &str = "graph-account-previous.json";
/// Wartende Anmeldung (Konto nach Stufe 1, Freigabe der IT fehlt) – ohne Geheimnis; das Refresh-Token liegt im Schlüsselbund
const PENDING_FILE: &str = "graph-pending.json";
// 15 min: Sicherheitsstandards verlangen beim ersten Mal das Einrichten der Authenticator-App (dauert oft länger als 5 min)
const LOGIN_TIMEOUT: Duration = Duration::from_secs(900);

/// Öffnet eine Adresse im System-Browser (Tauri: opener-Plugin; Tests/Mock: direkt folgen)
pub type Opener<'a> = &'a (dyn Fn(&str) -> Result<(), String> + Sync);
/// Erzeugt den Rückweg (Desktop: Loopback, mobil: Deep-Link)
pub type ReceiverFactory<'a> = &'a (dyn Fn(&AuthConfig) -> Result<Box<dyn RedirectReceiver>, AuthError> + Sync);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsentResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
}

struct Session {
    access_token: String,
    valid_until: Instant,
    issued: Instant,
}

pub struct Auth {
    dir: PathBuf,
    store: Box<dyn TokenStore>,
    cfg: Mutex<AuthConfig>,
    account: Mutex<Option<Account>>,
    session: Mutex<Option<Session>>,
    /// Erneuern nacheinander (single flight): gleichzeitige Anfragen bekommen dasselbe frische Token
    refresh_lock: Mutex<()>,
    /// Erst bei der Übernahme sperren. Eine Netzantwort gehört genau einer Anmeldung.
    session_gen: Mutex<u64>,
    /// Zähler der Browser-Schritte: Abbrechen bzw. eine neue Anmeldung erhöht ihn, ein wartender Schritt endet dann
    login_gen: AtomicU64,
}

/// Rücksprung nach der Admin-Zustimmung über den **Link für die IT** (Punkt 63: echte Seite statt localhost). Seit 0.1.17
/// an: die App-Registrierung kennt die Adresse (Florian, 22.11.2026), die Seite ist online. Gegenstück:
/// `CONSENT_PAGE_LIVE` in src/domain/access.ts (ein Test hält beide gleich). Die Zustimmung am eigenen Rechner nutzt
/// immer den lokalen Empfänger.
pub const CONSENT_PAGE_LIVE: bool = true;
pub const CONSENT_PAGE_URL: &str = "https://bergwork.app/freigabe";
/// App-Registrierung von berg:work (release.config.json `graphClientId`); nur sie kennt die Freigabe-Seite
pub const BERGWORK_CLIENT_ID: &str = "2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3";

/// Umleitung des IT-Links: Freigabe-Seite für die Registrierung von berg:work, sonst localhost (mit festem Port, falls
/// eingestellt) – eine eigene Registrierung der Firma kennt nur localhost (sonst AADSTS50011)
pub fn consent_link_redirect(client_id: &str, port: Option<u16>) -> String {
    if CONSENT_PAGE_LIVE && client_id.eq_ignore_ascii_case(BERGWORK_CLIENT_ID) {
        return CONSENT_PAGE_URL.into();
    }
    match port.unwrap_or(0) {
        0 => "http://localhost".into(),
        p => format!("http://localhost:{p}"),
    }
}

impl Auth {
    pub fn new(dir: &Path, store: Box<dyn TokenStore>) -> Self {
        let account = std::fs::read_to_string(dir.join(ACCOUNT_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok());
        Self { dir: dir.to_path_buf(), store, cfg: Mutex::new(AuthConfig::load(dir)), account: Mutex::new(account), session: Mutex::new(None), refresh_lock: Mutex::new(()), session_gen: Mutex::new(0), login_gen: AtomicU64::new(0) }
    }

    pub fn config(&self) -> AuthConfig {
        lock(&self.cfg).clone()
    }

    pub fn persistent(&self) -> bool {
        self.store.persistent()
    }

    /// Einstellungen ändern; andere App/anderer Mandant → abmelden (Tokens passen nicht mehr)
    pub fn set_config(&self, patch: ConfigPatch) -> Result<AuthConfig, String> {
        let before = self.config();
        AuthConfig::save_patch(&self.dir, patch)?;
        let next = AuthConfig::load(&self.dir);
        if (&before.client_id, &before.tenant_id, &before.authority_host) != (&next.client_id, &next.tenant_id, &next.authority_host) {
            self.logout();
        }
        *lock(&self.cfg) = next.clone();
        Ok(next)
    }

    pub fn account(&self) -> Option<Account> {
        lock(&self.account).clone()
    }

    /// Refresh-Token je Konto (Mandant + Objekt-ID, wie MSAL): eine zweite Anmeldung überschreibt das erste nicht –
    /// „Bei X bleiben“ nach einem Kontowechsel meldete sonst beide ab (Prüfung 20.11.2026, Befund 4)
    fn token_key(cfg: &AuthConfig, account: &Account) -> String {
        format!("refresh:{}:{}:{}:{}", cfg.client_id, cfg.authority_host, account.tenant_id.to_ascii_lowercase(), account.user_id.to_ascii_lowercase())
    }

    /// Schlüssel bis 0.1.11 (ein Token für alle Konten)
    fn legacy_token_key(cfg: &AuthConfig) -> String {
        format!("refresh:{}:{}", cfg.client_id, cfg.authority_host)
    }

    /// Refresh-Token des Kontos; liegt es noch unter dem alten Schlüssel, wird es umgezogen
    fn refresh_token_of(&self, cfg: &AuthConfig, account: &Account) -> Option<String> {
        if let Some(rt) = self.store.get(&Self::token_key(cfg, account)) {
            return Some(rt);
        }
        let rt = self.store.get(&Self::legacy_token_key(cfg))?;
        if self.store.set(&Self::token_key(cfg, account), &rt).is_ok() {
            self.store.delete(&Self::legacy_token_key(cfg));
        }
        Some(rt)
    }

    /// Browser-Schritt abbrechen (Knopf „Abbrechen“): der wartende Schritt endet sofort mit `cancelled: …`
    pub fn cancel_login(&self) {
        self.log("browser", "abgebrochen");
        self.login_gen.fetch_add(1, Ordering::SeqCst);
    }

    /// Kontowechsel entschieden (Oberfläche, graph/sync.ts): `keep_new` = mit dem neuen Konto weiter (das vorige
    /// Refresh-Token wird gelöscht), sonst „Bei X bleiben“: die neue Anmeldung wird verworfen und das vorige Konto ist
    /// wieder angemeldet – sofern sein Refresh-Token noch da ist (`Some(konto)`), sonst `None` (neu anmelden).
    pub fn decide_switch(&self, keep_new: bool) -> Option<Account> {
        let mut generation = lock(&self.session_gen);
        *generation += 1;
        let cfg = self.config();
        let previous: Option<Account> = std::fs::read_to_string(self.dir.join(PREVIOUS_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok());
        let _ = std::fs::remove_file(self.dir.join(PREVIOUS_FILE));
        if keep_new {
            if let Some(p) = &previous {
                self.store.delete(&Self::token_key(&cfg, p));
            }
            self.log("switch", "neues Konto bleibt angemeldet");
            return self.account();
        }
        if let Some(now) = self.account() {
            self.store.delete(&Self::token_key(&cfg, &now));
        }
        self.clear_pending(&cfg);
        *lock(&self.session) = None;
        let back = previous.filter(|p| self.store.get(&Self::token_key(&cfg, p)).is_some());
        match &back {
            Some(p) => {
                let _ = std::fs::write(self.dir.join(ACCOUNT_FILE), serde_json::to_vec_pretty(p).unwrap_or_default());
                self.log("switch", "bisheriges Konto wieder angemeldet");
            }
            None => {
                let _ = std::fs::remove_file(self.dir.join(ACCOUNT_FILE));
                self.log("switch", "bisheriges Konto ohne Refresh-Token – neu anmelden");
            }
        }
        *lock(&self.account) = back.clone();
        back
    }

    /// Anmelden – zweistufig (inkrementelle Zustimmung, wie MSAL-Apps es machen):
    /// 1. im Browser nur Konto und Mandant (`openid profile offline_access User.Read`),
    /// 2. still über das Refresh-Token die eine Liste [`SCOPES_WORK`] (kein Browser).
    ///
    /// Persönliches Konto: die Person stimmt selbst zu (zweiter Browser-Schritt mit `login_hint`). Firmenkonto ohne
    /// Freigabe: Ist die Person selbst Administrator (`wids`), stimmt sie direkt im Anschluss für die ganze Firma zu
    /// (ein Zustimmungsfenster, [`Self::consent_for_org`]). Sonst bleibt Stufe 1 als *wartende Anmeldung* stehen
    /// ([`Self::pending`]) und `admin_consent_required: …` geht an die Oberfläche – sie zeigt den Link für die IT mit
    /// dem exakten Mandanten und prüft mit [`Self::check_consent`] still, bis die Freigabe da ist. `hint`: bekannte
    /// Adresse (z. B. Windows-Konto).
    pub fn login(&self, hint: Option<&str>, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<Account, AuthError> {
        self.log("login", "Start");
        let r = self.login_steps(hint, open, receiver);
        self.log_result("login", &r);
        r
    }

    fn login_steps(&self, hint: Option<&str>, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<Account, AuthError> {
        let cfg = self.config();
        if cfg.client_id.is_empty() {
            return Err(AuthError::Other(tr("Keine Client-ID eingerichtet (Unternehmenseinrichtung)", "No client ID set up (company setup)").into()));
        }
        self.clear_pending(&cfg);
        if cfg.audience() == Audience::Personal {
            let token = self.interactive(&cfg, SCOPES_PERSONAL, Hints { login: hint, domain: None, prompt: Some("select_account") }, open, receiver).map_err(personal_cancel)?;
            let account = oauth::account_from(&token)?;
            self.remember(&cfg, &token, account.clone())?;
            return Ok(account);
        }
        // Stufe 1: scheitert sie schon (Firma lässt für unverifizierte Apps gar keine Nutzerzustimmung zu), kommt
        // `access_denied` zurück → `consent_declined: …`, die Oberfläche zeigt den Weg über die IT ohne Konto
        let first = self.interactive(&cfg, SCOPES_SIGNIN, Hints { login: hint, domain: None, prompt: Some("select_account") }, open, receiver)?;
        let account = oauth::account_from(&first)?;
        self.log("login", &format!("Stufe 1 ok (Mandant {}, Refresh-Token {} Zeichen)", account.tenant_id, first.refresh_token.as_deref().map_or(0, str::len)));
        let home = self.home(&cfg, &account);
        if account.tenant_id == MSA_TENANT_ID {
            // persönliches Konto: keine IT, die Person gibt selbst frei
            let token = self.interactive(&cfg, SCOPES_PERSONAL, Hints { login: Some(&account.email), domain: Some("consumers"), prompt: None }, open, receiver).map_err(personal_cancel)?;
            return self.finish(&cfg, &token, &first, account);
        }
        // Stufe 2 still
        let rt = first.refresh_token.clone().unwrap_or_default();
        match self.silent_full("login", &home, &rt) {
            Ok(token) => self.finish(&cfg, &token, &first, account),
            Err(e) if e.needs_consent() => {
                self.log("login", &format!("Stufe 2: Freigabe fehlt ({e})"));
                self.save_pending(&cfg, &first, &account)?;
                if oauth::can_consent_for_org(&account) {
                    // kleine Firma: wer sich anmeldet, ist oft selbst Administrator – gleich für alle zustimmen
                    self.log("login", "Administrator: Zustimmung für die ganze Firma direkt im Anschluss");
                    // Fenster geschlossen oder abgebrochen: die IT-Seite zeigt denselben Weg noch einmal
                    return self.consent_for_org(&cfg, &account, &rt, open, receiver).map_err(|e| match e {
                        AuthError::Cancelled(m) => AuthError::AdminConsentRequired(m),
                        e => e,
                    });
                }
                let (email, tid) = (&account.email, &account.tenant_id);
                Err(AuthError::AdminConsentRequired(trf!("Freigabe fehlt für {email} (Mandant {tid}) – {e}", "Approval missing for {email} (tenant {tid}) – {e}")))
            }
            Err(e) => Err(e),
        }
    }

    /// Wartende Anmeldung (Stufe 1 geklappt, Freigabe der IT fehlt): Konto mit Mandant für den Zustimmungslink
    pub fn pending(&self) -> Option<Account> {
        std::fs::read_to_string(self.dir.join(PENDING_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok())
    }

    /// Still prüfen, ob die IT inzwischen freigegeben hat (Refresh-Token aus Stufe 1, kein Browser).
    /// `Some(konto)` = angemeldet; `None` = Freigabe fehlt noch; Fehler `interaction_required` = keine wartende Anmeldung.
    pub fn check_consent(&self) -> Result<Option<Account>, AuthError> {
        let r = self.check_consent_steps();
        match &r {
            Ok(None) => {}
            r => self.log_result("check_consent", r),
        }
        r
    }

    fn check_consent_steps(&self) -> Result<Option<Account>, AuthError> {
        let cfg = self.config();
        let account = self.pending().ok_or_else(|| AuthError::InteractionRequired(tr("Keine wartende Anmeldung", "No pending sign-in").into()))?;
        let rt = self.store.get(&Self::pending_key(&cfg)).ok_or_else(|| AuthError::InteractionRequired(tr("Kein Refresh-Token", "No refresh token").into()))?;
        match self.silent_full("check_consent", &self.home(&cfg, &account), &rt) {
            Ok(token) => {
                let stub = oauth::TokenResponse { access_token: String::new(), refresh_token: Some(rt), id_token: None, expires_in: None, scope: None };
                self.finish(&cfg, &token, &stub, account).map(Some)
            }
            Err(e) if e.needs_consent() => Ok(None),
            Err(e @ AuthError::InteractionRequired(_)) => {
                self.clear_pending(&cfg);
                Err(e)
            }
            Err(e) => Err(e),
        }
    }

    /// „Ich bin Administrator – für die ganze Firma zustimmen“ (IT-Seite): Administratorzustimmung im Browser für den
    /// Mandanten der wartenden Anmeldung, danach still angemeldet. Ohne wartende Anmeldung zuerst Stufe 1 (Konto und
    /// Mandant). Ist die Person kein Administrator, antwortet Microsoft mit „Genehmigung erforderlich“ →
    /// `admin_consent_required: …`; die wartende Anmeldung bleibt dabei bestehen.
    pub fn consent_interactive(&self, hint: Option<&str>, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<Account, AuthError> {
        self.log("consent_org", "Start");
        let r = self.consent_steps(hint, open, receiver);
        self.log_result("consent_org", &r);
        r
    }

    fn consent_steps(&self, hint: Option<&str>, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<Account, AuthError> {
        let cfg = self.config();
        let (account, rt) = match (self.pending(), self.store.get(&Self::pending_key(&cfg))) {
            (Some(a), Some(rt)) => (a, rt),
            _ => {
                let first = self.interactive(&cfg, SCOPES_SIGNIN, Hints { login: hint, domain: None, prompt: Some("select_account") }, open, receiver)?;
                let account = oauth::account_from(&first)?;
                self.save_pending(&cfg, &first, &account)?;
                (account, first.refresh_token.unwrap_or_default())
            }
        };
        self.consent_for_org(&cfg, &account, &rt, open, receiver)
    }

    /// Administratorzustimmung (`/adminconsent`, `.default`) für den Mandanten des Kontos, danach still alle Rechte
    /// über das Refresh-Token der Stufe 1 (kein zweites Anmelden)
    fn consent_for_org(&self, cfg: &AuthConfig, account: &Account, rt: &str, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<Account, AuthError> {
        let r = self.admin_consent(Some(&account.tenant_id), open, receiver)?;
        if !r.ok {
            let why = r.error.unwrap_or_else(|| "access_denied".into());
            self.log("consent_org", &format!("nicht erteilt ({why})"));
            return Err(AuthError::AdminConsentRequired(trf!("Microsoft verlangt die Freigabe durch die IT – {why}", "Microsoft requires approval by IT – {why}")));
        }
        let token = self.silent_full("consent_org", &self.home(cfg, account), rt)?;
        let stub = oauth::TokenResponse { access_token: String::new(), refresh_token: Some(rt.to_string()), id_token: None, expires_in: None, scope: None };
        self.finish(cfg, &token, &stub, account.clone())
    }

    /// Alle Rechte still über das Refresh-Token: die eine Liste [`SCOPES_WORK`]. Fehlt dafür die Zustimmung, fragt es,
    /// was im Mandanten erteilt ist (`.default`) – eine einzelne fehlende Zustimmung (die IT hat bewusst etwas
    /// ausgelassen oder zurückgenommen, oder alte Teil-Freigaben aus der Zeit der Nutzer-Stufe) kostet so nie die übrigen
    /// (GRAPH.md §6). Bei Anmeldung und stillem Warten zählt `.default` nur, wenn mehr als das Konto erteilt ist – sonst
    /// heißt es weiter „Freigabe fehlt“; angemeldet („Neu prüfen“) gilt, was erteilt ist.
    /// Protokolliert angefragte und erteilte Berechtigungen (Namen, nie Tokens).
    fn silent_full(&self, stage: &str, home: &AuthConfig, rt: &str) -> Result<oauth::TokenResponse, AuthError> {
        // stilles Warten auf die IT fragt regelmäßig – nur das Ergebnis mit Freigabe protokollieren
        let quiet = stage == "check_consent";
        let log = |m: &str| if !quiet { self.log(stage, m) };
        let all: Vec<String> = SCOPES_WORK.iter().map(|s| s.to_string()).collect();
        log(&format!("still: frage alle {} Berechtigungen an", all.len()));
        // mehr als das Konto erteilt? Angemeldet („Neu prüfen“) gilt, was erteilt ist; Anmeldung und stilles Warten
        // brauchen mindestens ein Graph-Recht, sonst heißt es „Freigabe fehlt“
        let enough = |t: &oauth::TokenResponse| stage == "refresh_scopes" || oauth::known(&oauth::granted(t)).iter().any(|s| !SCOPES_SIGNIN.iter().any(|x| x.eq_ignore_ascii_case(s)));
        let r = match oauth::refresh(home, rt, &all) {
            // Entra antwortet sonst mit AADSTS65001; ein Server, der stattdessen still nur das Konto erteilt (#382: der
            // Mock im Code-Weg), darf nicht als Anmeldung gelten
            Ok(t) if !enough(&t) => {
                log("still: Antwort ohne Graph-Rechte (nur das Konto) – Freigabe fehlt");
                Err(AuthError::AdminConsentRequired("nur das Konto erteilt (Antwort ohne Graph-Rechte)".into()))
            }
            Err(e) if e.needs_consent() => {
                log(&format!("still: nicht alle erteilt ({e}) – frage an, was erteilt ist (.default)"));
                match oauth::refresh(home, rt, &[SCOPE_DEFAULT.to_string()]) {
                    Ok(t) if enough(&t) => Ok(t),
                    Ok(_) => Err(e),
                    Err(d) => Err(if d.needs_consent() { e } else { d }),
                }
            }
            other => other,
        };
        match &r {
            Ok(t) => {
                let granted = oauth::known(&oauth::granted(t));
                let missing: Vec<&str> = SCOPES_WORK.iter().copied().filter(|s| !granted.iter().any(|g| g.eq_ignore_ascii_case(s))).collect();
                self.log(stage, &format!("still: erteilt {} Berechtigungen: {}; fehlt: {}", granted.len(), granted.join(" "), if missing.is_empty() { "nichts".into() } else { missing.join(", ") }));
            }
            Err(e) => log(&format!("still: gescheitert: {e}")),
        }
        r
    }

    /// Angemeldetes Konto: still nachsehen, ob inzwischen mehr erteilt ist (z. B. die IT hat über den
    /// Zustimmungslink freigegeben) – ohne Browser. Aktualisiert die gespeicherten Berechtigungen
    /// (`graph-account.json`) und das Zugriffstoken. Wartet stattdessen eine Anmeldung auf die IT, prüft das
    /// [`Self::check_consent`]. `Ok(None)` = weder angemeldet noch wartend.
    pub fn refresh_scopes(&self) -> Result<Option<Account>, AuthError> {
        let r = self.refresh_scopes_steps();
        self.log_result("refresh_scopes", &r);
        r
    }

    fn refresh_scopes_steps(&self) -> Result<Option<Account>, AuthError> {
        let generation = *lock(&self.session_gen);
        let cfg = self.config();
        let Some(account) = self.account() else {
            if self.pending().is_some() {
                return self.check_consent();
            }
            return Ok(None);
        };
        if account.tenant_id == MSA_TENANT_ID || cfg.audience() == Audience::Personal {
            self.log("refresh_scopes", "persönliches Konto – keine IT-Freigabe nötig");
            return Ok(Some(account));
        }
        let rt = self.refresh_token_of(&cfg, &account).ok_or_else(|| AuthError::InteractionRequired(tr("Kein Refresh-Token", "No refresh token").into()))?;
        let before = account.scopes.clone();
        let result = self.silent_full("refresh_scopes", &self.home(&cfg, &account), &rt);
        let _guard = self.same_session(generation)?;
        let token = match result {
            Ok(t) => t,
            Err(e @ AuthError::InteractionRequired(_)) => {
                // Refresh-Token bleibt (Befund 14: MFA/bedingter Zugriff verlangt nur einen Browser-Schritt)
                *lock(&self.session) = None;
                return Err(e);
            }
            Err(e) => return Err(e),
        };
        let granted = oauth::known(&oauth::granted(&token));
        let next = Self::updated(account, &token, granted);
        let added: Vec<&String> = next.scopes.iter().filter(|s| !before.contains(s)).collect();
        let removed: Vec<&String> = before.iter().filter(|s| !next.scopes.iter().any(|n| n.eq_ignore_ascii_case(s))).collect();
        self.log("refresh_scopes", &format!("{} → {} Berechtigungen{}{}", before.len(), next.scopes.len(), if added.is_empty() { String::new() } else { format!(", neu: {}", added.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")) }, if removed.is_empty() { String::new() } else { format!(", zurückgenommen: {}", removed.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")) }));
        self.save_account(&cfg, &token, next.clone())?;
        Ok(Some(next))
    }

    /// Erneuern im Heimatmandanten des Kontos (bei „common“ sonst evtl. falscher Mandant)
    fn home(&self, cfg: &AuthConfig, account: &Account) -> AuthConfig {
        AuthConfig { tenant_id: if cfg.audience() == Audience::Any { account.tenant_id.clone() } else { cfg.tenant_id.clone() }, ..cfg.clone() }
    }

    /// Volle Berechtigungen sind da: Konto mit den erteilten Berechtigungen merken, wartende Anmeldung löschen
    fn finish(&self, cfg: &AuthConfig, token: &oauth::TokenResponse, first: &oauth::TokenResponse, mut account: Account) -> Result<Account, AuthError> {
        account.scopes = oauth::known(&oauth::granted(token));
        let merged = oauth::TokenResponse {
            access_token: token.access_token.clone(),
            refresh_token: token.refresh_token.clone().or(first.refresh_token.clone()),
            id_token: None,
            expires_in: token.expires_in,
            scope: token.scope.clone(),
        };
        self.clear_pending(cfg);
        self.remember(cfg, &merged, account.clone())?;
        Ok(account)
    }

    fn pending_key(cfg: &AuthConfig) -> String {
        format!("pending:{}:{}", cfg.client_id, cfg.authority_host)
    }

    /// Refresh-Token der Stufe 1 im selben sicheren Speicher wie die übrigen Tokens, Konto (ohne Geheimnis) als Datei
    fn save_pending(&self, cfg: &AuthConfig, first: &oauth::TokenResponse, account: &Account) -> Result<(), AuthError> {
        if let Some(rt) = &first.refresh_token {
            self.store.set(&Self::pending_key(cfg), rt).map_err(|e| AuthError::Other(trf!("Schlüsselbund: {e}", "Keychain: {e}")))?;
        }
        let _ = std::fs::create_dir_all(&self.dir);
        std::fs::write(self.dir.join(PENDING_FILE), serde_json::to_vec_pretty(account).unwrap_or_default()).map_err(|e| AuthError::Other(e.to_string()))
    }

    fn clear_pending(&self, cfg: &AuthConfig) {
        self.store.delete(&Self::pending_key(cfg));
        let _ = std::fs::remove_file(self.dir.join(PENDING_FILE));
    }

    fn interactive(&self, cfg: &AuthConfig, scopes: &[&str], hints: Hints<'_>, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<oauth::TokenResponse, AuthError> {
        let gen = self.login_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let rx = receiver(cfg)?;
        let redirect_uri = rx.redirect_uri();
        let pkce = oauth::Pkce::new();
        let state = oauth::random_string(16);
        let url = oauth::authorize_url(cfg, &oauth::AuthorizeParams { redirect_uri: &redirect_uri, state: &state, challenge: &pkce.challenge, scopes, login_hint: hints.login, domain_hint: hints.domain, prompt: hints.prompt });
        open(&url).map_err(AuthError::Other)?;
        let params = rx.wait_or_cancel(LOGIN_TIMEOUT, &|| self.login_gen.load(Ordering::SeqCst) != gen)?;
        if params.get("state").map(String::as_str) != Some(state.as_str()) {
            return Err(AuthError::Other(tr("Antwort gehört nicht zu dieser Anmeldung (state)", "Response doesn't belong to this sign-in (state)").into()));
        }
        if let Some(e) = params.get("error") {
            // Microsoft schickt nach „Genehmigung erforderlich“ → „ohne Zustimmung zurück“ nur `error_subcode=cancel`
            let description = match (params.get("error_description").filter(|d| !d.is_empty()), params.get("error_subcode")) {
                (Some(d), _) => d.clone(),
                (None, Some(sub)) => format!("error_subcode={sub}"),
                (None, None) => String::new(),
            };
            return Err(AuthError::from_entra(e, &description));
        }
        let code = params.get("code").ok_or_else(|| AuthError::Other(tr("Kein Code in der Antwort", "No code in the response").into()))?;
        self.log("browser", "Code erhalten, tausche gegen Token");
        oauth::exchange_code(cfg, code, &redirect_uri, &pkce.verifier, scopes)
    }

    fn remember(&self, cfg: &AuthConfig, token: &oauth::TokenResponse, account: Account) -> Result<(), AuthError> {
        let mut generation = lock(&self.session_gen);
        *generation += 1;
        self.save_account(cfg, token, account)
    }

    fn same_session(&self, generation: u64) -> Result<std::sync::MutexGuard<'_, u64>, AuthError> {
        let guard = lock(&self.session_gen);
        if *guard != generation {
            return Err(AuthError::Cancelled(tr("Anmeldung geändert", "Sign-in changed").into()));
        }
        Ok(guard)
    }

    fn save_account(&self, cfg: &AuthConfig, token: &oauth::TokenResponse, account: Account) -> Result<(), AuthError> {
        if let Some(rt) = &token.refresh_token {
            self.store.set(&Self::token_key(cfg, &account), rt).map_err(|e| AuthError::Other(trf!("Schlüsselbund: {e}", "Keychain: {e}")))?;
        }
        let _ = std::fs::create_dir_all(&self.dir);
        // anderes Konto als bisher: das bisherige merken (Kontowechsel-Rückfrage entscheidet, decide_switch)
        if let Some(prev) = self.account().filter(|p| !same_account(p, &account)) {
            let _ = std::fs::write(self.dir.join(PREVIOUS_FILE), serde_json::to_vec_pretty(&prev).unwrap_or_default());
        }
        let _ = std::fs::write(self.dir.join(ACCOUNT_FILE), serde_json::to_vec_pretty(&account).unwrap_or_default());
        *lock(&self.account) = Some(account);
        let now = Instant::now();
        *lock(&self.session) = Some(Session { access_token: token.access_token.clone(), valid_until: now + Duration::from_secs(token.expires_in.unwrap_or(3600).saturating_sub(300)), issued: now });
        Ok(())
    }

    /// Konto nach einem Erneuern: erteilte Berechtigungen, Name/Adresse/Verzeichnisrollen aus einem mitgelieferten
    /// ID-Token (Adresse kann sich ändern, Objekt-ID und Mandant nicht)
    fn updated(account: Account, token: &oauth::TokenResponse, granted: Vec<String>) -> Account {
        let fresh = token.id_token.as_ref().and_then(|_| oauth::account_from(token).ok()).filter(|a| same_account(a, &account));
        let scopes = if granted.is_empty() { account.scopes.clone() } else { granted };
        match fresh {
            Some(f) => Account {
                name: if f.name.is_empty() { account.name } else { f.name },
                email: if f.email.is_empty() { account.email } else { f.email },
                directory_roles: f.directory_roles.or(account.directory_roles),
                scopes,
                ..account
            },
            None => Account { scopes, ..account },
        }
    }

    /// Zugriffstoken: aus dem Speicher, sonst über das Refresh-Token. `InteractionRequired` → neu anmelden.
    ///
    /// Gleichzeitige Aufrufe erneuern nur einmal (Sperre, Befund 11). Hat die IT eine Berechtigung zurückgenommen,
    /// scheitert das Erneuern mit den gespeicherten Berechtigungen an AADSTS65001 – dann still mit `.default` (was
    /// noch erteilt ist); das Konto trägt danach weniger Berechtigungen, die Oberfläche sieht es an
    /// [`Self::account`] und sagt es (Befund 2). Das Refresh-Token bleibt auch bei `interaction_required` liegen:
    /// MFA/bedingter Zugriff verlangen nur einen neuen Browser-Schritt (Befund 14).
    pub fn token(&self, force_refresh: bool) -> Result<String, AuthError> {
        let asked = Instant::now();
        let generation = *lock(&self.session_gen);
        let fresh = |after: Option<Instant>| lock(&self.session).as_ref().filter(|s| s.valid_until > Instant::now() && after.is_none_or(|a| s.issued > a)).map(|s| s.access_token.clone());
        if !force_refresh {
            if let Some(t) = fresh(None) {
                return Ok(t);
            }
        }
        let _flight = lock(&self.refresh_lock);
        let session = self.same_session(generation)?;
        // inzwischen von einem anderen Aufruf erneuert (erzwungen nach 401: nur ein Token, das nach der Frage kam)
        if let Some(t) = fresh(force_refresh.then_some(asked)) {
            return Ok(t);
        }
        let cfg = self.config();
        let account = self.account().ok_or_else(|| AuthError::InteractionRequired(tr("Nicht angemeldet", "Not signed in").into()))?;
        drop(session);
        let rt = self.refresh_token_of(&cfg, &account).ok_or_else(|| AuthError::InteractionRequired(tr("Kein Refresh-Token", "No refresh token").into()))?;
        // Erneuern im Heimatmandanten des Kontos (bei „common“ sonst evtl. falscher Mandant)
        let tenant_cfg = self.home(&cfg, &account);
        // nur, was diese Fassung anfragt (ältere fragten zusätzlich Stufen an, die berg:work nicht mehr nutzt)
        let ask = Some(oauth::known(&account.scopes)).filter(|k| !k.is_empty()).unwrap_or_else(|| account.scopes.clone());
        let result = match oauth::refresh(&tenant_cfg, &rt, &ask) {
            Err(e) if e.needs_consent() => {
                self.log("token", &format!("Berechtigungen nicht mehr erteilt ({e}) – frage an, was noch erteilt ist (.default)"));
                oauth::refresh(&tenant_cfg, &rt, &[SCOPE_DEFAULT.to_string()])
            }
            other => other,
        };
        let _guard = self.same_session(generation)?;
        match result {
            Ok(t) => {
                let before = account.scopes.clone();
                let next = Self::updated(account, &t, oauth::known(&oauth::granted(&t)));
                let removed: Vec<&String> = before.iter().filter(|s| !next.scopes.iter().any(|n| n.eq_ignore_ascii_case(s))).collect();
                if !removed.is_empty() {
                    self.log("token", &format!("zurückgenommen: {}", removed.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
                }
                let token = t.access_token.clone();
                self.save_account(&cfg, &t, next)?;
                Ok(token)
            }
            Err(e) => {
                self.log("token", &format!("Erneuern gescheitert: {e}"));
                if matches!(e, AuthError::InteractionRequired(_)) || e.needs_consent() {
                    *lock(&self.session) = None;
                }
                Err(e)
            }
        }
    }

    pub fn logout(&self) {
        let mut generation = lock(&self.session_gen);
        *generation += 1;
        self.log("logout", "abgemeldet");
        let cfg = self.config();
        if let Some(a) = self.account() {
            self.store.delete(&Self::token_key(&cfg, &a));
        }
        self.store.delete(&Self::legacy_token_key(&cfg));
        // ein beim Kontowechsel gemerktes Konto gehört mit abgemeldet (sonst bliebe sein Token liegen)
        if let Some(p) = std::fs::read_to_string(self.dir.join(PREVIOUS_FILE)).ok().and_then(|s| serde_json::from_str::<Account>(&s).ok()) {
            self.store.delete(&Self::token_key(&cfg, &p));
        }
        let _ = std::fs::remove_file(self.dir.join(PREVIOUS_FILE));
        self.clear_pending(&cfg);
        let _ = std::fs::remove_file(self.dir.join(ACCOUNT_FILE));
        *lock(&self.account) = None;
        *lock(&self.session) = None;
    }

    /// Mandanten-ID zur Domain einer Adresse (ohne Anmeldung, [`oauth::tenant_of`])
    pub fn tenant_of(&self, email_or_domain: &str) -> Option<String> {
        if hint::personal_domain(email_or_domain) {
            return None;
        }
        oauth::tenant_of(&self.config(), email_or_domain)
    }

    pub fn admin_consent_url(&self, tenant: Option<&str>) -> String {
        let cfg = self.config();
        oauth::admin_consent_url(&cfg, tenant, &consent_link_redirect(&cfg.client_id, cfg.redirect_port), &oauth::random_string(8))
    }

    /// Admin-Zustimmung im Browser einholen (nur Globaler Admin / Administrator für privilegierte Rollen)
    pub fn admin_consent(&self, tenant: Option<&str>, open: Opener<'_>, receiver: ReceiverFactory<'_>) -> Result<ConsentResult, AuthError> {
        let cfg = self.config();
        let gen = self.login_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let rx = receiver(&cfg)?;
        let state = oauth::random_string(16);
        open(&oauth::admin_consent_url_explicit(&cfg, tenant, &rx.redirect_uri(), &state)).map_err(AuthError::Other)?;
        let p = rx.wait_or_cancel(LOGIN_TIMEOUT, &|| self.login_gen.load(Ordering::SeqCst) != gen)?;
        if p.get("state").map(String::as_str) != Some(state.as_str()) {
            return Err(AuthError::Other(tr("Antwort gehört nicht zu dieser Zustimmung (state)", "Response doesn't belong to this consent (state)").into()));
        }
        let ok = p.get("admin_consent").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false);
        Ok(ConsentResult { ok, error: p.get("error_description").or(p.get("error")).cloned(), tenant: p.get("tenant").cloned() })
    }
}

impl Auth {
    /// Anmelde-Protokoll im Datenordner (`auth.log`, ohne Geheimnisse, [`log`])
    fn log(&self, stage: &str, msg: &str) {
        log::append(&self.dir, stage, msg);
    }

    fn log_result<T>(&self, stage: &str, r: &Result<T, AuthError>) {
        match r {
            Ok(_) => self.log(stage, "ok"),
            Err(e) => self.log(stage, &format!("Fehler: {e}")),
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Hints<'a> {
    login: Option<&'a str>,
    domain: Option<&'a str>,
    prompt: Option<&'a str>,
}

/// Persönliches Konto: `access_denied` heißt hier „selbst abgelehnt“ – keine IT, die man fragen könnte
fn personal_cancel(e: AuthError) -> AuthError {
    match e {
        AuthError::ConsentDeclined(m) => AuthError::Cancelled(m),
        e => e,
    }
}

/// Dasselbe Konto: Mandant + Objekt-ID (die Adresse kann sich ändern, Befund 6)
fn same_account(a: &Account, b: &Account) -> bool {
    a.tenant_id.eq_ignore_ascii_case(&b.tenant_id) && a.user_id.eq_ignore_ascii_case(&b.user_id)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Datenordner wie beim Zustand (BERGWORK_DATA_DIR für Tests/tragbaren Betrieb)
fn data_dir(app: &tauri::App) -> Result<PathBuf, Box<dyn std::error::Error>> {
    use tauri::Manager;
    Ok(match std::env::var_os("BERGWORK_DATA_DIR") {
        Some(d) => PathBuf::from(d),
        None => app.path().app_data_dir()?,
    })
}

/// In `.setup(…)` aufrufen
pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Manager;
    let dir = data_dir(app)?;
    let identifier = app.config().identifier.clone();
    // Handy: Android-Keystore (src/mobile.rs), Desktop: Schlüsselbund des Betriebssystems
    #[cfg(mobile)]
    let store = crate::mobile::store(app, &identifier);
    #[cfg(not(mobile))]
    let store = store::best(&identifier);
    app.manage(Arc::new(Auth::new(&dir, store)));
    Ok(())
}

/// Rückweg dieses Geräts: Desktop Loopback, mobil Deep-Link
pub fn platform_receiver(cfg: &AuthConfig) -> Result<Box<dyn RedirectReceiver>, AuthError> {
    #[cfg(mobile)]
    {
        Ok(Box::new(DeepLink::new(&cfg.mobile_redirect_uri)))
    }
    #[cfg(not(mobile))]
    {
        Ok(Box::new(Loopback::bind(cfg.redirect_port)?))
    }
}

/// Nur gegen den lokalen Mock (Ende-zu-Ende-Tests ohne Browser): dem Anmelde-Link selbst folgen
pub fn follow_without_browser(url: &str) -> Result<(), String> {
    let agent: ureq::Agent = ureq::Agent::config_builder().max_redirects(0).http_status_as_error(false).build().into();
    let res = agent.get(url).call().map_err(|e| e.to_string())?;
    let location = res.headers().get("location").and_then(|v| v.to_str().ok()).ok_or("Mock leitete nicht weiter")?.to_string();
    let target = location.replace("http://localhost:", "http://127.0.0.1:");
    std::thread::spawn(move || {
        let _ = ureq::get(&target).call();
    });
    Ok(())
}

#[cfg(test)]
mod tests;
