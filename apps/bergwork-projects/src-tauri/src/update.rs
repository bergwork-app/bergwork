//! Updates aus der App (docs/RELEASE.md): `tauri-plugin-updater` mit signierten Paketen (minisign, öffentlicher
//! Schlüssel in tauri.conf.json), Kanäle „stable“ und „test“. Windows: NSIS-Installer je Benutzer (ohne Admin, ohne
//! UAC), Linux: das AppImage ersetzt sich selbst. Ein .deb (Paketverwaltung, root) und Entwicklungsbuilds prüfen nicht.
//!
//! Ablauf: `update_check` fragt das Manifest (`latest.json`) ab und lädt ein neueres Paket gleich im Hintergrund
//! (Ereignis `update-progress`); die Seite zeigt dann „Update bereit – neu starten“. `update_install` sichert vorher
//! die Daten (`update-backups/`), merkt sich die Versionshinweise für den nächsten Start (`update-notice.json`),
//! installiert und startet neu.
//!
//! Adresse: `plugins.updater.endpoints` aus tauri.conf.json (`{{channel}}` wird durch den Kanal ersetzt),
//! überschreibbar mit `BERGWORK_UPDATE_URL` (ganzes Manifest, Tests/eigener Server). Kanal: `BERGWORK_UPDATE_CHANNEL`,
//! sonst `update.json` im Datenordner (`{"channel": "stable"}`, in der App umstellbar). Fehlt die Datei, gilt für neue
//! Installationen „stable“; eine schon benutzte Installation (Zustand im Datenordner, also vor 0.1.18) bleibt auf
//! „test“. Die Wahl wird gleich in `update.json` festgehalten.
//!
//! Rückweg: Neben `latest.json` liegt je Kanal `previous.json` (die vorher ausgelieferte Version, scripts/release-publish.mjs).
//! `update_rollback` installiert sie auf Wunsch – wie ein Update mit Sicherung – und merkt sich die verlassene Version
//! als `skip`, damit die automatische Prüfung sie nicht gleich wieder einspielt. Erst eine neuere Version (oder
//! „Nach Updates suchen“ von Hand) hebt das auf.
//!
//! Hängen (#268, Rückmeldung 27.11.2026): nach dem Aufwachen aus dem Standby scheiterte eine Prüfung von vor dem Schlaf erst
//! nach 2 Stunden, das Laden hatte gar keine Grenze (das Plugin gibt dem geladenen `Update` kein Zeitlimit mit). Jetzt
//! läuft Prüfen und Laden unter einem Wächter ([`guarded`]): Sprung der Wanduhr oder der monotonen Uhr zwischen zwei
//! Takten → „woke“, ohne neues Stück über [`STALL`] → abgebrochen; die Seite (platform/update.ts) prüft dann gleich neu.
//! `update_abort` bricht von der Seite aus ab (sie hat das Aufwachen zuerst bemerkt).

use crate::i18n::tr;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::sync::Mutex;
use std::task::Poll;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State, Url};
// nur für `app.env()` (AppImage-Erkennung unter Linux); unter Windows sonst unbenutzt (clippy -D warnings)
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri_plugin_updater::{Update, UpdaterExt};

/// Kanäle, zwischen denen man in der App wählen kann
pub const CHANNELS: [&str; 2] = ["stable", "test"];
/// Kanal einer neuen Installation
const NEW_INSTALL_CHANNEL: &str = "stable";
/// Kanal einer Installation von vor den Kanälen (alle bis 0.1.17 hingen am Testkanal)
const EXISTING_INSTALL_CHANNEL: &str = "test";
const CHANNEL_FILE: &str = "update.json";
const NOTICE_FILE: &str = "update-notice.json";

/// Neustart nach Update oder Rückweg angefordert (#404): weitere Aufrufe (zweiter Klick, Fehlerseite) tun nichts mehr
static NEUSTART: AtomicBool = AtomicBool::new(false);
/// Erbt der neue Prozess: Nummer des vorigen, auf dessen Ende er wartet, bevor er sich als einzige Instanz anmeldet
const NACH_UPDATE_ENV: &str = "BERGWORK_NACH_UPDATE";
/// So lange wartet der neue Prozess höchstens auf das Ende des vorigen
#[cfg(target_os = "linux")]
const VORIGE_WARTEN_MAX: Duration = Duration::from_secs(15);
/// Ergebnis des Wartens (Nummer, Dauer in ms, beendet?) – fürs Protokoll, sobald es läuft
static VORIGE: OnceLock<(u32, u128, bool)> = OnceLock::new();

/// Läuft schon ein Neustart nach Update/Rückweg? (Ende der App: Protokollzeile in lib.rs)
pub fn neustart_laeuft() -> bool {
    NEUSTART.load(Ordering::SeqCst)
}

/// Neu starten nach Update oder Rückweg (#404). Nicht `restart()`: auf dem Hauptfaden (synchroner Befehl) startete Tauri
/// 2.11 den neuen Prozess sofort, ohne `RunEvent::Exit` – das Einzelinstanz-Plugin hielt seinen D-Bus-Namen noch, die neue
/// App übergab an die alte und beendete sich, danach lief keine (Linux/AppImage, 1 von 8 Updates bei belastetem PC).
/// `request_restart()` beendet regulär (`ExitRequested` lässt sich bei `RESTART_EXIT_CODE` nicht abfangen, `Exit` räumt die
/// Plugins ab) und startet erst danach neu. Windows erreicht das nie: dort beendet der Installer die App (`install`).
fn neu_starten<R: Runtime>(app: &AppHandle<R>, was: &str) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    crate::applog::write("info", &format!("[update] Neustart nach {was} angefordert"));
    // Der neue Prozess erbt die Umgebung (tauri `process::restart`): er wartet auf das Ende dieses Prozesses
    std::env::set_var(NACH_UPDATE_ENV, std::process::id().to_string());
    app.request_restart();
}

/// Lebt der Prozess noch? Zombie (beendet, noch nicht abgeholt) zählt als beendet.
#[cfg(target_os = "linux")]
fn lebt(pid: u32) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        // Feld 3 nach dem Programmnamen in Klammern: Zustand
        Ok(stat) => !stat.rsplit_once(')').is_some_and(|(_, rest)| rest.trim_start().starts_with('Z')),
        Err(_) => false,
    }
}

