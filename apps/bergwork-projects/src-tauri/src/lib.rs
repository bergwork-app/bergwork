//! berg:work Projects: Tauri-Hülle um die React-App (gleiche Oberfläche wie die Web-Vorschau).
//!
//! Die Seite spricht über `src/platform/tauri.ts` mit diesen Befehlen:
//! - Zustand als Datei im App-Datenordner ([`statefile`]), atomar mit Sicherungen.
//! - Echtes Dateisystem für die Ablage ([`fsops`]): nur innerhalb der angemeldeten Wurzeln, Papierkorb des Systems.
//! - Datei-Überwachung ([`watch`]) → Ereignis `files-changed`.
//! - Datei-Index ([`index`]): Ordnerinhalt seitenweise, Namenssuche über alle Wurzeln → Ereignis `files-index`;
//!   Inhaltssuche lokal vorhandener Dateien ([`fulltext`]: Text, PDF, Office, Mail, DWG, Texterkennung im Leerlauf;
//!   abschaltbar) → Ereignis `files-fulltext` bei neuem Stand.
//! - OneDrive-Sync-Ordner erkennen ([`onedrive`]), Öffnen mit Standardprogramm, im Explorer zeigen, Ordner wählen.
//! - Lokale Schnittstelle für Skripte und KI-Agenten ([`api`]): REST + MCP auf 127.0.0.1, ausgeführt im Frontend.
//! - Updates aus der App ([`update`]): signiert, ohne Adminrechte (NSIS je Benutzer, AppImage).
//! - Handy ([`mobile`]): Token im Android-Keystore, Anmelde-Rückweg per Deep-Link, lokale Erinnerungen.
//! - Vorschau großer bzw. besonderer Dateien ([`preview`]): Ausschnitte, DWG → DXF, Punktwolken, Windows-Vorschaubild.
//!
//! Das Fenster hat keine Systemleiste und wird beim Start an den Bildschirm angepasst ([`window_fit`]); die Titelleiste der App zeichnet die Fensterknöpfe (capabilities/default.json).

#[macro_use]
mod i18n;
mod api;
mod applog;
mod auth;
#[cfg(desktop)]
mod background;
#[cfg(desktop)]
mod toast;
mod diagzip;
#[cfg(desktop)]
mod devices;
#[cfg(desktop)]
mod device_cache;
#[cfg(desktop)]
mod drives;
mod durable;
mod dragout;
mod dropweg;
mod dwg;
mod extract;
#[cfg(desktop)]
mod fenster;
mod fsops;
#[cfg(target_os = "linux")]
#[path = "../../../../packages/host-tauri/src/clipboard_guard.rs"]
mod clipboard_guard;
mod coords;
mod fulltext;
mod index;
mod lauf;
#[cfg(desktop)]
mod links;
mod menumodus;
#[cfg(desktop)]
mod shellopen;
mod shellmenu;
mod shellcall;
#[cfg(desktop)]
mod explorer;
mod load;
mod locks;
mod net;
mod netzpruefung;
mod ocr;
mod pdf;
mod tokenize;
#[cfg(test)]
mod index_bench;
mod mobile;
mod onedrive;
mod places;
mod quickaccess;
mod scope;
mod seite;
mod openwith;
mod preview;
mod transfers;
mod uebergabe;
mod statefile;
mod update;
mod watch;
#[cfg(desktop)]
mod window_fit;
mod worker;
#[cfg(desktop)]
mod window_front;

use crate::i18n::tr;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use fsops::{Roots, Stamp, Trash};
use fulltext::Fulltext;
use index::FileIndex;
use statefile::StateFile;
use watch::Watchers;

// ---------------------------------------------------------------- Gerät

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceInfo {
    device_id: String,
    host_name: String,
    user_name: String,
    platform: &'static str,
    version: String,
    sep: &'static str,
    mobile: bool,
    /// Ende-zu-Ende-Test (`BERGWORK_E2E=1`): die Seite stellt eine kleine Testschnittstelle bereit
    e2e: bool,
    /// Sprachen des Betriebssystems (BCP 47), Grundlage für „Systemsprache“
    locales: Vec<String>,
}

/// Zufällige, dauerhaft gespeicherte Geräte-ID (für die lokalen Sync-Ordner je Gerät im Zustand)
fn device_id(dir: &std::path::Path) -> String {
    let file = dir.join("device-id");
    if let Ok(id) = std::fs::read_to_string(&file) {
        if !id.trim().is_empty() {
            return id.trim().to_string();
        }
    }
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
    hasher.write_u32(std::process::id());
    let id = format!("{:016x}", hasher.finish());
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(&file, &id);
    id
}

fn host_name() -> String {
    #[cfg(target_os = "android")]
    if let Some(name) = mobile::device_name() {
        return name;
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "Computer".into())
}

#[tauri::command]
fn app_info(app: AppHandle) -> Result<DeviceInfo, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(DeviceInfo {
        device_id: device_id(&dir),
        host_name: host_name(),
        user_name: std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default(),
        platform: if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else if cfg!(target_os = "android") { "android" } else if cfg!(target_os = "ios") { "ios" } else { "linux" },
        version: app.package_info().version.to_string(),
        sep: if cfg!(windows) { "\\" } else { "/" },
        mobile: cfg!(mobile),
        e2e: std::env::var_os("BERGWORK_E2E").is_some(),
        locales: i18n::system_locales(),
    })
}

// ---------------------------------------------------------------- Zustand

/// Als Rohdaten (UTF-8-JSON; leer = kein Stand) – große Zustände nicht noch einmal als JSON-Zeichenkette verpacken;
/// mit `gzip` komprimiert (WebKitGTK überträgt große Antworten langsam, das Fenster entpackt selbst)
#[tauri::command(async)]
fn state_load(store: State<'_, StateFile>, gzip: Option<bool>) -> Response {
    let bytes = store.load().map(String::into_bytes).unwrap_or_default();
    Response::new(if gzip == Some(true) { statefile::gzip(&bytes) } else { bytes })
}

/// Rohdaten aus dem Request. Desktop schickt sie als Körper (`Raw`). Android kennt nur den postMessage-Weg (die
/// Webview liest keine Anfragekörper): dort kommt Text als `{ "text": … }` (src/platform/tauri.ts `body`) und Bytes
/// als Zahlenfeld.
pub(crate) fn body_bytes(body: &InvokeBody) -> Option<std::borrow::Cow<'_, [u8]>> {
    use std::borrow::Cow;
    match body {
        InvokeBody::Raw(bytes) => Some(Cow::Borrowed(bytes)),
        InvokeBody::Json(serde_json::Value::Object(m)) => m.get("text")?.as_str().map(|s| Cow::Borrowed(s.as_bytes())),
        InvokeBody::Json(v @ serde_json::Value::Array(_)) => serde_json::from_value::<Vec<u8>>(v.clone()).ok().map(Cow::Owned),
        InvokeBody::Json(_) => None,
    }
}

/// Ist die aufrufende Seite noch die aktuelle ihres Fensters? Antwortet nur, wenn ja – sonst weist `seite::pruefen` den
/// Aufruf vorher ab (src/platform/seite.ts `seiteSichern`, vor schreibenden Graph-Anfragen; #400)
#[tauri::command]
fn seite_pruefen() {}

/// Rohdaten (UTF-8-JSON) im Request-Körper; Header `x-bergwork-seq` = letzter enthaltener Journaleintrag
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn state_save(request: Request<'_>, store: State<'_, StateFile>, absender: seite::Absender) -> Result<(), String> {
    let seq = request.headers().get("x-bergwork-seq").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    let bytes = uebergabe::inhalt(&request, tr("Zustand als Rohdaten erwartet.", "Expected state as raw data."))?.bytes().map_err(|e| e.to_string())?;
    // zweite Prüfung kurz vor dem Schreiben (#400): inzwischen neu geladene Seite → nicht überschreiben
    absender.noch_aktuell()?;
    store.save(&bytes, seq).map_err(|e| e.to_string())
}

/// Journal des inkrementellen Speicherns (Zeilen nach dem Schnappschuss)
#[tauri::command(async)]
fn state_journal(store: State<'_, StateFile>) -> Response {
    Response::new(store.journal().into_bytes())
}

