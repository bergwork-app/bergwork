//! Lokale Schnittstelle für Skripte, Rechnungs-/Kalkulationssoftware und KI-Agenten (docs/API-MCP.md).
//!
//! HTTP nur auf 127.0.0.1 ([`server`]): REST unter `/api/v1/…`, MCP (Streamable HTTP) unter `/mcp`. Hier liegen nur
//! Transport, Anmeldung (Token je Client, [`clients`]), Freigabe beim ersten Verbinden und das Protokoll der letzten
//! Aufrufe. Ausgeführt wird jede Anfrage im Frontend: Ereignis `api-request` → `src/features/api` (dieselben
//! Domänenfunktionen und `mutate` wie die Oberfläche, also Rückgängig und Microsoft-365-Abgleich) → Befehl
//! `api_respond`. [`bridge`] ist die stdio-Brücke für MCP-Clients ohne HTTP (`bergwork-projects --mcp-stdio`).

pub mod bridge;
mod clients;
pub mod commands;
/// Auch mobil übersetzt (der Knopf erscheint dort nicht; Befehle melden einen Fehler ohne Einstellungsordner)
pub mod connect;
/// `--mcp-install/--mcp-uninstall/--mcp-status`: ein Agent verbindet die App selbst, Bestätigung in der App
pub mod requests;
mod server;

use crate::i18n::tr;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use clients::{Client, Confirm, Scope};
use clients::ClientStore;

pub const DEFAULT_PORT: u16 = 47821;
const SETTINGS_FILE: &str = "api.json";
const LOG_SIZE: usize = 200;
/// Wie lange eine Anfrage auf das Frontend wartet (Bestätigung in der App eingeschlossen)
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
/// Wie lange die Freigabe eines neuen Clients offen bleibt
pub const PAIR_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub port: u16,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: false, port: DEFAULT_PORT }
    }
}

/// Was der Server an das Frontend weiterreicht
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Forward {
    pub id: u64,
    /// "rest" | "mcp"
    pub kind: &'static str,
    pub method: String,
    pub path: String,
    pub query: String,
    /// nur die für REST/MCP nötigen Kopfzeilen, Namen klein
    pub headers: HashMap<String, String>,
    pub body: String,
    pub client: Client,
}

/// Antwort des Frontends
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub status: u16,
    #[serde(default)]
    pub content_type: Option<String>,
    #[serde(default)]
    pub body: String,
}