/// Auf das Ende des Prozesses `pid` warten, höchstens `max`: (Dauer in ms, beendet?)
#[cfg(target_os = "linux")]
fn warte_auf_ende(pid: u32, max: Duration) -> (u128, bool) {
    let start = Instant::now();
    while lebt(pid) {
        if start.elapsed() >= max {
            return (start.elapsed().as_millis(), false);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    (start.elapsed().as_millis(), true)
}

/// Neuer Prozess direkt nach einem Update (#404): vor dem Einzelinstanz-Plugin auf das Ende des vorigen warten. Sonst fände
/// das Plugin dessen D-Bus-Namen noch, übergäbe an die gerade endende App und beendete sich – es liefe keine. Hilft auch,
/// wenn das Beenden einmal länger dauert. Linux; Windows beendet der Installer vorher.
#[cfg_attr(mobile, allow(dead_code))]
pub fn auf_vorige_warten() {
    let Some(pid) = std::env::var(NACH_UPDATE_ENV).ok().and_then(|v| v.parse::<u32>().ok()) else { return };
    // nicht an einen späteren Neustart weitervererben
    std::env::remove_var(NACH_UPDATE_ENV);
    #[cfg(target_os = "linux")]
    {
        let (ms, beendet) = warte_auf_ende(pid, VORIGE_WARTEN_MAX);
        let _ = VORIGE.set((pid, ms, beendet));
    }
    #[cfg(not(target_os = "linux"))]
    let _ = pid;
}

/// Protokollzeile zum Neustart nach dem Update (nach `applog::init`)
#[cfg_attr(mobile, allow(dead_code))]
pub fn vorige_protokollieren() {
    if let Some((_, ms, beendet)) = VORIGE.get() {
        let wie = if *beendet { format!("die vorige App war nach {ms} ms beendet") } else { format!("die vorige App lief nach {ms} ms noch") };
        // i18n-ignore (Protokoll, nicht für Nutzer)
        crate::applog::write(if *beendet { "info" } else { "warn" }, &format!("[update] neu gestartet nach dem Update, {wie}"));
    }
}
const BACKUP_DIR: &str = "update-backups";
/// So viele Sicherungen vor Updates bleiben liegen
const KEEP_BACKUPS: usize = 3;
/// Takt des Wächters beim Prüfen und Laden
const WATCH_TICK: Duration = Duration::from_secs(1);
/// So lange zwischen zwei Takten (Wanduhr oder monotone Uhr): der Rechner hat geschlafen, die Verbindung ist tot
const WAKE_GAP: Duration = Duration::from_secs(30);
/// So lange ohne neues Stück (bzw. ohne Antwort beim Prüfen): hängt – Fortschritts- statt Gesamtgrenze, ein großes
/// Paket über eine langsame Leitung darf dauern, solange etwas kommt
const STALL: Duration = Duration::from_secs(60);
/// Gesamtgrenze für die kleine `latest.json` (bis 0.1.52: 900 s)
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// Fehlertext beim Abbruch über `update_abort`; die Seite prüft dann neu (platform/update.ts `ABORTED`)
const ABORTED: &str = "aborted";

pub struct Updates {
    dir: PathBuf,
    channel: Mutex<String>,
    /// Kanal per Umgebungsvariable fest vorgegeben (in der App nicht umstellbar)
    fixed: bool,
    /// Nach einem Rückweg verlassene Version: die automatische Prüfung bietet sie nicht wieder an
    skip: Mutex<Option<String>>,
    /// Geladenes, geprüftes Paket (wartet auf „Neu starten“)
    ready: Mutex<Option<Ready>>,
    busy: Mutex<bool>,
    /// `update_abort`: Zähler (ein Lauf vergleicht ihn je Takt) und Wecker für den laufenden Wächter
    abort_gen: AtomicU64,
    abort: tokio::sync::Notify,
}

struct Ready {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Notes {
    pub de: String,
    pub en: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    pub notes: Notes,
    /// Datenstände, die diese Version liest (Manifest `stateVersions`, ab 0.1.18; fehlt bei älteren)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state_versions: Option<Vec<u32>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub from: String,
    pub to: String,
    pub notes: Notes,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// Diese Installation kann sich selbst aktualisieren
    supported: bool,
    /// Warum nicht (`dev`, `package`, `platform`, `config`)
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    channel: String,
    /// Kanal per Umgebungsvariable vorgegeben
    channel_fixed: bool,
    current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    skip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ready: Option<UpdateInfo>,
    /// Gerade aktualisiert (einmalig nach dem Neustart)
    #[serde(skip_serializing_if = "Option::is_none")]
    just_updated: Option<Notice>,
}

#[derive(Clone, Serialize)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// `update.json` im Datenordner
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct ChannelFile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    channel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    skip: Option<String>,
}

fn valid_channel(c: &str) -> Option<String> {
    let c = c.trim();
    (!c.is_empty() && c.len() <= 32 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')).then(|| c.to_string())
}

fn read_channel_file(dir: &Path) -> Option<ChannelFile> {
    serde_json::from_str(&std::fs::read_to_string(dir.join(CHANNEL_FILE)).ok()?).ok()
}

fn write_channel_file(dir: &Path, file: &ChannelFile) -> std::io::Result<()> {
    crate::fsops::replace_file(&dir.join(CHANNEL_FILE), &serde_json::to_vec_pretty(file).unwrap_or_default())
}

/// Wurde dieser Datenordner schon von einer älteren Version benutzt? (Zustand oder Sicherungen vorhanden)
fn used_before(dir: &Path) -> bool {
    dir.join("state.json").is_file() || dir.join("state.journal").is_file() || dir.join("backups").is_dir() || dir.join(BACKUP_DIR).is_dir()
}

/// Kanal beim Start: Umgebung, sonst `update.json`, sonst neu festlegen (neu = stable, schon benutzt = test).
/// Liefert den Kanal, ob er fest vorgegeben ist, die übersprungene Version und ob `update.json` neu zu schreiben ist.
fn resolve_channel(dir: &Path, env: Option<String>) -> (String, bool, Option<String>, Option<ChannelFile>) {
    let file = read_channel_file(dir).unwrap_or_default();
    let skip = file.skip.clone();
    if let Some(c) = env.as_deref().and_then(valid_channel) {
        return (c, true, skip, None);
    }
    if let Some(c) = file.channel.as_deref().and_then(valid_channel) {
        return (c, false, skip, None);
    }
    let channel = if used_before(dir) { EXISTING_INSTALL_CHANNEL } else { NEW_INSTALL_CHANNEL }.to_string();
    let write = ChannelFile { channel: Some(channel.clone()), skip: skip.clone() };
    (channel, false, skip, Some(write))
}

impl Updates {
    pub fn new(dir: PathBuf) -> Self {
        let (channel, fixed, skip, write) = resolve_channel(&dir, std::env::var("BERGWORK_UPDATE_CHANNEL").ok());
        if let Some(file) = write {
            if let Err(e) = write_channel_file(&dir, &file) {
                crate::applog::write("warn", &format!("[update] Kanal nicht gespeichert: {e}"));
            }
        }
        Self { dir, channel: Mutex::new(channel), fixed, skip: Mutex::new(skip), ready: Mutex::new(None), busy: Mutex::new(false), abort_gen: AtomicU64::new(0), abort: tokio::sync::Notify::new() }
    }

    fn channel(&self) -> String {
        lock(&self.channel).clone()
    }

    /// `update.json` mit dem aktuellen Kanal und `skip` schreiben (bei festem Kanal nur `skip` ändern)
    fn persist(&self) -> std::io::Result<()> {
        let mut file = read_channel_file(&self.dir).unwrap_or_default();
        if !self.fixed {
            file.channel = Some(self.channel());
        }
        file.skip = lock(&self.skip).clone();
        write_channel_file(&self.dir, &file)
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Kann sich diese Installation selbst aktualisieren? (`None` = ja, sonst der Grund)
fn unsupported<R: Runtime>(app: &AppHandle<R>) -> Option<&'static str> {
    let own_url = std::env::var_os("BERGWORK_UPDATE_URL").is_some();
    if cfg!(debug_assertions) && !own_url {
        return Some("dev");
    }
    if cfg!(mobile) || cfg!(target_os = "macos") {
        return Some("platform");
    }
    // Linux: nur das AppImage ersetzt sich selbst; .deb/rpm/Entwicklungsbuild aktualisiert die Paketverwaltung
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_none() {
        return Some("package");
    }
    if endpoint(app, NEW_INSTALL_CHANNEL).is_none() {
        return Some("config");
    }
    None
}

/// Manifest-Adresse für den Kanal
fn endpoint<R: Runtime>(app: &AppHandle<R>, channel: &str) -> Option<Url> {
    if let Ok(url) = std::env::var("BERGWORK_UPDATE_URL") {
        return Url::parse(&url).ok();
    }
    let plugins = &app.config().plugins.0;
    let first = plugins.get("updater")?.get("endpoints")?.as_array()?.first()?.as_str()?;
    Url::parse(&channel_url(first, channel)).ok()
}

fn channel_url(template: &str, channel: &str) -> String {
    template.replace("{{channel}}", channel).replace("%7B%7Bchannel%7D%7D", channel)
}

/// Manifest der vorigen Version: `…/latest.json` → `…/previous.json`
fn previous_url(latest: &Url) -> Option<Url> {
    let text = latest.as_str();
    let (base, query) = text.split_once('?').map_or((text, None), |(b, q)| (b, Some(q)));
    let base = base.strip_suffix("latest.json")?;
    Url::parse(&match query {
        Some(q) => format!("{base}previous.json?{q}"),
        None => format!("{base}previous.json"),
    })
    .ok()
}

/// Ist `remote` echt älter als `current`? (Rückweg: nur auf eine ältere Version)
fn is_older(current: &str, remote: &str) -> bool {
    match (semver::Version::parse(current), semver::Version::parse(remote)) {
        (Ok(c), Ok(r)) => r < c,
        _ => false,
    }
}

/// Datenstände der Versionen bis 0.1.17 (Manifest ohne `stateVersions`; wie platform/update-state.ts)
const LEGACY_STATE_VERSIONS: [u32; 2] = [2, 3];

/// Liest `info` den Datenstand `current`? (wie `readsState` in platform/update-state.ts; unbekannt = nein)
fn reads_state(info: &UpdateInfo, current: Option<u32>) -> bool {
    current.is_some_and(|c| info.state_versions.as_deref().unwrap_or(&LEGACY_STATE_VERSIONS).contains(&c))
}

/// Versionshinweise: `notes` (deutsch) und `notesI18n` `{de, en}` aus dem Manifest
fn notes_of(update: &Update) -> Notes {
    let i18n = update.raw_json.get("notesI18n");
    let pick = |lang: &str| i18n.and_then(|n| n.get(lang)).and_then(|v| v.as_str()).map(str::to_string);
    let body = update.body.clone().unwrap_or_default();
    let de = pick("de").unwrap_or_else(|| body.clone());
    let en = pick("en").unwrap_or_else(|| de.clone());
    Notes { de, en }
}

fn info_of(update: &Update) -> UpdateInfo {
    UpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        date: update.date.map(|d| d.date().to_string()),
        notes: notes_of(update),
        state_versions: update.raw_json.get("stateVersions").and_then(|v| serde_json::from_value(v.clone()).ok()),
    }
}

/// Einmal nach dem Neustart: Hinweis lesen und löschen, wenn er zur laufenden Version passt
pub fn take_notice(dir: &Path, current: &str) -> Option<Notice> {
    let file = dir.join(NOTICE_FILE);
    let notice: Notice = serde_json::from_str(&std::fs::read_to_string(&file).ok()?).ok()?;
    let _ = std::fs::remove_file(&file);
    (notice.to == current).then_some(notice)
}

/// Alle Dateien der obersten Ebene des Datenordners (Zustand, Journal, Einstellungen) nach
/// `update-backups/<von>-<nach>-<zeit>/`; ältere Sicherungen über [`KEEP_BACKUPS`] hinaus entfernen
pub fn backup(dir: &Path, from: &str, to: &str) -> std::io::Result<PathBuf> {
    let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_secs();
    let root = dir.join(BACKUP_DIR);
    let target = root.join(format!("{from}-{to}-{stamp}"));
    std::fs::create_dir_all(&target)?;
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            std::fs::copy(entry.path(), target.join(entry.file_name()))?;
        }
    }
    let mut all: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(&root)?
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH), e.path()))
        .collect();
    all.sort();
    let excess = all.len().saturating_sub(KEEP_BACKUPS);
    for (_, path) in all.into_iter().take(excess) {
        let _ = std::fs::remove_dir_all(path);
    }
    Ok(target)
}