/// Stand vor einem Neubeginn sichern (anderes Microsoft-Konto, aus Demo/lokalem Modus, Abmelden); liefert den Ordner.
/// `account`: Konto, dem der Stand gehört (wird ihm beim nächsten Anmelden wieder angeboten)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn state_keep(store: State<'_, StateFile>, reason: String, account: Option<String>) -> Result<Option<String>, String> {
    let kept = store.keep(&reason, account.as_deref()).map_err(|e| e.to_string())?;
    applog::write("info", &format!("[zustand] gesichert vor Neubeginn ({reason}): {}", kept.as_ref().map_or_else(|| "nichts gespeichert".into(), |p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())));
    Ok(kept.map(|p| p.to_string_lossy().into_owned()))
}

fn owns_session(auth: &auth::Auth, account: &str) -> bool {
    auth.account().is_some_and(|a| account.eq_ignore_ascii_case(&format!("{}:{}", a.tenant_id, a.user_id)))
}

#[tauri::command(async)]
fn state_sessions(store: State<'_, StateFile>, auth: State<'_, Arc<auth::Auth>>, account: String) -> Vec<String> {
    if !owns_session(&auth, &account) {
        return Vec::new();
    }
    store.session_names(&account)
}

#[tauri::command(async)]
fn state_read_session(store: State<'_, StateFile>, auth: State<'_, Arc<auth::Auth>>, account: String, name: String) -> Result<(String, String), String> {
    if !owns_session(&auth, &account) {
        return Err(tr("Anmeldung geändert", "Sign-in changed").into());
    }
    store.read_session(&account, &name).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn state_release_session(store: State<'_, StateFile>, account: String, name: String) -> Result<(), String> {
    store.release_session(&account, &name).map_err(|e| e.to_string())
}

/// Neueste Sicherung dieses Kontos: Sekunden seit 1970, sonst null
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn state_kept(store: State<'_, StateFile>, account: String) -> Option<u64> {
    store.kept_for(&account).map(|(_, secs)| secs)
}

/// Sicherung dieses Kontos beim nächsten Laden zurückholen (Oberfläche lädt danach neu)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn state_restore_kept(store: State<'_, StateFile>, account: String) -> Result<bool, String> {
    let ok = store.restore_on_next_load(&account).map_err(|e| e.to_string())?;
    applog::write("info", &format!("[zustand] Wiederherstellen angefordert: {}", if ok { "ja" } else { "keine Sicherung" }));
    Ok(ok)
}

/// Abmelden mit „Daten löschen“: Sicherungen dieses Kontos entfernen
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn state_forget(store: State<'_, StateFile>, account: String) -> usize {
    let n = store.forget(&account);
    applog::write("info", &format!("[zustand] Daten eines Kontos gelöscht: {n} Sicherungen"));
    n
}

/// Journalzeilen anhängen (Rohdaten, je Zeile ein JSON-Objekt mit `seq`)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn state_append(request: Request<'_>, store: State<'_, StateFile>, absender: seite::Absender) -> Result<(), String> {
    let bytes = uebergabe::inhalt(&request, tr("Zustand als Rohdaten erwartet.", "Expected state as raw data."))?.bytes().map_err(|e| e.to_string())?;
    // zweite Prüfung kurz vor dem Schreiben (#400)
    absender.noch_aktuell()?;
    store.append(&bytes).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- Dateien

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RootArg {
    id: String,
    path: PathBuf,
    /// „In Suche aufnehmen“: ausdrücklich aufgenommene bzw. ausgenommene Ordner (relativ zur Rolle, `crate::scope`)
    #[serde(default)]
    search_include: Vec<String>,
    #[serde(default)]
    search_exclude: Vec<String>,
    /// Laufwerk unter „Dieser PC“: nur beim Öffnen lesen (kein Index, Volltext, Wächter)
    #[serde(default)]
    browse: bool,
}

/// Rollen anmelden (Projektordner, Unternehmensablage …). Orte bestimmt `places`: gleiche und verschachtelte Rollen
/// teilen sich einen Index-Baum und einen Dateiwächter. Asynchron: Pfade auf Netzlaufwerken auflösen blockiert nie
/// das Fenster.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_set_roots(roots: Vec<RootArg>, state_only: Option<Vec<PathBuf>>, store: State<'_, Roots>, watchers: State<'_, Watchers>, index: State<'_, Arc<FileIndex>>) -> Result<Vec<places::RolePlace>, String> {
    let roots: Vec<RootArg> = roots.into_iter().filter(|r| r.path.is_absolute()).collect();
    index.set_overrides(roots.iter().filter(|r| !r.search_include.is_empty() || !r.search_exclude.is_empty()).map(|r| (r.id.clone(), (r.search_include.clone(), r.search_exclude.clone()))).collect());
    let browse = roots.iter().filter(|r| r.browse).map(|r| r.id.clone()).collect();
    let map: HashMap<String, PathBuf> = roots.into_iter().map(|r| (r.id, r.path)).collect();
    store.set_with(map, browse);
    store.set_state_only(state_only.unwrap_or_default().into_iter().filter(|p| p.is_absolute()).collect());
    let layout = store.layout();
    watchers.set(Arc::clone(&layout));
    index.set_layout(Arc::clone(&layout), true);
    // die Seite führt verschachtelte Rollen als einen Knotenbaum (platform/filesync.ts, domain/mounts.ts)
    Ok(layout.role_places())
}

/// Nur Metadaten (nie Inhalte); Platzhalter tragen `cloud`. Aus dem Datei-Index, wo er sicher aktuell ist (Ort
/// eingelesen, Wächter läuft, eigene Operationen sofort nachgeführt), sonst von der Platte.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_scan(root: PathBuf, rel: Option<String>, max_depth: Option<u32>, roots: State<'_, Roots>, index: State<'_, Arc<FileIndex>>, watchers: State<'_, Watchers>) -> Result<Option<Vec<fsops::ScanEntry>>, String> {
    roots.check(&root)?;
    // Laufwerk unter „Dieser PC“: immer frisch von der Platte (kein Index, kein Wächter); geschützte Systemdateien
    // ausgeblendet wie im Explorer (#235)
    if roots.is_browse(&root) {
        return fsops::scan(&root, rel.as_deref(), max_depth).map(|found| found.map(fsops::without_protected)).map_err(|e| e.to_string());
    }
    // gezeigter Ordner ohne Rechte (z. B. `System Volume Information`): wie die Platte melden, nicht leer aus dem Index
    if let Some(rel) = rel.as_deref().filter(|r| !r.is_empty() && !r.split('/').any(|p| p == "..")) {
        if let Err(e) = std::fs::read_dir(root.join(rel)) {
            if fsops::is_denied(&e) {
                return Err(e.to_string());
            }
        }
    }
    // ausgenommener Ordner (Programm, Cache): jetzt eine Ebene einlesen
    if let Some(id) = roots.role_of(&root) {
        index.open_dir(&id, rel.as_deref().unwrap_or(""));
    }
    if let Some(entries) = roots.role_of(&root).and_then(|id| index.scan(&id, rel.as_deref().unwrap_or(""), max_depth, |place| watchers.watching(place))) {
        return Ok(Some(entries));
    }
    fsops::scan(&root, rel.as_deref(), max_depth).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- Dieser PC (src/drives.rs)

#[cfg(desktop)]
#[tauri::command(async)]
fn drives_list() -> Vec<drives::Drive> {
    drives::list()
}

/// Gibt es diese Ordner? Nur für den Bestand nach #406 (angeheftete Ordner, die über ein `subst`-Laufwerk verwechselt
/// wurden, src/domain/drives.ts `substVerdacht`): nur absolute Pfade, nur „Ordner da?“, höchstens 64, liest keinen Inhalt
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn drives_ordner_da(pfade: Vec<String>) -> Vec<bool> {
    pfade.iter().take(64).map(|p| std::path::Path::new(p).is_absolute() && std::path::Path::new(p).is_dir()).collect()
}

/// Netzlaufwerk-Ordner als UNC-Pfad (Ort fürs Team, src/domain/ablagen.ts); lokal bzw. `subst` → None
#[cfg(desktop)]
#[tauri::command(async)]
fn drives_unc_path(path: String) -> Option<String> {
    drives::unc_of(&path)
}

#[cfg(desktop)]
#[tauri::command(async)]
fn drives_eject(path: String) -> Result<(), String> {
    let result = drives::eject(&path);
    applog::write("info", &format!("[laufwerke] auswerfen: {}", if result.is_ok() { "ok" } else { "nicht möglich" }));
    result
}

// ---------------------------------------------------------------- Tragbare Geräte (src/devices.rs)

#[cfg(desktop)]
#[tauri::command(async)]
fn devices_list() -> Vec<devices::Device> {
    devices::list()
}