impl Reply {
    pub fn json(status: u16, value: &Value) -> Self {
        Self { status, content_type: Some("application/json".into()), body: value.to_string() }
    }
    pub fn error(status: u16, message: &str) -> Self {
        Self::json(status, &serde_json::json!({ "error": message }))
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub at: String,
    pub client_id: Option<String>,
    pub client: String,
    pub method: String,
    /// Pfad bzw. MCP-Methode und Werkzeug
    pub target: String,
    pub status: u16,
    pub ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub id: u64,
    pub name: String,
    pub scopes: Vec<Scope>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairAnswer {
    pub approve: bool,
    #[serde(default)]
    pub scopes: Option<Vec<Scope>>,
    #[serde(default)]
    pub confirm: Option<Confirm>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub port: u16,
    pub running: bool,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub clients: Vec<Client>,
    /// Frontend hört zu (sonst antwortet der Server mit 503)
    pub attached: bool,
    /// Programmdatei (für die stdio-Brücke `--mcp-stdio` in Client-Konfigurationen)
    pub exe: String,
}

/// Ereignisse an das Frontend (Tauri: `emit_to("main", …)`, Tests: eigener Empfänger)
pub type Emit = Box<dyn Fn(&str, Value) + Send + Sync>;

pub struct Api {
    pub(crate) inner: Arc<Inner>,
}

pub(crate) struct Inner {
    dir: PathBuf,
    settings: Mutex<Settings>,
    clients: Mutex<ClientStore>,
    log: Mutex<VecDeque<LogEntry>>,
    pending: Mutex<HashMap<u64, mpsc::Sender<Reply>>>,
    pairings: Mutex<HashMap<u64, mpsc::Sender<PairAnswer>>>,
    next: AtomicU64,
    attached: AtomicBool,
    emit: Emit,
    server: Mutex<Option<server::Running>>,
    error: Mutex<Option<String>>,
    pub(crate) version: String,
}

/// Jetzt als ISO-8601 (UTC, Sekunden)
pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    iso(secs)
}

fn iso(secs: u64) -> String {
    let days = i64::try_from(secs / 86_400).unwrap_or(0);
    let rem = secs % 86_400;
    // Tage seit 1970 → Datum (Howard Hinnant, civil_from_days)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

pub fn load_settings(dir: &Path) -> Settings {
    std::fs::read_to_string(dir.join(SETTINGS_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

impl Api {
    pub fn new(dir: PathBuf, version: String, emit: Emit) -> Self {
        let mut settings = load_settings(&dir);
        // Tests/zweite Instanz: eigener Port
        if let Some(port) = std::env::var("BERGWORK_API_PORT").ok().and_then(|p| p.parse().ok()) {
            settings.port = port;
        }
        let clients = ClientStore::load(&dir);
        Self {
            inner: Arc::new(Inner {
                dir,
                settings: Mutex::new(settings),
                clients: Mutex::new(clients),
                log: Mutex::new(VecDeque::new()),
                pending: Mutex::new(HashMap::new()),
                pairings: Mutex::new(HashMap::new()),
                next: AtomicU64::new(1),
                attached: AtomicBool::new(false),
                emit,
                server: Mutex::new(None),
                error: Mutex::new(None),
                version,
            }),
        }
    }

    /// Beim Start: läuft, wenn eingeschaltet
    pub fn start_if_enabled(&self) {
        if self.settings().enabled {
            self.restart(false);
        }
    }

    pub fn settings(&self) -> Settings {
        self.inner.settings.lock().map(|s| s.clone()).unwrap_or_default()
    }

    pub fn status(&self) -> Status {
        let settings = self.settings();
        let running = self.inner.server.lock().map(|s| s.as_ref().map(|r| r.port)).ok().flatten();
        let port = running.unwrap_or(settings.port);
        Status {
            enabled: settings.enabled,
            port,
            running: running.is_some(),
            url: format!("http://127.0.0.1:{port}"),
            error: self.inner.error.lock().ok().and_then(|e| e.clone()),
            clients: self.inner.clients.lock().map(|c| c.list.iter().map(Client::public).collect()).unwrap_or_default(),
            attached: self.inner.attached.load(Ordering::SeqCst),
            exe: std::env::current_exe().map(|p| dunce::simplified(&p).to_string_lossy().into_owned()).unwrap_or_default(),
        }
    }

    /// An/aus und Port; startet den Server bei Bedarf neu
    pub fn configure(&self, enabled: Option<bool>, port: Option<u16>) -> Result<Status, String> {
        {
            let mut s = self.inner.settings.lock().map_err(|e| e.to_string())?;
            if let Some(enabled) = enabled {
                s.enabled = enabled;
            }
            if let Some(port) = port {
                if port < 1024 {
                    return Err(tr("Port muss ab 1024 liegen.", "Port must be 1024 or higher.").into());
                }
                s.port = port;
            }
            let json = serde_json::to_vec_pretty(&*s).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&self.inner.dir).map_err(|e| e.to_string())?;
            crate::fsops::replace_file(&self.inner.dir.join(SETTINGS_FILE), &json).map_err(|e| e.to_string())?;
        }
        self.restart(true);
        Ok(self.status())
    }

    /// Läuft sie schon wie eingestellt, bleibt sie laufen: ein Neustart risse verbundene Assistenten ab, und der alte
    /// Port ist einen Moment lang noch belegt (so war sie nach dem zweiten „Verbinden“ aus, Xvfb-Lauf 21.12.2026).
    /// `retry`: der eigene alte Port wird erst verzögert frei (aus und gleich wieder an, Portwechsel) – bis zu 3 s warten.
    fn restart(&self, retry: bool) {
        if let Ok(mut slot) = self.inner.server.lock() {
            let settings = self.settings();
            if settings.enabled && slot.as_ref().is_some_and(|r| r.port == settings.port) {
                return;
            }
            if let Some(running) = slot.take() {
                running.stop();
            }
            if let Ok(mut e) = self.inner.error.lock() {
                *e = None;
            }
            if !settings.enabled {
                return;
            }
            let mut started = server::start(Arc::clone(&self.inner), settings.port);
            for _ in 0..if retry { 60 } else { 0 } {
                if started.is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
                started = server::start(Arc::clone(&self.inner), settings.port);
            }
            match started {
                Ok(running) => *slot = Some(running),
                Err(error) => {
                    // nur Port und Systemmeldung, kein Token, kein Pfad
                    crate::applog::write("error", &format!("[schnittstelle] eingeschaltet, startet aber nicht: {error}"));
                    if let Ok(mut e) = self.inner.error.lock() {
                        *e = Some(error);
                    }
                }
            }
        }
    }

    /// Nimmt die Schnittstelle wirklich Verbindungen an? (nicht nur „eingeschaltet“)
    pub fn reachable(&self) -> bool {
        let status = self.status();
        status.running && std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], status.port)), Duration::from_secs(2)).is_ok()
    }