// ---------------------------------------------------------------- Befehle

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_status(app: AppHandle, updates: State<'_, Updates>) -> UpdateStatus {
    let current_version = app.package_info().version.to_string();
    UpdateStatus {
        supported: unsupported(&app).is_none(),
        reason: unsupported(&app),
        channel: updates.channel(),
        channel_fixed: updates.fixed,
        skip: lock(&updates.skip).clone(),
        just_updated: take_notice(&updates.dir, &current_version),
        current_version,
        ready: lock(&updates.ready).as_ref().map(|r| info_of(&r.update)),
    }
}

fn not_possible(reason: &str) -> String {
    format!("{}: {reason}", tr("Updates sind hier nicht möglich", "Updates aren't possible here"))
}

/// Nur eine Suche/ein Laden zugleich
fn begin(updates: &Updates) -> Result<(), String> {
    let mut busy = lock(&updates.busy);
    if *busy {
        return Err(tr("Die Suche nach Updates läuft schon.", "Already checking for updates.").into());
    }
    *busy = true;
    Ok(())
}

/// Warum der Wächter abbricht
#[derive(Debug, PartialEq, Eq)]
enum Abort {
    /// geschlafen (Sekunden zwischen zwei Takten)
    Woke(u64),
    /// so viele Sekunden kein neues Stück
    Stalled(u64),
}

