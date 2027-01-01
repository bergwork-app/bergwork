//! Updates from inside the berg:work desktop apps, shared by the apps (berg:work PDF first; the logic is the one
//! berg:work Projects ships in `apps/bergwork-projects/src-tauri/src/update.rs`, without its own translations).
//!
//! `tauri-plugin-updater` with signed packages (minisign, public key in `tauri.conf.json` › `plugins.updater.pubkey`),
//! channel `test` by default. Windows: the NSIS installer per user (no admin, no UAC); Linux: the AppImage replaces
//! itself; macOS: the app in the Applications folder is replaced (own manifests, `tauri.macos.conf.json`). A `.deb`/`.rpm`
//! (package manager, root), development builds and mobile do not update themselves.
//!
//! Flow: [`check`] reads the manifest (`latest.json`) and downloads a newer package right away in the background
//! (event [`PROGRESS_EVENT`], then [`READY_EVENT`] to every window); the page shows "Update ready – restart".
//! Installing first copies the data folder (`update-backups/`), remembers the notes for the next start
//! (`update-notice.json`), then installs and restarts: at once with [`install`], or with [`arm`] when the app ends
//! the way it always quits ([`install_on_exit`] on `RunEvent::Exit`; [`disarm`] when a window stays open). An installer
//! that does not start never leaves the user without the app: [`install`] returns the error and keeps the package for the
//! next attempt, [`install_on_exit`] starts the present version again, which says once that the update failed ([`status`]).
//!
//! The app registers the plugin (`tauri_plugin_updater::Builder::new().build()`), manages one [`Updates`] and wraps
//! [`status`], [`check`] and [`install`] or [`arm`] in its own commands (see `apps/bergwork-pdf/src-tauri/src/lib.rs`).
//!
//! Address: the first `plugins.updater.endpoints` entry (`{{channel}}` is replaced by the channel), or
//! `<PREFIX>_UPDATE_URL` (the whole manifest URL; tests, own server). Channel: `<PREFIX>_UPDATE_CHANNEL`, else
//! `update.json` in the data folder (`{"channel": "test"}` on a test machine), else `stable`.
//!
//! Errors reach the page as `code` or `code: detail`, so the page words them in its language: `unsupported: <reason>`,
//! `busy`, `no-endpoint`, `not-downloaded`, `backup-failed: …`, otherwise the plugin's own message.
//!
//! Users: berg:work PDF (title bar, install when the app quits) and berg:work Image (a quiet notice, install and restart
//! on request). berg:work Projects keeps its own `src-tauri/src/update.rs` (rollback, channel choice in the app).
#![warn(clippy::all, clippy::pedantic)]
#![allow(clippy::missing_errors_doc, clippy::missing_panics_doc, clippy::module_name_repetitions, clippy::must_use_candidate)]

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Without any setting: only what was released. A test machine asks for `test` in its `update.json`.
pub const DEFAULT_CHANNEL: &str = "stable";
/// Download progress `{ downloaded, total }`, to every window
pub const PROGRESS_EVENT: &str = "bergwork://update-progress";
/// An update was downloaded and verified ([`UpdateInfo`]), to every window
pub const READY_EVENT: &str = "bergwork://update-ready";
/// An armed install was called off because a window stayed open ([`disarm`]), to every window
pub const CANCELLED_EVENT: &str = "bergwork://update-cancelled";
/// Marks a public key that has not been filled in yet (same marker as `packages/desktop-release/lib.mjs`)
pub const PUBKEY_PLACEHOLDER: &str = "PLATZHALTER";
const NOTICE_FILE: &str = "update-notice.json";
/// The installer did not start after the app had closed ([`install_on_exit`]): the next start says so, once
const FAILED_FILE: &str = "update-failed.json";
const BACKUP_DIR: &str = "update-backups";
/// How many backups before updates stay
const KEEP_BACKUPS: usize = 3;
/// Automatic checks from several windows within this time share one request
const MIN_CHECK_INTERVAL: Duration = Duration::from_secs(60);

pub struct Updates {
    dir: PathBuf,
    channel: String,
    env_prefix: &'static str,
    /// Downloaded, verified package (waits for "Restart")
    ready: Mutex<Option<Ready>>,
    busy: Mutex<bool>,
    last_check: Mutex<Option<Instant>>,
    /// Install when the app ends ([`arm`])
    armed: Mutex<bool>,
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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub from: String,
    pub to: String,
    pub notes: Notes,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// This installation can update itself
    pub supported: bool,
    /// Why not (`dev`, `package`, `platform`, `config`)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    pub channel: String,
    pub current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ready: Option<UpdateInfo>,
    /// Just updated (once, after the restart)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub just_updated: Option<Notice>,
}