    pub fn stop(&self) {
        if let Some(running) = self.inner.server.lock().ok().and_then(|mut s| s.take()) {
            running.stop();
        }
    }

    pub fn attach(&self, on: bool) {
        self.inner.attached.store(on, Ordering::SeqCst);
    }

    pub fn create_client(&self, name: &str, scopes: Vec<Scope>, confirm: Confirm) -> Result<(Client, String), String> {
        let mut store = self.inner.clients.lock().map_err(|e| e.to_string())?;
        let (client, token) = store.create(name, scopes, confirm, false, now_iso())?;
        Ok((client.public(), token))
    }

    pub fn update_client(&self, id: &str, name: Option<String>, scopes: Option<Vec<Scope>>, confirm: Option<Confirm>) -> Result<Client, String> {
        let mut store = self.inner.clients.lock().map_err(|e| e.to_string())?;
        store.update(id, name, scopes, confirm).map(|c| c.public())
    }

    /// Datenordner der App (Sicherungen und Aufzeichnungen von „KI-Assistent verbinden“)
    pub fn dir(&self) -> PathBuf {
        self.inner.dir.clone()
    }

    pub fn revoke_client(&self, id: &str) -> Result<(), String> {
        self.inner.clients.lock().map_err(|e| e.to_string())?.revoke(id)
    }

    pub fn log(&self) -> Vec<LogEntry> {
        self.inner.log.lock().map(|l| l.iter().rev().cloned().collect()).unwrap_or_default()
    }

    pub fn clear_log(&self) {
        if let Ok(mut l) = self.inner.log.lock() {
            l.clear();
        }
    }

    /// Antwort des Frontends auf `api-request`
    pub fn respond(&self, id: u64, reply: Reply) -> bool {
        self.inner.respond(id, reply)
    }

    /// Antwort des Nutzers auf `api-pair`
    pub fn answer_pairing(&self, id: u64, answer: PairAnswer) -> bool {
        let sender = self.inner.pairings.lock().ok().and_then(|mut p| p.remove(&id));
        sender.is_some_and(|s| s.send(answer).is_ok())
    }
}

impl Inner {
    fn respond(&self, id: u64, reply: Reply) -> bool {
        let sender = self.pending.lock().ok().and_then(|mut p| p.remove(&id));
        sender.is_some_and(|s| s.send(reply).is_ok())
    }