impl Abort {
    fn message(&self) -> String {
        match self {
            // Anfang „woke“: die Seite prüft gleich neu, ohne Fehler zu zeigen (platform/update.ts `ABORTED`)
            Abort::Woke(s) => format!("woke after {s} s"),
            Abort::Stalled(s) => format!("{} ({s} s)", tr("Update lädt nicht weiter", "Update download stalled")),
        }
    }
}

/// Wächter ohne eigene Uhr (Zeiten in ms, testbar): Wanduhr und monotone Uhr, weil unter Windows nicht jede monotone
/// Uhr im Standby weiterläuft und die Wanduhr sich verstellen lässt – gezählt wird der größere Sprung
struct Watch {
    last_wall: u64,
    last_mono: u64,
    progress_wall: u64,
    progress_mono: u64,
    seen: u64,
}

impl Watch {
    fn new(wall: u64, mono: u64) -> Self {
        Self { last_wall: wall, last_mono: mono, progress_wall: wall, progress_mono: mono, seen: 0 }
    }

    /// Ein Takt; `loaded` = bisher geladene Bytes
    fn tick(&mut self, wall: u64, mono: u64, loaded: u64) -> Option<Abort> {
        let gap = wall.saturating_sub(self.last_wall).max(mono.saturating_sub(self.last_mono));
        self.last_wall = wall;
        self.last_mono = mono;
        if gap > WAKE_GAP.as_millis() as u64 {
            return Some(Abort::Woke(gap / 1000));
        }
        if loaded != self.seen {
            self.seen = loaded;
            self.progress_wall = wall;
            self.progress_mono = mono;
            return None;
        }
        let quiet = wall.saturating_sub(self.progress_wall).max(mono.saturating_sub(self.progress_mono));
        (quiet > STALL.as_millis() as u64).then_some(Abort::Stalled(quiet / 1000))
    }
}

fn wall_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// `work` unter dem Wächter: endet mit seinem Ergebnis, mit `update_abort` (`ABORTED`), nach dem Aufwachen („woke …“)
/// oder ohne Fortschritt von `loaded` über [`STALL`]. Abbrechen = die Anfrage fallen lassen (reqwest bricht ab).
async fn guarded<T>(updates: &Updates, loaded: &AtomicU64, work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    let gen = updates.abort_gen.load(Ordering::SeqCst);
    let start = Instant::now();
    let mono = || start.elapsed().as_millis() as u64;
    let mut watch = Watch::new(wall_ms(), mono());
    let mut work = std::pin::pin!(work);
    loop {
        // je Takt: Ergebnis, Abbruch von der Seite oder nächster Takt (von Hand statt `tokio::select!`: kein Makro-Crate)
        let mut notified = std::pin::pin!(updates.abort.notified());
        let mut sleep = std::pin::pin!(tokio::time::sleep(WATCH_TICK));
        let step = std::future::poll_fn(|cx| {
            if let Poll::Ready(out) = work.as_mut().poll(cx) {
                return Poll::Ready(Some(out));
            }
            if notified.as_mut().poll(cx).is_ready() {
                return Poll::Ready(Some(Err(ABORTED.into())));
            }
            sleep.as_mut().poll(cx).map(|()| None)
        })
        .await;
        if let Some(out) = step {
            return out;
        }
        if updates.abort_gen.load(Ordering::SeqCst) != gen {
            return Err(ABORTED.into());
        }
        if let Some(why) = watch.tick(wall_ms(), mono(), loaded.load(Ordering::Relaxed)) {
            crate::applog::write("info", &format!("[update] abgebrochen: {why:?}"));
            return Err(why.message());
        }
    }
}

/// Laufendes Prüfen/Laden abbrechen (die Seite hat das Aufwachen bemerkt und prüft gleich neu); ohne Lauf nichts
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_abort(updates: State<'_, Updates>) {
    updates.abort_gen.fetch_add(1, Ordering::SeqCst);
    updates.abort.notify_waiters();
}

/// Nach einer neueren Version suchen und sie gleich laden. `None` = aktuell. `manual`: von Hand gesucht – dann wird
/// auch eine nach dem Rückweg übersprungene Version angeboten.
#[tauri::command]
pub async fn update_check(app: AppHandle, updates: State<'_, Updates>, manual: Option<bool>) -> Result<Option<UpdateInfo>, String> {
    if let Some(reason) = unsupported(&app) {
        return Err(not_possible(reason));
    }
    begin(&updates)?;
    let result = check_and_download(&app, &updates, manual.unwrap_or(false)).await;
    *lock(&updates.busy) = false;
    result
}