/// Fehler an die Seite (`device:<schritt>:<ebene>:0x<hresult>`) und ins Protokoll (ohne Namen und Pfade)
#[cfg(desktop)]
fn device_result<T>(what: &str, result: Result<T, devices::Fail>) -> Result<T, String> {
    result.map_err(|f| {
        applog::write("warn", &f.log(what));
        f.wire()
    })
}

/// Eine Ebene auf einem Gerät: Gerät + Pfad aus relativen Namen (leer = Speicher des Geräts)
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn devices_children(device: String, path: Vec<String>) -> Result<Vec<devices::Entry>, String> {
    device_result("lesen", devices::children(&device, &path))
}

/// Vom Gerät in einen Ordner einer Ablage bzw. eines Laufwerks kopieren (nie überschreiben, freie Namen)
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn devices_copy_out(device: String, items: Vec<Vec<String>>, dest: PathBuf, roots: State<'_, Roots>) -> Result<Vec<String>, String> {
    roots.check(&dest)?;
    let n = items.len();
    let result = device_result("herauskopieren", devices::copy_out(device, items, dest));
    if result.is_ok() {
        applog::write("info", &format!("[geraete] herauskopieren: {n} Einträge, ok"));
    }
    result
}

/// Von der Ablage auf das Gerät kopieren (nie überschreiben, freie Namen)
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn devices_copy_in(paths: Vec<PathBuf>, device: String, folder: Vec<String>, roots: State<'_, Roots>) -> Result<Vec<String>, String> {
    for p in &paths {
        roots.check(p)?;
    }
    let n = paths.len();
    let result = device_result("hineinkopieren", devices::copy_in(paths, device, folder));
    if result.is_ok() {
        applog::write("info", &format!("[geraete] hineinkopieren: {n} Einträge, ok"));
    }
    result
}

/// Zwischenkopie einer Gerätedatei (#263): je Gerät, Pfad und Stand einmal kopiert (src/device_cache.rs); liefert den Pfad
#[cfg(desktop)]
fn device_copy(device: &str, path: &[String], modified: Option<u64>, size: Option<u64>, what: &str) -> Result<PathBuf, String> {
    let slot = device_cache::Cache::standard().slot(device, path, modified, size);
    if let Some(hit) = device_cache::Cache::cached(&slot) {
        return Ok(hit);
    }
    let started = std::time::Instant::now();
    let file = device_cache::Cache::store(&slot, |dir| devices::copy_out(device.to_string(), vec![path.to_vec()], dir.to_path_buf())).map_err(|e| match e {
        device_cache::StoreError::Copy(f) => {
            applog::write("warn", &f.log(what));
            f.wire()
        }
        device_cache::StoreError::Io(m) => {
            applog::write("warn", &format!("[geraete] {what}: Zwischenkopie nicht angelegt ({m})"));
            m
        }
    })?;
    let kb = std::fs::metadata(&file).map(|m| m.len() / 1024).unwrap_or(0);
    applog::write("info", &format!("[geraete] {what}: Zwischenkopie in {} ms, {kb} KB", started.elapsed().as_millis()));
    Ok(file)
}

/// Vorschau einer Gerätedatei (#263): Pfad der Zwischenkopie (liegt unter dem Vorschau-Ordner, die Vorschau liest ihn)
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn devices_preview(device: String, path: Vec<String>, modified: Option<u64>, size: Option<u64>) -> Result<String, String> {
    device_copy(&device, &path, modified, size, "vorschau").map(|p| p.to_string_lossy().into_owned())
}

/// Datei vom Gerät öffnen: Zwischenkopie (wie der Explorer, dieselbe wie die Vorschau) im Standardprogramm öffnen
#[cfg(desktop)]
#[tauri::command]
async fn devices_open(app: AppHandle, device: String, path: Vec<String>, modified: Option<u64>, size: Option<u64>) -> Result<(), String> {
    let file = tauri::async_runtime::spawn_blocking(move || device_copy(&device, &path, modified, size, "öffnen")).await.map_err(|e| e.to_string())??;
    shellcall::run("Gerätedatei öffnen", shellcall::SHELL_TIMEOUT, move || app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())).await
}

// ---------------------------------------------------------------- Windows: Standard-App, Explorer (#248)

/// Aufrufe von Windows abholen (mailto/webcal, .ics/.vcf/.eml/.msg, Explorer „In berg:work öffnen“)
#[cfg(desktop)]
#[tauri::command]
fn shell_open_take(state: State<'_, Arc<shellopen::Pending>>) -> Vec<shellopen::ShellOpen> {
    state.take()
}

/// Inhalt einer Datei, die als Aufruf ankam (Termin, Kontaktkarte); andere Pfade nicht
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn shell_open_read(path: String, state: State<'_, Arc<shellopen::Pending>>) -> Result<String, String> {
    state.read(&path)
}

/// Windows-Kontextmenü der Auswahl („Weitere Optionen“) im Hilfsprozess; nur Pfade in den Ablagen bzw. Laufwerken
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn shell_menu(paths: Vec<PathBuf>, roots: State<'_, Roots>) -> Result<(), String> {
    for p in &paths {
        roots.check(p)?;
    }
    shellmenu::show(paths)
}

/// Explorer-Eintrag „Im Projekt öffnen“ für diese Projektordner setzen bzw. (leer) entfernen – nur auf Klick
#[cfg(desktop)]
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn explorer_project_verb(roots: Vec<String>, label: String) -> Result<bool, String> {
    let on = explorer::set_project_verb(&roots, &label)?;
    applog::write("info", &format!("[shell] Explorer-Eintrag „Im Projekt öffnen“: {}", if on { format!("{} Ordner", roots.len()) } else { "entfernt".into() }));
    Ok(on)
}

#[cfg(desktop)]
#[tauri::command(async)]
fn explorer_project_verb_on() -> bool {
    explorer::project_verb_on()
}

/// Windows-Einstellungen „Standard-Apps“ mit dieser App öffnen (die Wahl trifft dort der Nutzer)
#[cfg(desktop)]
#[tauri::command]
async fn default_apps_open(app: AppHandle) -> Result<(), String> {
    applog::write("info", "[shell] Standard-Apps geöffnet");
    shellcall::run("Standard-Apps", shellcall::SHELL_TIMEOUT, move || app.opener().open_url(explorer::default_apps_uri(), None::<&str>).map_err(|e| e.to_string())).await
}

/// Auswahl hinausziehen (Explorer, Desktop, Outlook): Ziehen des Betriebssystems mit den Dateien, nur Kopieren.
/// Erlaubt: Dateien in den Ablagen und Zwischendateien der App (Inhalt ohne Datei auf der Platte). Liefert "copy" bzw.
/// "none" (abgebrochen), Fehler "unsupported" ohne eigenes Ziehen (Linux zieht über die Webview).
#[tauri::command]
async fn files_drag_out(window: tauri::WebviewWindow, paths: Vec<PathBuf>, roots: State<'_, Roots>) -> Result<String, String> {
    let temp = preview::temp_dir();
    for p in &paths {
        if !fsops::inside(p, &temp) {
            roots.check(p)?;
        }
    }
    tauri::async_runtime::spawn_blocking(move || dragout::start(&window, paths)).await.map_err(|e| e.to_string())?
}

/// Strg C im Dateien-Reiter: Dateien in die Zwischenablage des Betriebssystems (Strg V im Explorer fügt sie ein).
/// Erlaubt wie beim Hinausziehen: Dateien in den Ablagen und Zwischendateien der App. Fehler "unsupported" außer Windows.
#[tauri::command]
async fn files_copy_to_clipboard(window: tauri::WebviewWindow, paths: Vec<PathBuf>, roots: State<'_, Roots>) -> Result<(), String> {
    let temp = preview::temp_dir();
    for p in &paths {
        if !fsops::inside(p, &temp) {
            roots.check(p)?;
        }
    }
    tauri::async_runtime::spawn_blocking(move || dragout::copy(&window, paths)).await.map_err(|e| e.to_string())?
}