    fn next_id(&self) -> u64 {
        self.next.fetch_add(1, Ordering::SeqCst)
    }

    pub(crate) fn client_for(&self, token: &str) -> Option<Client> {
        let mut store = self.clients.lock().ok()?;
        let client = store.find_by_token(token)?.clone();
        if store.touch(&client.id, &now_iso()) {
            let _ = store.save();
        }
        Some(client)
    }

    /// Reicht eine Anfrage an das Frontend und wartet auf die Antwort
    pub(crate) fn forward(&self, mut fwd: Forward) -> Reply {
        if !self.attached.load(Ordering::SeqCst) {
            return Reply::error(503, tr("berg:work Projects ist noch nicht bereit (App startet bzw. ist nicht angemeldet).", "berg:work Projects isn't ready yet (the app is starting or not signed in)."));
        }
        let id = self.next_id();
        fwd.id = id;
        let (tx, rx) = mpsc::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(id, tx);
        }
        (self.emit)("api-request", serde_json::to_value(&fwd).unwrap_or(Value::Null));
        let reply = rx.recv_timeout(REQUEST_TIMEOUT);
        if let Ok(mut p) = self.pending.lock() {
            p.remove(&id);
        }
        reply.unwrap_or_else(|_| Reply::error(504, tr("Keine Antwort der App (Zeitüberschreitung).", "No response from the app (timeout).")))
    }

    /// Freigabe beim ersten Verbinden: Dialog in der App, liefert Zugang und Token
    pub(crate) fn pair(&self, name: &str, scopes: Vec<Scope>) -> Result<(Client, String), (u16, String)> {
        if !self.attached.load(Ordering::SeqCst) {
            return Err((503, tr("berg:work Projects ist noch nicht bereit.", "berg:work Projects isn't ready yet.").into()));
        }
        let id = self.next_id();
        let (tx, rx) = mpsc::channel();
        {
            let mut p = self.pairings.lock().map_err(|e| (500, e.to_string()))?;
            if !p.is_empty() {
                return Err((429, tr("Es wartet schon eine Freigabe.", "An approval is already pending.").into()));
            }
            p.insert(id, tx);
        }
        let name = if name.trim().is_empty() { "MCP-Client".to_string() } else { name.trim().chars().take(80).collect() };
        (self.emit)("api-pair", serde_json::to_value(PairRequest { id, name: name.clone(), scopes: scopes.clone() }).unwrap_or(Value::Null));
        let answer = rx.recv_timeout(PAIR_TIMEOUT);
        if let Ok(mut p) = self.pairings.lock() {
            p.remove(&id);
        }
        (self.emit)("api-pair-closed", serde_json::json!({ "id": id }));
        match answer {
            Ok(a) if a.approve => {
                let mut store = self.clients.lock().map_err(|e| (500, e.to_string()))?;
                let (client, token) = store.create(a.name.as_deref().unwrap_or(&name), a.scopes.unwrap_or(scopes), a.confirm.unwrap_or_default(), true, now_iso()).map_err(|e| (500, e))?;
                (self.emit)("api-clients", Value::Null);
                Ok((client.public(), token))
            }
            Ok(_) => Err((403, tr("In der App abgelehnt.", "Declined in the app.").into())),
            Err(_) => Err((408, tr("Keine Freigabe in der App (Zeitüberschreitung).", "Not approved in the app (timeout).").into())),
        }
    }

    pub(crate) fn record(&self, entry: LogEntry) {
        if let Ok(mut l) = self.log.lock() {
            l.push_back(entry.clone());
            while l.len() > LOG_SIZE {
                l.pop_front();
            }
        }
        (self.emit)("api-log", serde_json::to_value(entry).unwrap_or(Value::Null));
    }
}

impl Drop for Api {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_iso_dates() {
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(1_794_398_400), "2026-11-11T12:00:00Z");
        assert_eq!(iso(951_782_400), "2000-02-29T00:00:00Z");
    }
}