#[derive(Clone, Serialize)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

#[derive(Deserialize)]
struct ChannelFile {
    channel: String,
}

impl Updates {
    /// `dir`: the app's data folder (backups, notice, `update.json`); `env_prefix`: e.g. `BERGWORK_PDF`, so
    /// `BERGWORK_PDF_UPDATE_URL` and `BERGWORK_PDF_UPDATE_CHANNEL` affect only this app.
    pub fn new(dir: PathBuf, env_prefix: &'static str) -> Self {
        let from_env = std::env::var(format!("{env_prefix}_UPDATE_CHANNEL")).ok();
        let from_file = || std::fs::read_to_string(dir.join("update.json")).ok().and_then(|s| serde_json::from_str::<ChannelFile>(&s).ok()).map(|c| c.channel);
        let channel = valid_channel(from_env.or_else(from_file)).unwrap_or_else(|| DEFAULT_CHANNEL.into());
        Self { dir, channel, env_prefix, ready: Mutex::new(None), busy: Mutex::new(false), last_check: Mutex::new(None), armed: Mutex::new(false) }
    }

    pub fn channel(&self) -> &str {
        &self.channel
    }

    fn url_override(&self) -> Option<String> {
        std::env::var(format!("{}_UPDATE_URL", self.env_prefix)).ok().filter(|u| !u.trim().is_empty())
    }
}

/// A channel name is a path segment of the update address: letters, digits, `-` and `_` only
fn valid_channel(channel: Option<String>) -> Option<String> {
    channel.map(|c| c.trim().to_string()).filter(|c| !c.is_empty() && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Is `pubkey` filled in (not empty, not the placeholder)? The plugin checks the signature itself.
pub fn pubkey_configured(pubkey: Option<&str>) -> bool {
    pubkey.is_some_and(|key| !key.trim().is_empty() && !key.starts_with(PUBKEY_PLACEHOLDER))
}

fn updater_config<R: Runtime>(app: &AppHandle<R>) -> Option<&serde_json::Value> {
    app.config().plugins.0.get("updater")
}

/// Can this installation update itself? (`None` = yes, else the reason)
fn unsupported<R: Runtime>(app: &AppHandle<R>, updates: &Updates) -> Option<&'static str> {
    let own_url = updates.url_override().is_some();
    if cfg!(debug_assertions) && !own_url {
        return Some("dev");
    }
    if cfg!(any(target_os = "android", target_os = "ios")) {
        return Some("platform");
    }
    // Linux: only the AppImage replaces itself; .deb/.rpm are updated by the package manager
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_none() {
        return Some("package");
    }
    if !pubkey_configured(updater_config(app).and_then(|c| c.get("pubkey")).and_then(serde_json::Value::as_str)) {
        return Some("config");
    }
    if endpoint(app, updates).is_none() {
        return Some("config");
    }
    None
}

/// Manifest address for the channel
fn endpoint<R: Runtime>(app: &AppHandle<R>, updates: &Updates) -> Option<Url> {
    if let Some(url) = updates.url_override() {
        return Url::parse(&url).ok();
    }
    let first = updater_config(app)?.get("endpoints")?.as_array()?.first()?.as_str()?;
    Url::parse(&channel_url(first, &updates.channel)).ok()
}

pub fn channel_url(template: &str, channel: &str) -> String {
    template.replace("{{channel}}", channel).replace("%7B%7Bchannel%7D%7D", channel)
}

/// Notes: `notes` (German) and `notesI18n` `{de, en}` from the manifest (packages/desktop-release/lib.mjs `manifest`)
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
    }
}

/// Once after the restart: read the notice and delete it, if it belongs to the running version
pub fn take_notice(dir: &Path, current: &str) -> Option<Notice> {
    let file = dir.join(NOTICE_FILE);
    let notice: Notice = serde_json::from_str(&std::fs::read_to_string(&file).ok()?).ok()?;
    let _ = std::fs::remove_file(&file);
    (notice.to == current).then_some(notice)
}

/// Did the last attempt fail after the app had closed? Only the first question after it gets a yes: with a file that cannot
/// be deleted the message would come back at every start, so it then stays silent.
fn take_failure(dir: &Path) -> bool {
    std::fs::remove_file(dir.join(FAILED_FILE)).is_ok()
}