/// Änderungsnummer der Zwischenablage des Betriebssystems (Windows; sonst 0): hat seit dem eigenen Kopieren jemand
/// anderes kopiert (Explorer), gilt der Inhalt der App nicht mehr für Strg V
#[tauri::command]
fn clipboard_sequence() -> u32 {
    #[cfg(windows)]
    {
        // SAFETY: liest nur einen Zähler
        unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() }
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// „Abbrechen“ in der Übertragungsliste: laufende Kopien beenden (Zwischendateien und halbe Kopien werden entfernt)
/// Pfade eines Ablegens aus dem Explorer (#305): der WebView2-Handler trägt sie kurz nach dem `drop` ein
#[tauri::command(async)]
fn files_drop_paths(id: String) -> Option<Vec<Option<PathBuf>>> {
    let start = std::time::Instant::now();
    let paths = dropweg::wait(&id, dropweg::WAIT);
    match &paths {
        Some(p) => applog::write("info", &format!("[drop] rust: Pfade zu {id} da nach {} ms ({} Einträge)", start.elapsed().as_millis(), p.len())),
        None => applog::write("warn", &format!("[drop] rust: zu {id} kamen in {} s keine Pfade (Zeitablauf), die Seite liest selbst", dropweg::WAIT.as_secs())),
    }
    paths
}

/// Inhalt abgelegter Einträge (nur, was der Nutzer selbst hineingezogen hat)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_drop_list(sources: Vec<PathBuf>) -> Result<Vec<dropweg::DropEntry>, String> {
    if !sources.iter().all(|s| dropweg::granted(s)) {
        return Err(tr("Nur hineingezogene Dateien.", "Dropped files only.").into());
    }
    Ok(dropweg::list(&sources))
}

/// Abgelegtes in einen Ordner der Ablage kopieren (Bytes in `files_copy_progress`, Abbrechen über `files_copy_cancel`)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_import(sources: Vec<PathBuf>, dest: PathBuf, resolution: String, roots: State<'_, Roots>, index: State<'_, Arc<FileIndex>>) -> Result<dropweg::ImportResult, String> {
    roots.check(&dest)?;
    roots.check_present(&dest)?;
    if !sources.iter().all(|s| dropweg::granted(s)) {
        return Err(tr("Nur hineingezogene Dateien.", "Dropped files only.").into());
    }
    let res = fsops::with_cancel(|| dropweg::import(&sources, &dest, dropweg::Resolution::parse(&resolution)));
    index.touch_paths(&res.tops.iter().map(|t| dest.join(t)).collect::<Vec<_>>());
    applog::write("info", &format!("[ziehen] kopiert: {} Dateien, {} ausgelassen, {} nicht lesbar{}", res.files, res.skipped, res.failed.len(), if res.canceled { ", abgebrochen" } else { "" }));
    Ok(res)
}

#[tauri::command]
fn files_copy_cancel() {
    fsops::cancel_all();
}

/// Bisher kopierte Bytes (Kopieren/Verschieben über Laufwerke, Fortschritt in der Übertragungsliste)
#[tauri::command]
fn files_copy_progress() -> u64 {
    fsops::COPIED.load(std::sync::atomic::Ordering::Relaxed)
}