fn updater_for(app: &AppHandle, url: Url, older: bool) -> Result<tauri_plugin_updater::Updater, String> {
    // gilt nur fürs Prüfen: das Plugin gibt dem geladenen `Update` kein Zeitlimit mit (Laden: Wächter, `guarded`)
    let mut builder = app.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?.timeout(CHECK_TIMEOUT);
    if older {
        builder = builder.version_comparator(|current, remote| remote.version < current);
    }
    builder.build().map_err(|e| e.to_string())
}

/// Nur prüfen (Manifest), unter dem Wächter
async fn check_guarded(updates: &Updates, updater: tauri_plugin_updater::Updater) -> Result<Option<Update>, String> {
    let nothing = AtomicU64::new(0);
    guarded(updates, &nothing, async { updater.check().await.map_err(|e| e.to_string()) }).await
}

async fn download(app: &AppHandle, updates: &Updates, update: &Update) -> Result<Vec<u8>, String> {
    let (emitter, mut downloaded, mut last) = (app.clone(), 0u64, Instant::now());
    let loaded = AtomicU64::new(0);
    let work = async {
        update
            .download(
                |chunk, total| {
                    downloaded += chunk as u64;
                    loaded.store(downloaded, Ordering::Relaxed);
                    if last.elapsed() > Duration::from_millis(150) || total == Some(downloaded) {
                        last = Instant::now();
                        let _ = emitter.emit("update-progress", Progress { downloaded, total });
                    }
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())
    };
    guarded(updates, &loaded, work).await
}

/// Was eine Prüfung mit dem Ergebnis des Feeds tut (#405)
#[derive(Debug, PartialEq, Eq)]
enum Pruefung {
    /// nichts anbieten
    Nichts,
    /// das schon geladene Paket weiter anbieten
    Angebot,
    /// die Version des Feeds laden (ersetzt ein Angebot)
    Laden,
}

/// Entscheidung einer Prüfung als reine Funktion (#405). `feed`: neuere Version im Kanal (oder keine), `geladen`: Version
/// des bereitliegenden Pakets, `skip`: nach einem Rückweg verlassene Version. Zweiter Wert: das geladene Paket verwerfen.
/// - Was geladen bereitliegt und der Feed noch anbietet, bleibt angeboten – auch wenn es übersprungen ist: es wurde von
///   Hand geholt. Vorher kam die Prüfung auf `skip` zuerst, die nächste stille Prüfung löschte das Angebot.
/// - Ohne Suche von Hand bleibt eine übersprungene Version still ausgelassen.
/// - Bietet der Feed das Geladene nicht mehr an (zurückgezogen, ersetzt), wird es verworfen: nie eine zurückgezogene
///   Version installieren (vorher blieb sie in `ready` und war über `update_install` weiter installierbar).
fn entscheide(feed: Option<&str>, geladen: Option<&str>, skip: Option<&str>, manual: bool) -> (Pruefung, bool) {
    match feed {
        None => (Pruefung::Nichts, geladen.is_some()),
        Some(v) if geladen == Some(v) => (Pruefung::Angebot, false),
        Some(v) if !manual && skip == Some(v) => (Pruefung::Nichts, geladen.is_some()),
        Some(_) => (Pruefung::Laden, geladen.is_some()),
    }
}

async fn check_and_download(app: &AppHandle, updates: &Updates, manual: bool) -> Result<Option<UpdateInfo>, String> {
    let url = endpoint(app, &updates.channel()).ok_or(tr("Keine Update-Adresse eingerichtet.", "No update address configured."))?;
    let update = check_guarded(updates, updater_for(app, url, false)?).await?;
    let geladen = lock(&updates.ready).as_ref().map(|r| r.update.version.clone());
    let skip = lock(&updates.skip).clone();
    let (was, verwerfen) = entscheide(update.as_ref().map(|u| u.version.as_str()), geladen.as_deref(), skip.as_deref(), manual);
    if verwerfen {
        if let Some(alt) = lock(&updates.ready).take() {
            // i18n-ignore (Protokoll, nicht für Nutzer)
            crate::applog::write("info", &format!("[update] geladenes Update {} nicht mehr im Kanal angeboten, verworfen", alt.update.version));
        }
    }
    let update = match (was, update) {
        (Pruefung::Nichts, _) | (Pruefung::Laden, None) => return Ok(None),
        (Pruefung::Angebot, _) => return Ok(lock(&updates.ready).as_ref().map(|r| info_of(&r.update))),
        (Pruefung::Laden, Some(update)) => update,
    };
    let bytes = download(app, updates, &update).await?;
    let info = info_of(&update);
    *lock(&updates.ready) = Some(Ready { update, bytes });
    Ok(Some(info))
}

/// Kanal umstellen (`stable` | `test`). Ein schon geladenes Update des alten Kanals wird verworfen; die Seite sucht
/// danach neu. Auf einen Kanal mit älterer Version geht es nicht zurück (dafür `update_rollback`).
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_set_channel(updates: State<'_, Updates>, channel: String) -> Result<String, String> {
    if updates.fixed {
        return Err(tr("Der Kanal ist für diesen Rechner fest vorgegeben.", "The channel is fixed for this computer.").into());
    }
    let channel = valid_channel(&channel).filter(|c| CHANNELS.contains(&c.as_str())).ok_or_else(|| format!("{}: {channel}", tr("Unbekannter Kanal", "Unknown channel")))?;
    if *lock(&updates.busy) {
        return Err(tr("Die Suche nach Updates läuft schon.", "Already checking for updates.").into());
    }
    let old = std::mem::replace(&mut *lock(&updates.channel), channel.clone());
    if let Err(e) = updates.persist() {
        *lock(&updates.channel) = old;
        return Err(e.to_string());
    }
    if old != channel {
        *lock(&updates.ready) = None;
        crate::applog::write("info", &format!("[update] Kanal {old} → {channel}"));
    }
    Ok(channel)
}

/// Vorige Version des Kanals (`previous.json`), wenn sie älter ist als die laufende – ohne zu laden
#[tauri::command]
pub async fn update_previous(app: AppHandle, updates: State<'_, Updates>) -> Result<Option<UpdateInfo>, String> {
    if let Some(reason) = unsupported(&app) {
        return Err(not_possible(reason));
    }
    let Some(url) = endpoint(&app, &updates.channel()).as_ref().and_then(previous_url) else { return Ok(None) };
    let update = check_guarded(&updates, updater_for(&app, url, true)?).await?;
    Ok(update.filter(|u| is_older(&u.current_version, &u.version)).map(|u| info_of(&u)))
}

/// Auf Wunsch zurück auf die vorige Version: laden, Signatur prüfen, Datenordner sichern, installieren, neu starten.
/// Die verlassene Version wird übersprungen, bis eine neuere kommt oder man von Hand sucht.
#[tauri::command]
pub async fn update_rollback(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    // Neustart läuft schon (zweiter Klick): nichts mehr auslösen oder schreiben (#404)
    if neustart_laeuft() {
        return Ok(());
    }
    if let Some(reason) = unsupported(&app) {
        return Err(not_possible(reason));
    }
    begin(&updates)?;
    let result = rollback(&app, &updates).await;
    *lock(&updates.busy) = false;
    result
}

async fn rollback(app: &AppHandle, updates: &Updates) -> Result<(), String> {
    let none = || tr("Keine ältere Version verfügbar.", "No older version available.").to_string();
    let url = endpoint(app, &updates.channel()).as_ref().and_then(previous_url).ok_or_else(none)?;
    let update = check_guarded(updates, updater_for(app, url, true)?).await?.filter(|u| is_older(&u.current_version, &u.version)).ok_or_else(none)?;
    let info = info_of(&update);
    // selbst prüfen, nicht nur die Oberfläche (`previousVersion`): sonst begänne die ältere Version leer
    let current = crate::statefile::version_in(&updates.dir);
    if !reads_state(&info, current) {
        let detail = format!("{} → {}, {} {}", info.current_version, info.version, tr("Datenstand", "data version"), current.map_or_else(|| "?".to_string(), |v| v.to_string()));
        crate::applog::write("warn", &format!("[update] Rückweg abgelehnt ({detail})"));
        return Err(format!("{} ({detail})", tr("Die vorige Version kann die heutigen Daten nicht lesen – kein Rückweg", "The previous version can't read today's data – no rollback")));
    }
    let bytes = download(app, updates, &update).await?;
    backup(&updates.dir, &info.current_version, &info.version).map_err(|e| format!("{}: {e}", tr("Sicherung vor dem Update fehlgeschlagen", "Backup before the update failed")))?;
    let old_skip = lock(&updates.skip).replace(info.current_version.clone());
    updates.persist().map_err(|e| e.to_string())?;
    let notice = Notice { from: info.current_version.clone(), to: info.version.clone(), notes: info.notes.clone() };
    let _ = std::fs::write(updates.dir.join(NOTICE_FILE), serde_json::to_vec_pretty(&notice).unwrap_or_default());
    crate::applog::write("info", &format!("[update] Rückweg {} → {}", info.current_version, info.version));
    *lock(&updates.ready) = None;
    crate::lauf::ende("update");
    if let Err(e) = update.install(&bytes) {
        crate::lauf::ende_zuruecknehmen();
        let _ = std::fs::remove_file(updates.dir.join(NOTICE_FILE));
        *lock(&updates.skip) = old_skip;
        let _ = updates.persist();
        return Err(e.to_string());
    }
    NEUSTART.store(true, Ordering::SeqCst);
    neu_starten(app, "dem Rückweg");
    Ok(())
}

/// Geladenes Update installieren und neu starten (die Seite hat vorher alles gespeichert).
/// Windows: der Installer läuft je Benutzer ohne Rückfrage, beendet die App und startet sie neu.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_install(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    // Neustart läuft schon (zweiter Klick, Fehlerseite): nichts mehr auslösen oder schreiben (#404)
    if neustart_laeuft() {
        return Ok(());
    }
    let Some(ready) = lock(&updates.ready).take() else { return Err(tr("Kein Update geladen.", "No update downloaded.").into()) };
    let info = info_of(&ready.update);
    // Ohne Sicherung kein Update (das geladene Paket bleibt für den nächsten Versuch)
    if let Err(e) = backup(&updates.dir, &info.current_version, &info.version) {
        *lock(&updates.ready) = Some(ready);
        return Err(format!("{}: {e}", tr("Sicherung vor dem Update fehlgeschlagen", "Backup before the update failed")));
    }
    let notice = Notice { from: info.current_version.clone(), to: info.version.clone(), notes: info.notes.clone() };
    let _ = std::fs::write(updates.dir.join(NOTICE_FILE), serde_json::to_vec_pretty(&notice).unwrap_or_default());
    // Eine neue Version hebt das Überspringen nach einem Rückweg auf
    let old_skip = lock(&updates.skip).take();
    if old_skip.is_some() {
        let _ = updates.persist();
    }
    crate::lauf::ende("update");
    if let Err(e) = ready.update.install(&ready.bytes) {
        crate::lauf::ende_zuruecknehmen();
        let _ = std::fs::remove_file(updates.dir.join(NOTICE_FILE));
        *lock(&updates.skip) = old_skip;
        let _ = updates.persist();
        return Err(e.to_string());
    }
    NEUSTART.store(true, Ordering::SeqCst);
    neu_starten(&app, "dem Update");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-update-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn replaces_the_channel() {
        assert_eq!(channel_url("https://u.example/projects/{{channel}}/latest.json", "test"), "https://u.example/projects/test/latest.json");
        assert_eq!(channel_url("https://u.example/projects/%7B%7Bchannel%7D%7D/latest.json", "stable"), "https://u.example/projects/stable/latest.json");
    }

    #[test]
    fn previous_manifest_sits_next_to_latest() {
        let latest = Url::parse("https://u.example/projects/stable/latest.json").unwrap();
        assert_eq!(previous_url(&latest).unwrap().as_str(), "https://u.example/projects/stable/previous.json");
        let with_query = Url::parse("https://127.0.0.1:8443/latest.json?x=1").unwrap();
        assert_eq!(previous_url(&with_query).unwrap().as_str(), "https://127.0.0.1:8443/previous.json?x=1");
        assert!(previous_url(&Url::parse("https://u.example/manifest").unwrap()).is_none());
        assert!(is_older("0.1.18", "0.1.17"));
        assert!(!is_older("0.1.17", "0.1.17"));
        assert!(!is_older("0.1.17", "0.1.18"));
        assert!(!is_older("0.1.17", "kaputt"));
    }

    #[test]
    fn rollback_only_to_a_version_that_reads_todays_data() {
        let info = |state_versions: Option<Vec<u32>>| UpdateInfo { version: "0.1.84".into(), current_version: "0.1.85".into(), date: None, notes: Notes::default(), state_versions };
        assert!(reads_state(&info(Some(vec![2, 3])), Some(3)));
        assert!(!reads_state(&info(Some(vec![2, 3])), Some(4)));
        assert!(!reads_state(&info(Some(vec![3])), Some(2)));
        // Manifest vor 0.1.18 ohne Angabe: 2 und 3
        assert!(reads_state(&info(None), Some(3)));
        assert!(!reads_state(&info(None), Some(4)));
        // Datenstand nicht lesbar: lieber nicht zurück
        assert!(!reads_state(&info(Some(vec![2, 3])), None));
        // aus dem Datenordner (statefile::version_in): Datenstand 4, vorige Version liest 2 und 3
        let dir = temp("rollback-state");
        std::fs::write(dir.join("state.json"), "{\"format\":1,\"state\":{\"version\":4}}").unwrap();
        assert!(!reads_state(&info(Some(vec![2, 3])), crate::statefile::version_in(&dir)));
        std::fs::write(dir.join("state.json"), "{\"format\":1,\"state\":{\"version\":3}}").unwrap();
        assert!(reads_state(&info(Some(vec![2, 3])), crate::statefile::version_in(&dir)));
    }

    #[test]
    fn new_installations_take_stable_and_used_ones_keep_test() {
        // ganz neu: stable, wird festgehalten
        let fresh = temp("channel-fresh");
        let (channel, fixed, skip, write) = resolve_channel(&fresh, None);
        assert_eq!((channel.as_str(), fixed, skip), ("stable", false, None));
        assert_eq!(write.unwrap().channel.as_deref(), Some("stable"));
        // schon benutzt (Zustand von 0.1.17 oder älter, ohne update.json): test
        let used = temp("channel-used");
        std::fs::write(used.join("state.json"), "{}").unwrap();
        let (channel, _, _, write) = resolve_channel(&used, None);
        assert_eq!(channel, "test");
        write_channel_file(&used, &write.unwrap()).unwrap();
        // nach dem Festhalten zählt die Datei, nicht mehr der Zustand
        std::fs::remove_file(used.join("state.json")).unwrap();
        let (channel, _, _, write) = resolve_channel(&used, None);
        assert_eq!((channel.as_str(), write), ("test", None));
        // Umgebung schlägt alles, schreibt nichts; ungültige Werte zählen nicht
        let (channel, fixed, _, write) = resolve_channel(&used, Some("stable".into()));
        assert_eq!((channel.as_str(), fixed, write), ("stable", true, None));
        let (channel, fixed, _, _) = resolve_channel(&used, Some("../x".into()));
        assert_eq!((channel.as_str(), fixed), ("test", false));
        // alte Form {"channel": "stable"} und skip werden gelesen
        std::fs::write(fresh.join(CHANNEL_FILE), r#"{"channel":"stable","skip":"0.1.18"}"#).unwrap();
        let (channel, _, skip, write) = resolve_channel(&fresh, None);
        assert_eq!((channel.as_str(), skip.as_deref(), write), ("stable", Some("0.1.18"), None));
        std::fs::remove_dir_all(fresh).unwrap();
        std::fs::remove_dir_all(used).unwrap();
    }

    #[test]
    fn backs_up_the_data_folder_and_keeps_three() {
        let dir = temp("backup");
        std::fs::write(dir.join("state.json"), "{\"a\":1}").unwrap();
        std::fs::write(dir.join("state.journal"), "{\"seq\":1}\n").unwrap();
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        let first = backup(&dir, "0.1.0", "0.1.1").unwrap();
        assert_eq!(std::fs::read_to_string(first.join("state.json")).unwrap(), "{\"a\":1}");
        assert_eq!(std::fs::read_to_string(first.join("state.journal")).unwrap(), "{\"seq\":1}\n");
        assert!(!first.join("cache").exists());
        for n in 0..4 {
            std::thread::sleep(Duration::from_millis(20));
            backup(&dir, "0.1.1", &format!("0.1.{}", n + 2)).unwrap();
        }
        assert_eq!(std::fs::read_dir(dir.join(BACKUP_DIR)).unwrap().count(), KEEP_BACKUPS);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn watch_notices_the_wake_on_either_clock() {
        // Rückmeldung 27.11.2026: Prozess im Standby angehalten, Wanduhr springt um 2 h, die monotone Uhr nur um einen Takt
        let mut w = Watch::new(1_000_000, 0);
        assert_eq!(w.tick(1_001_000, 1_000, 10), None);
        assert_eq!(w.tick(1_001_000 + 7_200_000, 2_000, 10), Some(Abort::Woke(7200)));
        // monotone Uhr läuft im Schlaf weiter, Wanduhr wurde zurückgestellt
        let mut w = Watch::new(5_000_000, 0);
        assert_eq!(w.tick(4_000_000, 3_600_000, 0), Some(Abort::Woke(3600)));
        // ein langsamer Takt unter der Grenze ist kein Schlaf
        let mut w = Watch::new(0, 0);
        assert_eq!(w.tick(20_000, 20_000, 1), None);
    }

    #[test]
    fn watch_stops_a_download_without_progress_but_not_a_slow_one() {
        // jede Sekunde ein Stück: auch nach 10 Minuten kein Abbruch (keine Gesamtgrenze)
        let mut w = Watch::new(0, 0);
        for s in 1..=600u64 {
            assert_eq!(w.tick(s * 1000, s * 1000, s), None, "Sekunde {s}");
        }
        // danach nichts mehr: nach 60 s ohne Stück abgebrochen
        let mut stopped = None;
        for s in 601..=700u64 {
            if let Some(a) = w.tick(s * 1000, s * 1000, 600) {
                stopped = Some((s, a));
                break;
            }
        }
        assert_eq!(stopped, Some((661, Abort::Stalled(61))));
        assert!(Abort::Woke(7200).message().starts_with("woke"), "die Seite erkennt „woke“ und prüft neu");
    }

    #[test]
    fn a_hanging_check_ends_on_update_abort() {
        let dir = temp("abort");
        let updates = std::sync::Arc::new(Updates::new(dir.clone()));
        let other = updates.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            other.abort_gen.fetch_add(1, Ordering::SeqCst);
            other.abort.notify_waiters();
        });
        let loaded = AtomicU64::new(0);
        let started = Instant::now();
        // eine Anfrage, die nie antwortet (tote Verbindung nach dem Standby)
        let out = tauri::async_runtime::block_on(guarded(&updates, &loaded, std::future::pending::<Result<(), String>>()));
        assert_eq!(out, Err(ABORTED.to_string()));
        assert!(started.elapsed() < Duration::from_secs(5));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shows_the_notice_once_and_only_for_the_new_version() {
        let dir = temp("notice");
        let notice = Notice { from: "0.1.0".into(), to: "0.1.1".into(), notes: Notes { de: "Neu".into(), en: "New".into() } };
        std::fs::write(dir.join(NOTICE_FILE), serde_json::to_vec(&notice).unwrap()).unwrap();
        assert_eq!(take_notice(&dir, "0.1.1"), Some(notice.clone()));
        assert_eq!(take_notice(&dir, "0.1.1"), None);
        // Installation fehlgeschlagen (alte Version läuft weiter): kein Hinweis
        std::fs::write(dir.join(NOTICE_FILE), serde_json::to_vec(&notice).unwrap()).unwrap();
        assert_eq!(take_notice(&dir, "0.1.0"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn erkennt_ob_die_vorige_app_noch_lebt() {
        // dieser Prozess lebt
        assert!(lebt(std::process::id()));
        // beendet und abgeholt
        let mut kind = std::process::Command::new("true").spawn().unwrap();
        let pid = kind.id();
        kind.wait().unwrap();
        assert!(!lebt(pid));
        // beendet, noch nicht abgeholt (Zombie): zählt als beendet, sonst wartete der neue Prozess bis zur Höchstdauer
        let mut zombie = std::process::Command::new("true").spawn().unwrap();
        let zpid = zombie.id();
        let bis = Instant::now() + Duration::from_secs(5);
        while lebt(zpid) && Instant::now() < bis {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!lebt(zpid), "Zombie gilt als beendet");
        zombie.wait().unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn wartet_hoechstens_bis_zur_grenze() {
        let mut kind = std::process::Command::new("true").spawn().unwrap();
        let pid = kind.id();
        kind.wait().unwrap();
        let (ms, beendet) = warte_auf_ende(pid, Duration::from_secs(5));
        assert!(beendet && ms < 1000, "schon beendet: sofort weiter ({ms} ms)");
        // lebt weiter (dieser Prozess): nach der Grenze weiter, nicht ewig
        let (ms, beendet) = warte_auf_ende(std::process::id(), Duration::from_millis(150));
        assert!(!beendet && (150..2000).contains(&ms), "{ms} ms");
        // länger dauerndes Beenden: wartet, bis es soweit ist
        let mut langsam = std::process::Command::new("sleep").arg("0.4").spawn().unwrap();
        let lpid = langsam.id();
        let warten = std::thread::spawn(move || warte_auf_ende(lpid, Duration::from_secs(5)));
        langsam.wait().unwrap();
        let (ms, beendet) = warten.join().unwrap();
        assert!(beendet && ms >= 300, "{ms} ms");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn nach_dem_update_wartet_der_neue_prozess_und_vererbt_nichts_weiter() {
        let mut kind = std::process::Command::new("true").spawn().unwrap();
        let pid = kind.id();
        kind.wait().unwrap();
        std::env::set_var(NACH_UPDATE_ENV, pid.to_string());
        auf_vorige_warten();
        assert!(std::env::var(NACH_UPDATE_ENV).is_err(), "nicht an einen späteren Neustart weitergeben");
        let (vorige, _, beendet) = *VORIGE.get().expect("Ergebnis fürs Protokoll");
        assert_eq!((vorige, beendet), (pid, true));
        // ohne Update: nichts
        auf_vorige_warten();
        assert_eq!(VORIGE.get().map(|v| v.0), Some(pid));
    }

    #[test]
    fn pruefung_entscheidet_ueber_angebot_skip_und_zurueckgezogenes() {
        use Pruefung::*;
        // #405 Rotprobe: nach dem Rückweg von Hand geholt (übersprungene Version liegt geladen bereit) – die stille Prüfung
        // ließ das Angebot fallen (skip vor „schon geladen?“)
        assert_eq!(entscheide(Some("0.1.103"), Some("0.1.103"), Some("0.1.103"), false), (Angebot, false));
        assert_eq!(entscheide(Some("0.1.103"), Some("0.1.103"), Some("0.1.103"), true), (Angebot, false));
        // ohne Suche von Hand bleibt die übersprungene Version still ausgelassen, von Hand wird sie geladen
        assert_eq!(entscheide(Some("0.1.103"), None, Some("0.1.103"), false), (Nichts, false));
        assert_eq!(entscheide(Some("0.1.103"), None, Some("0.1.103"), true), (Laden, false));
        // eine neuere Version ersetzt das Angebot (auch das einer übersprungenen)
        assert_eq!(entscheide(Some("0.1.104"), Some("0.1.103"), Some("0.1.103"), false), (Laden, true));
        assert_eq!(entscheide(Some("0.1.104"), None, None, false), (Laden, false));
        // im Feed zurückgezogen: nicht mehr anbieten, nie installieren
        assert_eq!(entscheide(None, Some("0.1.103"), None, false), (Nichts, true));
        assert_eq!(entscheide(Some("0.1.102"), Some("0.1.103"), None, false), (Laden, true));
        assert_eq!(entscheide(Some("0.1.102"), Some("0.1.103"), Some("0.1.102"), false), (Nichts, true));
        // nichts geladen, nichts neu
        assert_eq!(entscheide(None, None, Some("0.1.103"), true), (Nichts, false));
    }
}