/// From Rust and not from the page, because the page may be any app's: a plain message in the language of the app.
fn tell_failure<R: Runtime>(app: &AppHandle<R>) {
    let text = if speaks_german() {
        "Das Update hat nicht geklappt. Die bisherige Version läuft weiter. Versuch es später noch einmal."
    } else {
        "The update did not work. The present version keeps running. Please try again later."
    };
    // The product name is also a folder and has no colon ("bergwork PDF"); people read "berg:work"
    let title = app.package_info().name.replacen("bergwork", "berg:work", 1);
    app.dialog().message(text).title(title).kind(MessageDialogKind::Warning).show(|_| {});
}

/// The language the webview takes too: the one Windows shows itself in
#[cfg(windows)]
fn speaks_german() -> bool {
    const LANG_GERMAN: u16 = 0x07;
    // SAFETY: no arguments and no failure case
    let language = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    language & 0x3ff == LANG_GERMAN
}

/// Apps started from Finder have no `LANG`
#[cfg(target_os = "macos")]
fn speaks_german() -> bool {
    bergwork_mac::speaks_german()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn speaks_german() -> bool {
    ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|name| std::env::var(name).ok().filter(|v| !v.is_empty())).is_some_and(|v| v.starts_with("de"))
}

/// Every file at the top of the data folder (state, settings) to `update-backups/<from>-<to>-<time>/`; older backups
/// beyond [`KEEP_BACKUPS`] are removed. Folders (caches, the WebView's storage) are not copied.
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

// ---------------------------------------------------------------- What the app's commands call

/// State for the page: supported, channel, version, a downloaded update, the notice after an update (once).
pub fn status<R: Runtime>(app: &AppHandle<R>, updates: &Updates) -> UpdateStatus {
    let current_version = app.package_info().version.to_string();
    let reason = unsupported(app, updates);
    if take_failure(&updates.dir) {
        tell_failure(app);
    }
    UpdateStatus {
        supported: reason.is_none(),
        reason,
        channel: updates.channel.clone(),
        just_updated: take_notice(&updates.dir, &current_version),
        current_version,
        ready: lock(&updates.ready).as_ref().map(|r| info_of(&r.update)),
    }
}

/// Look for a newer version and download it at once. `Ok(None)` = up to date. `force: false` (automatic checks,
/// one per window) shares a check made less than a minute ago.
pub async fn check<R: Runtime>(app: &AppHandle<R>, updates: &Updates, force: bool) -> Result<Option<UpdateInfo>, String> {
    if let Some(reason) = unsupported(app, updates) {
        return Err(format!("unsupported: {reason}"));
    }
    {
        let mut busy = lock(&updates.busy);
        if *busy {
            return Err("busy".into());
        }
        let recent = lock(&updates.last_check).is_some_and(|at| at.elapsed() < MIN_CHECK_INTERVAL);
        if recent && !force {
            return Ok(lock(&updates.ready).as_ref().map(|r| info_of(&r.update)));
        }
        *busy = true;
    }
    let result = check_and_download(app, updates).await;
    *lock(&updates.last_check) = Some(Instant::now());
    *lock(&updates.busy) = false;
    if let Ok(Some(info)) = &result {
        let _ = app.emit(READY_EVENT, info);
    }
    result
}