// ---------------------------------------------------------------- Datei-Index

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value, clippy::too_many_arguments)]
fn files_index_list(root_id: String, rel: Option<String>, sort: Option<index::SortKey>, desc: Option<bool>, mixed: Option<bool>, groups: Option<Vec<u64>>, offset: Option<usize>, limit: Option<usize>, index: State<'_, Arc<FileIndex>>) -> Option<index::Page> {
    index.open_dir(&root_id, rel.as_deref().unwrap_or(""));
    let order = index::ListOrder { sort: sort.unwrap_or_default(), desc: desc.unwrap_or(false), mixed: mixed.unwrap_or(false), groups: groups.unwrap_or_default() };
    index.list_ordered(&root_id, rel.as_deref().unwrap_or(""), &order, offset.unwrap_or(0), limit.unwrap_or(200).min(5000))
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_index_search(query: String, scope: Option<index::SearchScope>, limit: Option<usize>, index: State<'_, Arc<FileIndex>>) -> index::Hits {
    index.search(&query, &scope.unwrap_or_default(), limit.unwrap_or(100).min(2000))
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_index_stat(root_id: String, rel: String, index: State<'_, Arc<FileIndex>>) -> Option<index::Item> {
    index.stat(&root_id, &rel)
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_index_stats(root_id: String, rels: Vec<String>, index: State<'_, Arc<FileIndex>>) -> Vec<Option<index::Item>> {
    index.stats(&root_id, &rels)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn files_index_status(index: State<'_, Arc<FileIndex>>) -> Vec<index::RootStatus> {
    index.status()
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_fulltext_search(query: String, roots: Option<Vec<String>>, limit: Option<usize>, fulltext: State<'_, Arc<Fulltext>>, index: State<'_, Arc<FileIndex>>) -> Result<fulltext::Found, String> {
    fulltext.search(&query, &roots.unwrap_or_default(), limit.unwrap_or(50).min(500), &index)
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_coord_search(query: String, system: Option<String>, roots: Option<Vec<String>>, limit: Option<usize>, fulltext: State<'_, Arc<Fulltext>>, index: State<'_, Arc<FileIndex>>) -> Result<fulltext::CoordFound, String> {
    fulltext.coord_search(&query, system.as_deref(), &roots.unwrap_or_default(), limit.unwrap_or(50).min(500), &index)
}

/// Gelesener Text einer Datei (Vorschau an der Fundstelle)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_fulltext_text(root_id: String, rel: String, fulltext: State<'_, Arc<Fulltext>>, index: State<'_, Arc<FileIndex>>) -> Result<Vec<fulltext::PageText>, String> {
    fulltext.file_text(&index, &root_id, &rel)
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_fulltext_set(enabled: bool, fulltext: State<'_, Arc<Fulltext>>) -> Result<fulltext::Status, String> {
    fulltext.set_enabled(enabled)?;
    Ok(fulltext.status())
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn files_fulltext_status(fulltext: State<'_, Arc<Fulltext>>) -> fulltext::Status {
    fulltext.status()
}

/// Offene Projekte im Explorer-Schnellzugriff (#192, src/quickaccess.rs): `enabled` setzt die Einstellung dieses
/// Geräts (ohne: wie gemerkt), `paths` = lokale Ordner der offenen Projekte
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn quick_access_sync(enabled: Option<bool>, paths: Vec<PathBuf>, quick: State<'_, quickaccess::QuickAccess>) -> Result<quickaccess::Status, String> {
    quick.sync(enabled, paths)
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_apply(ops: Vec<fsops::Op>, roots: State<'_, Roots>, trash: State<'_, Trash>, watchers: State<'_, Watchers>, index: State<'_, Arc<FileIndex>>) -> Vec<fsops::OpResult> {
    let touched: Vec<PathBuf> = ops.iter().flat_map(fsops::Op::touched).collect();
    // #381: Ordner umbenennen bzw. verschieben – eigene Wächter darin vorher beenden (Windows verweigert sonst das
    // Umbenennen), danach unten wieder aufsetzen
    let mut released = 0usize;
    let mut root_moves = 0usize;
    for op in &ops {
        if let fsops::Op::Move { from, .. } = op {
            if from.is_dir() {
                released += watchers.release_under(from);
                root_moves += usize::from(roots.holds_root(from));
            }
        }
    }
    // #383: Windows schließt den Griff eines eben beendeten Wächters verzögert – das Umbenennen wiederholt bei Code
    // 5/32/33 (`Patience`, bis 4 s); gezählt fürs Protokoll
    let patience = locks::Patience::new(locks::PATIENCE);
    let results = fsops::apply_counted(ops, &roots, &trash, &patience);
    index.touch_paths(&touched);
    // neu angelegte Wurzelordner ab jetzt überwachen
    watchers.set(roots.layout());
    if released > 0 || root_moves > 0 {
        // ohne Pfade und Namen: freigegeben ja/nein, Wiederholungen, Ergebnis
        let ok = results.iter().filter(|r| r.ok).count();
        crate::applog::write(
            "info",
            &format!(
                "[ablage] Ordner umbenennen: {released} eigene Wächter darin freigegeben{}; {} Wiederholungen wegen Sperre, {ok} von {} Vorgängen gelungen",
                if released > 0 { ", danach neu aufgesetzt" } else { " (keiner darin, der Wächter der Hauptablage blockiert nicht)" },
                patience.retried(),
                results.len()
            ),
        );
    }
    results
}

/// „Projekt löschen…“ (#135): Projektordner in den Papierkorb (ohne Papierkorb nur mit `permanent` endgültig). Nur der
/// Dialog ruft das auf; Abgleich, Automationen und Schnittstelle gehen über `files_apply`, das Wurzeln nie löscht.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_trash_project(path: PathBuf, permanent: Option<bool>, roots: State<'_, Roots>, index: State<'_, Arc<FileIndex>>) -> Result<fsops::ProjectTrashed, String> {
    let result = fsops::trash_project_folder(&path, permanent.unwrap_or(false), &roots);
    index.touch_paths(std::slice::from_ref(&path));
    result
}

/// Dateien, Größe und Papierkorb eines Projektordners (Dialog „Projekt löschen…“)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_folder_stats(path: PathBuf, roots: State<'_, Roots>) -> Result<fsops::FolderStats, String> {
    fsops::folder_stats(&path, &roots)
}

/// Schreibt den Request-Körper in die Datei aus dem Header `x-bergwork-path` (URI-kodiert), atomar. Mit
/// `x-bergwork-new`: nur neu anlegen – gibt es die Datei schon (Kollege hat sie im Sync-Ordner abgelegt), Fehler
/// `exists` statt still zu überschreiben; die Oberfläche wählt dann „Name (2)“.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_write(request: Request<'_>, roots: State<'_, Roots>, index: State<'_, Arc<FileIndex>>) -> Result<Stamp, String> {
    let encoded = request.headers().get("x-bergwork-path").and_then(|v| v.to_str().ok()).ok_or(tr("Zielpfad fehlt.", "Target path missing."))?;
    let path = PathBuf::from(percent_decode(encoded)?);
    roots.check(&path)?;
    // Ordner der Ablage fehlt: nicht samt Elternordnern neu anlegen (#334)
    roots.check_present(&path)?;
    if request.headers().get("x-bergwork-new").is_some() && std::fs::symlink_metadata(&path).is_ok() {
        return Err("exists".into());
    }
    let inhalt = uebergabe::inhalt(&request, tr("Inhalt als Rohdaten erwartet.", "Expected content as raw data."))?;
    // Änderungszeit der Quelle (Hineingezogenes, #296); unlesbar = Zeit des Schreibens wie bisher
    let modified = request.headers().get("x-bergwork-mtime").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).map(|ms| std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms));
    fsops::replace_file_with(&path, modified, |file| inhalt.schreiben(file)).map_err(|e| e.to_string())?;
    index.touch_paths(std::slice::from_ref(&path));
    fsops::stamp_of(&path).map_err(|e| e.to_string())
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_read(path: PathBuf, download: Option<bool>, max: Option<u64>, roots: State<'_, Roots>) -> Result<Response, String> {
    lesbar(&path, download, &roots)?;
    uebergabe::lesen(&path, max).map_err(|e| e.to_string())
}

/// Stück einer Datei, für die `files_read` nur Größe und Änderungszeit geliefert hat (#444)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_read_part(path: PathBuf, download: Option<bool>, offset: u64, length: u64, stamp: Stamp, roots: State<'_, Roots>) -> Result<Response, String> {
    lesbar(&path, download, &roots)?;
    uebergabe::teil(&path, offset, length, stamp).map(Response::new).map_err(|e| e.to_string())
}

/// Platzhalter (nur online) nur auf ausdrücklichen Wunsch lesen – Lesen lädt die Datei herunter
fn lesbar(path: &std::path::Path, download: Option<bool>, roots: &Roots) -> Result<(), String> {
    roots.check(path)?;
    if download != Some(true) && fsops::is_remote(path) {
        return Err(tr("online: Datei liegt nur in der Cloud.", "online: The file is only in the cloud.").into());
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn files_trash_index(trash: State<'_, Trash>) -> HashMap<String, Vec<String>> {
    trash.members()
}

#[tauri::command(async)]
fn files_sync_roots() -> Vec<onedrive::SyncRoot> {
    onedrive::sync_roots()
}

/// Gibt es diese Ordner, mit Inhalt (nur innerhalb von OneDrive-Sync-Ordnern)? Für die Zuordnung Sync-Eintrag → Ordner
/// der Bibliothek (src/domain/sync-scope.ts)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_sync_dir_states(paths: Vec<String>) -> Vec<u8> {
    onedrive::dir_states(&paths, &onedrive::sync_roots())
}

/// Stand eingetragener Ordner (#398): da, gelöscht, Laufwerk nicht da, kein Zugriff. Nur Ablagen und der angemeldete Ordner
/// der Hauptablage (`files_set_roots`), alles andere `unbekannt`
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_folder_states(paths: Vec<PathBuf>, roots: State<'_, Roots>) -> Vec<fsops::FolderState> {
    paths.iter().map(|p| if roots.is_entered(p) { fsops::folder_state(p) } else { fsops::FolderState::Unbekannt }).collect()
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_mkdirp(path: PathBuf, base: Option<PathBuf>, roots: State<'_, Roots>, watchers: State<'_, Watchers>, index: State<'_, Arc<FileIndex>>) -> Result<(), String> {
    roots.check(&path)?;
    // Projektordner unter der Hauptablage: nur anlegen, wenn die Hauptablage (Sync-Ordner der Bibliothek) da ist – sonst
    // entstünde die alte Ordnerstruktur neu, außerhalb der Synchronisierung (Ordner verschoben, Sync beendet)
    if let Some(base) = base {
        if path.starts_with(&base) && !base.is_dir() {
            return Err("base-missing".into());
        }
    }
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    index.touch_paths(std::slice::from_ref(&path));
    watchers.set(roots.layout());
    Ok(())
}

// Shell-Aufrufe nie auf dem IPC-Thread, mit Zeitgrenze (src/shellcall.rs, #310)
#[tauri::command]
async fn open_path(app: AppHandle, path: PathBuf, roots: State<'_, Roots>) -> Result<(), String> {
    roots.check(&path)?;
    shellcall::run("Öffnen", shellcall::SHELL_TIMEOUT, move || app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn reveal_path(app: AppHandle, path: PathBuf, roots: State<'_, Roots>) -> Result<(), String> {
    roots.check(&path)?;
    shellcall::run("Im Ordner zeigen", shellcall::SHELL_TIMEOUT, move || app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())).await
}

// ---------------------------------------------------------------- Öffnen mit (src/openwith.rs)

/// Fenstergriff des aufrufenden Fensters (Haupt- oder Projektfenster) für Windows-Dialoge (modal zu diesem Fenster)
fn window_hwnd(window: &tauri::WebviewWindow) -> Option<isize> {
    #[cfg(windows)]
    {
        window.hwnd().ok().map(|h| h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        None
    }
}

/// Je Endung: Symbol wie im Explorer, Standardprogramm (Name, Symbol), Typname, Drucken möglich
#[tauri::command]
async fn files_type_info(exts: Vec<String>) -> Vec<openwith::TypeInfo> {
    tauri::async_runtime::spawn_blocking(move || openwith::file_types(&exts)).await.unwrap_or_default()
}

/// Hat die Endung ein Standardprogramm (#314)? `None`: unbekannt – außerhalb von Windows oder keine Antwort in 2 s
#[tauri::command]
async fn files_has_app(name: String) -> Option<bool> {
    shellcall::run("Zuordnung prüfen", ASSOC_TIMEOUT, move || Ok(openwith::has_app(&name))).await.ok().flatten()
}
const ASSOC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// Für die Endung empfohlene Programme (Standard zuerst); leer außerhalb von Windows
#[tauri::command]
async fn files_open_with_list(path: PathBuf, roots: State<'_, Roots>) -> Result<Vec<openwith::Handler>, String> {
    roots.check(&path)?;
    tauri::async_runtime::spawn_blocking(move || openwith::handlers(&path)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_open_with(path: PathBuf, id: String, roots: State<'_, Roots>) -> Result<(), String> {
    roots.check(&path)?;
    tauri::async_runtime::spawn_blocking(move || openwith::open_with(&path, &id)).await.map_err(|e| e.to_string())?
}

/// Windows-Dialog „Öffnen mit“ samt „Immer diese App verwenden“; false = abgebrochen
#[tauri::command]
async fn files_open_with_dialog(window: tauri::WebviewWindow, path: PathBuf, roots: State<'_, Roots>) -> Result<bool, String> {
    roots.check(&path)?;
    let parent = window_hwnd(&window);
    tauri::async_runtime::spawn_blocking(move || openwith::choose(&path, parent)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn files_print(path: PathBuf, roots: State<'_, Roots>) -> Result<(), String> {
    roots.check(&path)?;
    tauri::async_runtime::spawn_blocking(move || openwith::print(&path)).await.map_err(|e| e.to_string())?
}

/// OneDrive: „Immer auf diesem Gerät behalten“ bzw. „Speicherplatz freigeben“ (Ordner samt Inhalt)
#[tauri::command]
async fn files_set_offline(path: PathBuf, keep: bool, roots: State<'_, Roots>) -> Result<usize, String> {
    roots.check(&path)?;
    tauri::async_runtime::spawn_blocking(move || openwith::set_offline(&path, keep)).await.map_err(|e| e.to_string())?
}

/// Eigenschaften-Fenster von Windows (Sicherheit, Details, Vorgängerversionen)
#[tauri::command]
async fn files_system_properties(window: tauri::WebviewWindow, path: PathBuf, roots: State<'_, Roots>) -> Result<(), String> {
    roots.check(&path)?;
    let parent = window_hwnd(&window);
    tauri::async_runtime::spawn_blocking(move || openwith::properties(&path, parent)).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- Übertragungen (src/transfers.rs)

/// Wie viel der Datei schon auf diesem Gerät liegt (OneDrive-Platzhalter: Fortschritt beim Herunterladen)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn files_presence(path: PathBuf, roots: State<'_, Roots>) -> Result<transfers::Presence, String> {
    roots.check(&path)?;
    transfers::presence(&path).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn downloads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().download_dir().map_err(|e| e.to_string())
}

/// Heruntergeladene Datei in den Download-Ordner (Rohdaten im Körper, Name im Header `x-bergwork-name`); liefert den Pfad
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn downloads_save(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let encoded = request.headers().get("x-bergwork-name").and_then(|v| v.to_str().ok()).ok_or(tr("Dateiname fehlt.", "File name missing."))?;
    let name = percent_decode(encoded)?;
    let inhalt = uebergabe::inhalt(&request, tr("Inhalt als Rohdaten erwartet.", "Expected content as raw data."))?;
    #[cfg(target_os = "android")]
    return mobile::save_download(&app, &name, inhalt);
    #[cfg(not(target_os = "android"))]
    {
        let path = transfers::save_download(&downloads_dir(&app)?, &name, |file| inhalt.schreiben(file)).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    }
}

/// Datei aus dem Download-Ordner öffnen bzw. im Explorer zeigen (nur dort)
#[tauri::command]
async fn downloads_open(app: AppHandle, path: PathBuf, reveal: Option<bool>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return mobile::open_download(app, path, reveal == Some(true)).await;
    #[cfg(not(target_os = "android"))]
    return desktop_download_open(app, path, reveal).await;
}

#[cfg(not(target_os = "android"))]
async fn desktop_download_open(app: AppHandle, path: PathBuf, reveal: Option<bool>) -> Result<(), String> {
    if !transfers::in_downloads(&downloads_dir(&app)?, &path) {
        return Err(tr("Nur Dateien im Download-Ordner.", "Only files in the downloads folder.").into());
    }
    if !path.exists() {
        return Err(tr("Die Datei ist nicht mehr da (verschoben oder gelöscht).", "The file is gone (moved or deleted).").into());
    }
    let what = if reveal == Some(true) { "Download im Ordner zeigen" } else { "Download öffnen" };
    shellcall::run(what, shellcall::SHELL_TIMEOUT, move || {
        if reveal == Some(true) {
            app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())
        } else {
            app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
        }
    })
    .await
}

/// Web-Adressen und Microsoft-Protokolle (Office, Teams, OneNote, OneDrive-Sync) im Systemprogramm öffnen
const SCHEMES: &[&str] = &["https:", "http:", "mailto:", "tel:", "ms-word:", "ms-excel:", "ms-powerpoint:", "onenote:", "ms-onenote:", "msteams:", "odopen:"];

#[tauri::command]
async fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let lower = url.to_lowercase();
    if !SCHEMES.iter().any(|s| lower.starts_with(s)) {
        return Err(tr("Adresse nicht erlaubt.", "Address not allowed.").into());
    }
    shellcall::run("Adresse öffnen", shellcall::SHELL_TIMEOUT, move || app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())).await
}

/// Handy: keine lokalen Ordner (Ablage direkt über Graph, `caps.localFiles` aus) – kein Ordnerdialog
#[cfg(mobile)]
#[tauri::command]
async fn pick_folder(_app: AppHandle, _title: Option<String>, _default_path: Option<PathBuf>) -> Option<String> {
    None
}

#[cfg(desktop)]
#[tauri::command]
async fn pick_folder(app: AppHandle, window: tauri::WebviewWindow, title: Option<String>, default_path: Option<PathBuf>) -> Option<String> {
    // modal zum aufrufenden Fenster (Haupt- oder Projektfenster)
    let mut dialog = app.dialog().file().set_parent(&window);
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    if let Some(dir) = default_path.filter(|p| p.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let path = dialog.blocking_pick_folder()?.into_path().ok()?;
    Some(path.to_string_lossy().into_owned())
}

/// Unterordner eines lokal gewählten Hauptablage-Ordners (Netzlaufwerk/lokal, nicht in einem OneDrive-Sync-Ordner):
/// nur Namen und Änderungszeit der direkten Unterordner, nur lesen – daraus werden „Ordner ohne Projekt“.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalDir {
    name: String,
    mtime_ms: u64,
    /// Feste Kennung (übersteht Umbenennen/Verschieben im Explorer, `fsops::dir_id`): das Projekt bleibt dasselbe
    #[serde(skip_serializing_if = "Option::is_none")]
    file_id: Option<String>,
}

#[tauri::command(async)]
fn list_local_dirs(path: PathBuf) -> Result<Vec<LocalDir>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&path).map_err(|e| format!("{}: {e}", path.display()))?.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if !meta.is_dir() || name.starts_with('.') || name.starts_with('~') {
            continue;
        }
        let mtime_ms = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0));
        let file_id = fsops::dir_id(&entry.path(), &meta);
        out.push(LocalDir { name, mtime_ms, file_id });
    }
    Ok(out)
}

/// Dekodiert `encodeURIComponent`.
pub(crate) fn percent_decode(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = value.get(index + 1..index + 3).ok_or(tr("Ungültiger Pfad.", "Invalid path."))?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| tr("Ungültiger Pfad.", "Invalid path."))?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| tr("Pfad ist kein gültiges UTF-8.", "Path isn't valid UTF-8.").into())
}

/// Seit dem gespeicherten Index-Stand hinzugekommene Dateien einer Rolle
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AddedBatch {
    root_id: String,
    rels: Vec<String>,
}

#[derive(Default)]
struct AddedFiles(std::sync::Mutex<Vec<AddedBatch>>);

/// Gemerkte `files-added` abholen (einmal; die Seite hört danach auf das Ereignis)
#[tauri::command]
fn files_added_take(state: State<'_, Arc<AddedFiles>>) -> Vec<AddedBatch> {
    std::mem::take(&mut *state.0.lock().expect("added poisoned"))
}

/// `bergwork-projects --mcp-stdio`: MCP über stdin/stdout an die laufende App (ohne Fenster)
/// Hilfsprozess für Windows-Vorschaubilder (src/main.rs `--vorschaubild`)
/// Hilfsprozess fürs Windows-Kontextmenü (src/shellmenu.rs), main.rs startet ihn mit diesem Argument
pub const SHELL_MENU_ARG: &str = shellmenu::ARG;
pub const SHELL_MENU_LIST_ARG: &str = shellmenu::LIST_ARG;

pub fn shell_menu_helper(args: &[String], list: bool) -> i32 {
    shellmenu::helper(args, list)
}

pub fn preview_helper(args: &[String]) -> i32 {
    preview::shell::helper(args)
}

pub fn mcp_stdio() -> i32 {
    api::bridge::run_stdio()
}

/// `--mcp-install/--mcp-uninstall/--mcp-status` (api/requests.rs); `None`: normal starten
pub fn agent_cli() -> Option<i32> {
    api::requests::cli_main()
}

/// Leseprozess der Inhaltssuche (PDF über pdfium in eigenem Prozess, `worker.rs`); main.rs startet ihn mit
/// `--bergwork-reader`
pub fn reader_main() -> i32 {
    worker::serve()
}

/// Startargument des Leseprozesses
pub const READER_ARG: &str = worker::ARG;

/// Start der App; am Handy der Einstieg aus der Android-Aktivität (Attribut muss direkt hier stehen, #380)
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    clipboard_guard::install();
    // Handy: Lebenszeichen in logcat vor dem App-Protokoll (das entsteht erst im Setup; #380 blieb ohne jede Zeile)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    #[cfg(mobile)]
    eprintln!("[start] berg:work Projects {}: Rust-Einstieg", env!("CARGO_PKG_VERSION"));
    let builder = tauri::Builder::default();

    // Direkt nach einem Update (#404): vor dem Einzelinstanz-Plugin auf das Ende der vorigen App warten, sonst übergäbe der
    // neue Prozess an sie und beendete sich (src/update.rs `auf_vorige_warten`)
    #[cfg(desktop)]
    update::auf_vorige_warten();
    // Start über den Knopf der Anmelde-Endseite: das Vordergrundrecht an die laufende App weitergeben
    #[cfg(windows)]
    window_front::lend_foreground(&std::env::args().collect::<Vec<_>>());
    // Muss das erste Plugin sein: ein zweiter Start holt das laufende Fenster nach vorn und beendet sich.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        // zweiter Start an die laufende App (Q 27.11.2026: Klick auf eine Meldung war im Protokoll nicht zu sehen) – ohne Pfade
        applog::write("info", &format!("{} – an die laufende App weitergereicht", background::start_line(&argv)));
        // Autostart, während die App schon läuft: versteckt lassen
        if !background::hidden_start(&argv) {
            window_front::bring_to_front(app);
        }
        // `--mcp-install/--mcp-uninstall` eines Agenten (api/requests.rs): Anfragen abholen und bestätigen lassen
        if argv.iter().any(|a| a == api::requests::REQUEST_ARG) {
            let _ = app.emit_to("main", "agent-requests", ());
        }
        // Standard-App bzw. Explorer-Rechtsklick, während die App läuft (src/shellopen.rs)
        if let Some(p) = app.try_state::<Arc<shellopen::Pending>>() {
            if shellopen::accept(&p, &argv) {
                let _ = app.emit_to("main", "shell-open", ());
            }
        }
    }));
    // Links auf berg:work-Objekte (bergwork://o/…, src/links.rs): direkt nach dem Einzelstart, damit ein zweiter Start
    // mit Link ihn an diese App weiterreicht
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_deep_link::init());
    // Hintergrundbetrieb für Automationen (src/background.rs)
    #[cfg(desktop)]
    let builder = builder.manage(background::Background::default());

    let builder = builder
        .manage(Roots::default())
        .manage(Watchers::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    // Updates aus der App (src/update.rs)
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    // Handy: Anmelde-Rückweg, Benachrichtigungen, Android-Keystore (src/mobile.rs)
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_deep_link::init()).plugin(tauri_plugin_notification::init()).plugin(mobile::init());

    builder
        .setup(|app| {
            // Android: Hauptfenster aus der Konfiguration (tauri.android.conf.json: `create: false`), mit Seitennummer – nur
            // die zuletzt ausgelieferte Seite führt Befehle aus (#400, src/seite.rs). Gleiche Stelle wie bei Tauri (Fenster
            // der Konfiguration entstehen unmittelbar vor `setup`). Am Desktop legt Tauri es wie bisher selbst an.
            #[cfg(target_os = "android")]
            if let Some(conf) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() {
                seite::mit_seitennummer(tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?, &conf.label).build()?;
            }
            // Tests und tragbarer Betrieb: eigener Datenordner
            let dir = std::env::var_os("BERGWORK_DATA_DIR").map(PathBuf::from).map_or_else(|| app.path().app_data_dir(), Ok)?;
            applog::init(&dir);
            #[cfg(desktop)]
            update::vorige_protokollieren();
            applog::write("info", &format!("[start] berg:work Projects {} ({}), Datenordner bereit", app.package_info().version, std::env::consts::OS));
            lauf::start(&dir, &app.package_info().version.to_string());
            app.manage(StateFile::new(dir.clone()));
            app.manage(durable::Durable(dir.join("webstorage")));
            app.manage(update::Updates::new(dir.clone()));
            app.manage(Trash::load(dir.join("trash-index.json")));
            app.manage(quickaccess::QuickAccess::new(dir.join("quick-access.json")));
            // Index und Volltext im Cache (jederzeit neu aufbaubar, kein Sicherungsgegenstand)
            let cache = if std::env::var_os("BERGWORK_DATA_DIR").is_some() { dir.join("cache") } else { app.path().app_cache_dir().unwrap_or_else(|_| dir.join("cache")) };
            let _ = std::fs::create_dir_all(&cache);
            // Punktwolken nur online, für die Draufsicht geladen (#366): eigener Ordner im Cache, begrenzt
            preview::fetch::set_dir(cache.join("punktwolken"));
            uebergabe::set_dir(cache.join("uebergabe"));
            let index = Arc::new(FileIndex::new(Some(cache.join("file-index.bin"))));
            let fulltext = Arc::new(Fulltext::new(cache.join("fulltext")));
            // pdfium liegt bei den Ressourcen der App (Installer) bzw. neben dem Programm (Entwicklung)
            if let Ok(res) = app.path().resource_dir() {
                pdf::set_dir(res);
            }
            {
                let handle = app.handle().clone();
                fulltext.on_commit(move || {
                    let _ = handle.emit("files-fulltext", ());
                });
            }
            {
                let (handle, fulltext) = (app.handle().clone(), Arc::clone(&fulltext));
                index.on_change(move |root_id| {
                    let _ = handle.emit("files-index", root_id);
                    fulltext.kick();
                });
            }
            {
                // „Datei dazu“ nach Neustart bzw. „alles neu“: was seit dem gespeicherten Stand dazukam
                // (features/automations/explorer.ts). Auch gemerkt: der Start-Neuaufbau kann vor der Seite fertig sein.
                let handle = app.handle().clone();
                let pending = Arc::new(AddedFiles::default());
                app.manage(Arc::clone(&pending));
                index.on_added(move |root_id, rels| {
                    pending.0.lock().expect("added poisoned").push(AddedBatch { root_id: root_id.to_string(), rels: rels.clone() });
                    let _ = handle.emit("files-added", AddedBatch { root_id: root_id.to_string(), rels });
                });
            }
            fulltext.start(Arc::clone(&index));
            index::start_saver(Arc::clone(&index));
            app.manage(index);
            app.manage(fulltext);
            app.state::<Watchers>().start(app.handle().clone());
            // Laufwerke einstecken/abziehen (src/drives.rs)
            #[cfg(desktop)]
            {
                let handle = app.handle().clone();
                // Zwischenkopien von Gerätedateien (#263) leben nur eine Sitzung
                device_cache::Cache::standard().clear();
                drives::start(move |list| {
                    let _ = handle.emit("drives-changed", list);
                    // tragbare Geräte (src/devices.rs) hängen am selben Fingerabdruck; Abziehen räumt ihre Zwischenkopien
                    let devices = devices::list();
                    device_cache::Cache::standard().keep_only(&devices.iter().map(|d| d.id.clone()).collect::<Vec<_>>());
                    let _ = handle.emit("devices-changed", devices);
                });
            }
            auth::setup(app)?;
            #[cfg(mobile)]
            mobile::setup(app);
            #[cfg(desktop)]
            links::setup(app.handle());
            // Start als Standard-App bzw. aus dem Explorer-Rechtsklick (src/shellopen.rs)
            #[cfg(desktop)]
            {
                let pending = Arc::new(shellopen::Pending::default());
                shellopen::accept(&pending, &std::env::args().collect::<Vec<_>>());
                app.manage(pending);
            }
            // REST + MCP: Anfragen gehen als Ereignis an die Seite (dort laufen die Domänenfunktionen)
            let emitter = app.handle().clone();
            let api = api::Api::new(dir, app.package_info().version.to_string(), Box::new(move |event, payload| {
                let _ = emitter.emit_to("main", event, payload);
            }));
            api.start_if_enabled();
            app.manage(api);
            #[cfg(desktop)]
            if let (Some(window), Some(conf)) = (app.get_webview_window("main"), app.config().app.windows.first()) {
                window_fit::apply(&window, (conf.min_width.unwrap_or(0.0), conf.min_height.unwrap_or(0.0)));
            }
            // Fenster zurückgeholt: Ablage nachprüfen (verpasste Änderungen, ausgefallene Wächter; watch.rs)
            #[cfg(desktop)]
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |e| {
                    if matches!(e, tauri::WindowEvent::Focused(true)) {
                        handle.state::<Watchers>().focus();
                    }
                });
            }
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                applog::watch_webview(&window);
                // Hineinziehen aus dem Explorer über echte Pfade (#305)
                dropweg::install(&window);
                // Alt allein: kein Menümodus (WebView stand still, Abgelegtes ging verloren; #303)
                menumodus::install(&window);
            }
            #[cfg(target_os = "macos")]
            {
                bergwork_mac::set_menu(app.handle(), "berg:work Projects")?;
                if let Some(window) = app.get_webview_window("main") {
                    bergwork_mac::place_buttons(&window)?;
                }
                // Cmd+Q beendet den Prozess sonst sofort, ohne das Speichern beim Schließen (src/platform/session.ts)
                let handle = app.handle().clone();
                if !bergwork_mac::on_quit(move || background::quit_app(&handle)) {
                    // i18n-ignore (Protokoll, nicht für Nutzer)
                    applog::write("error", "[start] Cmd+Q lässt sich nicht abfangen, Beenden sichert dann nicht");
                }
            }
            // Fenster zeigen (außer beim Autostart mit --background)
            #[cfg(desktop)]
            background::setup(app);
            Ok(())
        })
        // Nur die aktuelle Seite eines Fensters führt Befehle aus (#400, src/seite.rs)
        .invoke_handler(seite::mit_pruefung(tauri::generate_handler![
            app_info,
            seite_pruefen,
            i18n::set_locale,
            state_load,
            state_save,
            state_journal,
            state_append,
            state_keep,
            state_kept,
            state_sessions,
            state_read_session,
            state_release_session,
            state_restore_kept,
            state_forget,
            applog::app_log,
            applog::app_log_open_dir,
            diagzip::app_log_bundle,
            diagzip::app_report_parts,
            applog::app_crash_take,
            applog::app_test_fault,
            applog::app_open_devtools,
            lauf::app_lauf_puls,
            netzpruefung::netz_pruefen,
            files_set_roots,
            files_scan,
            files_index_list,
            files_index_search,
            files_index_stat,
            files_index_stats,
            files_index_status,
            files_added_take,
            #[cfg(desktop)]
            links::links_take,
            #[cfg(desktop)]
            links::toast_take,
            #[cfg(desktop)]
            shell_open_take,
            #[cfg(desktop)]
            shell_open_read,
            #[cfg(desktop)]
            shell_menu,
            #[cfg(desktop)]
            explorer_project_verb,
            #[cfg(desktop)]
            explorer_project_verb_on,
            #[cfg(desktop)]
            default_apps_open,
            files_fulltext_search,
            files_fulltext_text,
            files_coord_search,
            files_fulltext_set,
            files_fulltext_status,
            files_apply,
            files_write,
            files_read,
            files_read_part,
            uebergabe::transfer_part,
            uebergabe::transfer_read_part,
            uebergabe::transfer_drop,
            files_trash_index,
            files_sync_roots,
            files_sync_dir_states,
            files_folder_states,
            files_mkdirp,
            open_path,
            reveal_path,
            files_type_info,
            files_has_app,
            files_open_with_list,
            files_open_with,
            files_open_with_dialog,
            files_print,
            files_system_properties,
            files_set_offline,
            files_presence,
            files_copy_progress,
            files_drop_paths,
            files_drop_list,
            files_import,
            files_copy_cancel,
            files_drag_out,
            files_copy_to_clipboard,
            clipboard_sequence,
            #[cfg(desktop)]
            drives_list,
            #[cfg(desktop)]
            drives_ordner_da,
            #[cfg(desktop)]
            drives_eject,
            #[cfg(desktop)]
            devices_list,
            #[cfg(desktop)]
            devices_children,
            #[cfg(desktop)]
            devices_copy_out,
            #[cfg(desktop)]
            devices_copy_in,
            #[cfg(desktop)]
            devices_open,
            #[cfg(desktop)]
            devices_preview,
            #[cfg(desktop)]
            drives_unc_path,
            preview::files_read_range,
            preview::preview_dwg,
            preview::preview_points,
            preview::preview_shell_image,
            preview::preview_temp_file,
            preview::preview_hydrate,
            preview::preview_cache_status,
            preview::preview_cache_fetch,
            preview::preview_cache_cancel,
            preview::preview_cache_discard,
            downloads_save,
            downloads_open,
            open_url,
            pick_folder,
            list_local_dirs,
            files_trash_project,
            files_folder_stats,
            quick_access_sync,
            auth::commands::graph_auth_get_config,
            auth::commands::graph_auth_set_config,
            auth::commands::graph_auth_login,
            auth::commands::graph_auth_logout,
            auth::commands::graph_auth_account,
            auth::commands::graph_auth_token,
            auth::commands::graph_auth_admin_consent_url,
            auth::commands::graph_auth_admin_consent,
            auth::commands::graph_auth_pending,
            auth::commands::graph_auth_check_consent,
            auth::commands::graph_auth_refresh_scopes,
            auth::commands::graph_auth_consent_self,
            auth::commands::graph_auth_tenant_of,
            auth::commands::graph_auth_account_hint,
            auth::commands::graph_auth_cancel,
            auth::commands::graph_auth_decide_switch,
            api::commands::api_status,
            api::commands::api_configure,
            api::commands::api_attach,
            api::commands::api_client_create,
            api::commands::api_client_update,
            api::commands::api_client_revoke,
            api::commands::api_log,
            api::commands::api_log_clear,
            api::commands::api_respond,
            api::commands::api_pair_answer,
            api::connect::agent_targets,
            api::connect::agent_connect,
            api::connect::agent_disconnect,
            api::requests::agent_requests_take,
            api::requests::agent_request_done,
            update::update_status,
            update::update_check,
            update::update_abort,
            update::update_install,
            mobile::notify_permission,
            mobile::notify_show,
            mobile::reminders_schedule,
            mobile::notify_take,
            mobile::system_bars,
            durable::durable_all,
            durable::durable_put,
            update::update_set_channel,
            update::update_previous,
            update::update_rollback,
            net::net_fetch,
            #[cfg(desktop)]
            background::app_background_keep,
            #[cfg(desktop)]
            background::app_background_set,
            #[cfg(desktop)]
            toast::toast_show,
            #[cfg(desktop)]
            toast::toast_permission,
            #[cfg(desktop)]
            fenster::fenster_oeffnen,
            #[cfg(desktop)]
            fenster::fenster_haupt_zeigen,
            #[cfg(desktop)]
            fenster::fenster_zeigen,
            #[cfg(desktop)]
            fenster::fenster_liste,
            #[cfg(desktop)]
            fenster::fenster_unter,
            #[cfg(desktop)]
            fenster::fenster_andock_lage,
        ]))
        .build(tauri::generate_context!())
        .expect("berg:work Projects konnte nicht starten")
        .run(|_app, event| {
            // Klick auf das Symbol im Dock: das beim Schließen nur versteckte Fenster zurückholen
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = event {
                window_front::bring_to_front(_app);
            }
            if let tauri::RunEvent::Exit = event {
                // Neustart nach Update/Rückweg (#404): Ende protokollieren; die Lauf-Marke trägt schon „update“
                // (`lauf::ende` setzt nur einmal), der neue Prozess startet nach diesem Rückruf (tauri `request_restart`)
                if update::neustart_laeuft() {
                    // i18n-ignore (Protokoll, nicht für Nutzer)
                    applog::write("info", "[update] App beendet, Neustart folgt");
                }
                // Lauf-Marke: sauber beendet (#330)
                lauf::ende("sauber");
                // Ende der App: Zwischenkopien von Gerätedateien weg (#263)
                #[cfg(desktop)]
                device_cache::Cache::standard().clear();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_bytes_desktop_and_android() {
        assert_eq!(body_bytes(&InvokeBody::Raw(b"abc".to_vec())).as_deref(), Some(&b"abc"[..]));
        assert_eq!(body_bytes(&InvokeBody::Json(serde_json::json!({ "text": "{\"a\":1}" }))).as_deref(), Some(&b"{\"a\":1}"[..]));
        assert_eq!(body_bytes(&InvokeBody::Json(serde_json::json!([104, 105]))).as_deref(), Some(&b"hi"[..]));
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!({ "other": 1 }))).is_none());
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!([300]))).is_none());
    }

    #[test]
    fn decodes_uri_components() {
        assert_eq!(percent_decode("%2Fhome%2Fa%20b%C3%A4.pdf").unwrap(), "/home/a bä.pdf");
        assert!(percent_decode("%2").is_err());
    }

    #[test]
    fn keeps_the_device_id() {
        let dir = std::env::temp_dir().join(format!("bergwork-projects-device-{}", std::process::id()));
        let first = device_id(&dir);
        assert_eq!(first.len(), 16);
        assert_eq!(device_id(&dir), first);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