async fn check_and_download<R: Runtime>(app: &AppHandle<R>, updates: &Updates) -> Result<Option<UpdateInfo>, String> {
    let url = endpoint(app, updates).ok_or_else(|| "no-endpoint".to_string())?;
    let updater = app.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?.timeout(Duration::from_secs(900))
        // The plugin would hide every window before it starts the installer on Windows. If that start hangs or fails, the app
        // would go on running where nobody sees it, and a second launch would only wake the hidden one.
        .on_before_exit(|| {}).build().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else { return Ok(None) };
    // already downloaded?
    if let Some(ready) = lock(&updates.ready).as_ref() {
        if ready.update.version == update.version {
            return Ok(Some(info_of(&ready.update)));
        }
    }
    let (emitter, mut downloaded, mut last) = (app.clone(), 0u64, Instant::now());
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                if last.elapsed() > Duration::from_millis(150) || total == Some(downloaded) {
                    last = Instant::now();
                    let _ = emitter.emit(PROGRESS_EVENT, Progress { downloaded, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    let info = info_of(&update);
    *lock(&updates.ready) = Some(Ready { update, bytes });
    Ok(Some(info))
}

/// Try with the package; a failure leaves it for the next attempt (unless a newer one arrived meanwhile).
fn try_with<T>(slot: &Mutex<Option<T>>, attempt: impl FnOnce(&T) -> Result<(), String>) -> Result<(), String> {
    let Some(package) = lock(slot).take() else { return Err("not-downloaded".into()) };
    let result = attempt(&package);
    if result.is_err() {
        lock(slot).get_or_insert(package);
    }
    result
}

/// Back the data folder up, leave the notice for the next start and hand the package to the installer (no restart).
fn install_downloaded(updates: &Updates) -> Result<(), String> {
    try_with(&updates.ready, |ready| {
        let info = info_of(&ready.update);
        // No backup, no update
        backup(&updates.dir, &info.current_version, &info.version).map_err(|e| format!("backup-failed: {e}"))?;
        let notice = Notice { from: info.current_version.clone(), to: info.version.clone(), notes: info.notes.clone() };
        let _ = std::fs::write(updates.dir.join(NOTICE_FILE), serde_json::to_vec_pretty(&notice).unwrap_or_default());
        ready.update.install(&ready.bytes).map_err(|e| {
            let _ = std::fs::remove_file(updates.dir.join(NOTICE_FILE));
            e.to_string()
        })
    })
}

/// Install the downloaded update now and restart (for an app whose page has made everything safe itself).
/// Windows: the installer runs per user without questions, ends the app and starts it again.
pub fn install<R: Runtime>(app: &AppHandle<R>, updates: &Updates) -> Result<(), String> {
    install_downloaded(updates)?;
    // Not `restart()`: called on the main thread (a synchronous command) it starts the new process at once, without
    // `RunEvent::Exit`. The single-instance plugin still holds its D-Bus name then, the new app hands over to the old
    // one and ends, and none is left (Linux/AppImage; berg:work Projects had it in 1 of 8 updates on a busy computer).
    // `request_restart()` ends the app the regular way first, plugins included, and starts the new one after that.
    app.request_restart();
    Ok(())
}

/// Install when the app ends: the app then closes its windows the way it always quits (berg:work PDF: every window
/// asks about unsaved changes and keeps its documents for the next start) and calls [`install_on_exit`] on
/// `RunEvent::Exit`. `Err("not-downloaded")` when there is nothing to install.
pub fn arm(updates: &Updates) -> Result<(), String> {
    if lock(&updates.ready).is_none() {
        return Err("not-downloaded".into());
    }
    *lock(&updates.armed) = true;
    Ok(())
}

/// The quit was cancelled (a window stayed open): no install on exit; tells every window ([`CANCELLED_EVENT`]).
pub fn disarm<R: Runtime>(app: &AppHandle<R>, updates: &Updates) {
    let was_armed = std::mem::take(&mut *lock(&updates.armed));
    if was_armed {
        let _ = app.emit(CANCELLED_EVENT, ());
    }
}

/// On `RunEvent::Exit`: install an armed update and start the new version. If the installer does not start, the present
/// version comes back and says so once ([`status`]): the user asked for a restart, not for an app that is gone.
/// One attempt and one restart per click: neither the package nor the order to install it outlives this process.
pub fn install_on_exit<R: Runtime>(app: &AppHandle<R>, updates: &Updates) {
    if !attempt_on_exit(updates, || install_downloaded(updates)) {
        return;
    }
    // As Tauri's own restart on exit does: clean up, then start the version that is there now
    let env = app.env();
    app.cleanup_before_exit();
    tauri::process::restart(&env)
}

/// Runs the install the user asked for. `true`: the app has to start again, whichever version it then is.
fn attempt_on_exit(updates: &Updates, install: impl FnOnce() -> Result<(), String>) -> bool {
    if !std::mem::take(&mut *lock(&updates.armed)) {
        return false;
    }
    if let Err(e) = install() {
        eprintln!("[bergwork-update] installing on exit failed: {e}");
        let _ = std::fs::write(updates.dir.join(FAILED_FILE), serde_json::json!({ "error": e }).to_string());
    }
    true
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
        assert_eq!(channel_url("https://u.example/pdf/{{channel}}/latest.json", "test"), "https://u.example/pdf/test/latest.json");
        assert_eq!(channel_url("https://u.example/pdf/%7B%7Bchannel%7D%7D/latest.json", "stable"), "https://u.example/pdf/stable/latest.json");
    }

    #[test]
    fn accepts_only_path_safe_channels() {
        assert_eq!(valid_channel(Some(" stable ".into())), Some("stable".into()));
        assert_eq!(valid_channel(Some("beta_2-x".into())), Some("beta_2-x".into()));
        assert_eq!(valid_channel(Some("../x".into())), None);
        assert_eq!(valid_channel(Some(String::new())), None);
        assert_eq!(valid_channel(None), None);
    }

    #[test]
    fn reads_the_channel_from_the_data_folder() {
        let dir = temp("channel");
        // Written out: an app without any setting must never be offered an unchecked version.
        assert_eq!(Updates::new(dir.clone(), "BERGWORK_UPDATE_TEST_UNSET").channel(), "stable");
        std::fs::write(dir.join("update.json"), r#"{"channel": "test"}"#).unwrap();
        assert_eq!(Updates::new(dir.clone(), "BERGWORK_UPDATE_TEST_UNSET").channel(), "test");
        std::fs::write(dir.join("update.json"), "{ not json").unwrap();
        assert_eq!(Updates::new(dir.clone(), "BERGWORK_UPDATE_TEST_UNSET").channel(), "stable");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_placeholder_key_is_no_key() {
        assert!(!pubkey_configured(None));
        assert!(!pubkey_configured(Some("")));
        assert!(!pubkey_configured(Some("PLATZHALTER: public key goes here")));
        assert!(pubkey_configured(Some("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6")));
    }

    #[test]
    fn backs_up_the_data_folder_and_keeps_three() {
        let dir = temp("backup");
        std::fs::write(dir.join("desktop-state.json"), "{\"a\":1}").unwrap();
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        let first = backup(&dir, "0.1.0", "0.2.0").unwrap();
        assert_eq!(std::fs::read_to_string(first.join("desktop-state.json")).unwrap(), "{\"a\":1}");
        assert!(!first.join("cache").exists());
        for n in 0..4 {
            std::thread::sleep(Duration::from_millis(20));
            backup(&dir, "0.2.0", &format!("0.2.{}", n + 1)).unwrap();
        }
        assert_eq!(std::fs::read_dir(dir.join(BACKUP_DIR)).unwrap().count(), KEEP_BACKUPS);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shows_the_notice_once_and_only_for_the_new_version() {
        let dir = temp("notice");
        let notice = Notice { from: "0.1.0".into(), to: "0.2.0".into(), notes: Notes { de: "Neu".into(), en: "New".into() } };
        std::fs::write(dir.join(NOTICE_FILE), serde_json::to_vec(&notice).unwrap()).unwrap();
        assert_eq!(take_notice(&dir, "0.2.0"), Some(notice.clone()));
        assert_eq!(take_notice(&dir, "0.2.0"), None);
        // installation failed (the old version still runs): no notice
        std::fs::write(dir.join(NOTICE_FILE), serde_json::to_vec(&notice).unwrap()).unwrap();
        assert_eq!(take_notice(&dir, "0.1.0"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_attempt_keeps_the_package_for_the_next_one() {
        let slot = Mutex::new(Some("package"));
        assert_eq!(try_with(&slot, |_| Err("no start".into())), Err("no start".into()));
        assert_eq!(*lock(&slot), Some("package"));
        // a newer package that arrived during the attempt wins
        assert!(try_with(&slot, |_| { *lock(&slot) = Some("newer"); Err("no start".into()) }).is_err());
        assert_eq!(*lock(&slot), Some("newer"));
        assert_eq!(try_with(&slot, |_| Ok(())), Ok(()));
        assert_eq!(try_with(&slot, |_| Ok(())), Err("not-downloaded".into()));
    }

    #[test]
    fn an_installer_that_does_not_start_brings_the_app_back_once() {
        let dir = temp("exit");
        let updates = Updates::new(dir.clone(), "BERGWORK_UPDATE_TEST_UNSET");
        // nobody asked for an update: quit as always
        assert!(!attempt_on_exit(&updates, || unreachable!()));
        *lock(&updates.armed) = true;
        assert!(attempt_on_exit(&updates, || Err("no start".into())));
        // closing again must neither try again nor restart
        assert!(!attempt_on_exit(&updates, || unreachable!()));
        // the restarted app: not armed, and it says so once
        let restarted = Updates::new(dir.clone(), "BERGWORK_UPDATE_TEST_UNSET");
        assert!(!attempt_on_exit(&restarted, || unreachable!()));
        assert!(take_failure(&dir));
        assert!(!take_failure(&dir));
        *lock(&restarted.armed) = true;
        assert!(attempt_on_exit(&restarted, || Ok(())));
        assert!(!take_failure(&dir));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
