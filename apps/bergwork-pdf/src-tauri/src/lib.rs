//! berg:work PDF: the Tauri shell around the Fernwork PDF editor.
//!
//! The windows are undecorated: the host page draws its own title bar and reaches the window through the capability
//! in `capabilities/default.json`. [`windows`] creates them, routes documents to them and closes them.
//!
//! Files: documents passed on the command line (file associations, "Open with"), by a second launch, in the open
//! dialog or by a drop are offered to the page, which reads them through [`read_file`]. Saving goes to the file a
//! document came from or through a native save dialog ([`choose_save_path`]), with [`write_file`]. The page can only
//! read or write paths that came from one of those sources, or that it had in the last run, never arbitrary paths.
//!
//! Updates from inside the app (desktop only): `crates/bergwork-update` (shared with berg:work Image) behind
//! [`update_status`], [`update_check`] and [`update_install`]; address and public key in `tauri.conf.json` ›
//! `plugins.updater`, the release side in `scripts/release.mjs` (docs/bergwork/RELEASE.md).

#[cfg(target_os = "android")]
mod android;
#[path = "../../../../packages/host-tauri/src/atomic_file.rs"]
mod atomic_file;
#[cfg(target_os = "linux")]
#[path = "../../../../packages/host-tauri/src/clipboard_guard.rs"]
mod clipboard_guard;
#[cfg(any(target_os = "linux", windows))]
#[path = "../../../../packages/host-tauri/src/clipboard_image.rs"]
mod clipboard_image;
#[cfg(target_os = "linux")]
#[path = "../../../../packages/host-tauri/src/dialog_folder.rs"]
mod dialog_folder;
#[cfg(target_os = "linux")]
#[path = "../../../../packages/host-tauri/src/input_order.rs"]
mod input_order;
#[path = "../../../../packages/host-tauri/src/memory.rs"]
mod memory;
#[cfg(target_os = "linux")]
mod print;
#[cfg(target_os = "macos")]
mod print_mac;
#[cfg(target_os = "linux")]
#[path = "../../../../packages/host-tauri/src/start_folder.rs"]
mod start_folder;
#[path = "../../../../packages/host-tauri/src/transfer.rs"]
mod transfer;
mod windows;

use atomic_file::AtomicFile;
use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::ipc::Request;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[cfg(desktop)]
use bergwork_update::{UpdateInfo, UpdateStatus, Updates};
use transfer::{header, Transfers};
use windows::Windows;

#[derive(Default)]
struct Files {
    /// Paths the page may read (opened documents) or write (chosen in the save dialog), in every window.
    allowed: Mutex<HashSet<PathBuf>>,
    /// The folder used last, for the next file dialog.
    #[cfg(target_os = "linux")]
    last_folder: Mutex<Option<PathBuf>>,
}

impl Files {
    fn allow(&self, paths: &[PathBuf]) {
        let mut allowed = self.allowed.lock().expect("file list poisoned");
        allowed.extend(paths.iter().cloned());
    }

    fn is_allowed(&self, path: &Path) -> bool {
        self.allowed.lock().expect("file list poisoned").contains(path)
    }

    /// Files the user just chose or handed to the app: the page may use them, and the next dialog starts there.
    fn chosen(&self, paths: &[PathBuf]) {
        self.allow(paths);
        #[cfg(target_os = "linux")]
        if let Some(folder) = paths.last().and_then(|path| path.parent()) {
            *self.last_folder.lock().expect("folder poisoned") = Some(folder.to_path_buf());
        }
    }

    /// Where a dialog starts: next to the document it is about, else in the folder used last (see `dialog_folder.rs`).
    #[cfg(target_os = "linux")]
    fn dialog_folder(&self, app: &AppHandle, document: Option<&Path>, writing: bool) -> PathBuf {
        let beside = document.filter(|path| self.is_allowed(path)).and_then(Path::parent).map(Path::to_path_buf);
        let last = self.last_folder.lock().expect("folder poisoned").clone();
        dialog_folder::dialog_folder(app, beside.into_iter().chain(last).collect(), writing)
    }
}

/// A document from the system and the page to show first (1-based), if one was asked for.
type Launch = (PathBuf, Option<u32>);

/// The one spelling of a path, so that the same file is the same entry everywhere (dialogs and the command line spell
/// paths differently, and `canonicalize` alone gives `\\?\` paths on Windows). `None` when the file does not exist.
fn normal_path(path: &Path) -> Option<PathBuf> {
    path.is_file().then(|| dunce::canonicalize(path).ok()).flatten()
}

/// Match open paths even when the dialog points into a symlinked folder and the file is new.
fn save_destination(path: &Path) -> std::io::Result<PathBuf> {
    match dunce::canonicalize(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return Err(error) };
            Ok(dunce::canonicalize(parent)?.join(name))
        }
        result => result,
    }
}

/// Existing files among the arguments (the program name and other options are skipped). A page is asked for with
/// `--page N` / `--page=N` (for the document after it, or the one before when none follows) or with a `#page=N`
/// suffix as in PDF open parameters (`plan.pdf#page=3`), unless a file of that very name exists.
fn launch_documents(args: &[String], cwd: Option<&Path>) -> Vec<Launch> {
    let resolve = |arg: &str| {
        let path = PathBuf::from(arg.strip_prefix("file://").unwrap_or(arg));
        let path = match cwd {
            Some(dir) if path.is_relative() => dir.join(path),
            _ => path,
        };
        normal_path(&path)
    };
    let mut documents: Vec<Launch> = Vec::new();
    let mut page_for_next: Option<u32> = None;
    let mut rest = args.iter().skip(1);
    while let Some(arg) = rest.next() {
        let page_option = if arg == "--page" {
            Some(rest.next().map_or("", String::as_str))
        } else {
            arg.strip_prefix("--page=")
        };
        if let Some(value) = page_option {
            page_for_next = value.parse().ok().filter(|page| *page > 0);
            continue;
        }
        if arg.starts_with('-') {
            continue;
        }
        let (path, page) = match resolve(arg) {
            Some(path) => (Some(path), None),
            None => match arg.rsplit_once("#page=") {
                Some((file, page)) => (resolve(file), page.parse().ok().filter(|page| *page > 0)),
                None => (None, None),
            },
        };
        if let Some(path) = path {
            documents.push((path, page.or(page_for_next.take())));
        }
    }
    if let (Some(page), Some(last)) = (page_for_next, documents.last_mut()) {
        last.1 = last.1.or(Some(page));
    }
    documents
}

fn launch_paths(documents: &[Launch]) -> Vec<PathBuf> {
    documents.iter().map(|(path, _)| path.clone()).collect()
}

/// `[path, page]` pairs for the page (page is null when none was asked for).
fn launch_payload(documents: &[Launch]) -> Vec<(String, Option<u32>)> {
    documents.iter().map(|(path, page)| (path.to_string_lossy().into_owned(), *page)).collect()
}

/// Offers a document that was opened with the app to the page, which fetches it in blocks (`receive_block`). The file stays open
/// meanwhile: replaced by another program it still arrives as it was.
#[tauri::command(async)] // Off the main thread: a slow disk or network drive must not freeze the windows.
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
fn read_file(
    path: String,
    window: WebviewWindow,
    files: State<'_, Files>,
    transfers: State<'_, Transfers>,
) -> Result<u32, String> {
    let path = PathBuf::from(path);
    if !files.is_allowed(&path) {
        return Err("This file was not opened with berg:work PDF.".into());
    }
    std::fs::File::open(&path).map(|file| transfers.offer(window.label(), file)).map_err(|error| error.to_string())
}

/// When a file last changed, to notice changes from outside the app. Keep the precision lost by the JS millisecond timestamp.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileStamp {
    modified_ms: u64,
    size: u64,
    revision: String,
}

fn stamp_of(path: &Path) -> std::io::Result<FileStamp> {
    let metadata = std::fs::metadata(path)?;
    let modified = metadata.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default();
    let revision = modified.as_nanos().to_string();
    #[cfg(unix)]
    let revision = {
        use std::os::unix::fs::MetadataExt;
        format!("{revision}-{}-{}", metadata.dev(), metadata.ino())
    };
    #[cfg(windows)]
    let revision = {
        use std::os::windows::fs::MetadataExt;
        format!("{revision}-{}", metadata.creation_time())
    };
    Ok(FileStamp {
        modified_ms: u64::try_from(modified.as_millis()).unwrap_or(u64::MAX),
        size: metadata.len(),
        revision,
    })
}

/// The stamp of an opened document; null when the file is gone.
#[tauri::command(async)] // Off the main thread: a slow disk or network drive must not freeze the windows.
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
fn file_stamp(path: String, files: State<'_, Files>) -> Result<Option<FileStamp>, String> {
    let path = PathBuf::from(path);
    if !files.is_allowed(&path) {
        return Err("This file was not opened with berg:work PDF.".into());
    }
    current_stamp(&path)
}

fn current_stamp(path: &Path) -> Result<Option<FileStamp>, String> {
    match stamp_of(path) {
        Ok(stamp) => Ok(Some(stamp)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// Shows the native save dialog; the chosen path may then be written. `document` is the file of the document it is
/// about, if it has one.
#[tauri::command]
async fn choose_save_path(
    app: AppHandle,
    window: WebviewWindow,
    suggested_name: String,
    extensions: Vec<String>,
    title: String,
    description: String,
    document: Option<PathBuf>,
) -> Result<Option<String>, String> {
    let dialog = app.dialog().file();
    // Elsewhere the system remembers the folder itself.
    #[cfg(target_os = "linux")]
    let dialog = dialog.set_directory(app.state::<Files>().dialog_folder(&app, document.as_deref(), true));
    #[cfg(not(target_os = "linux"))]
    let _ = &document;
    // Android has no parent windows (and saves through android.rs instead)
    #[cfg(desktop)]
    let dialog = dialog.set_parent(&window);
    #[cfg(not(desktop))]
    let _ = &window;
    // Under Linux the window has an English title of its own otherwise.
    let mut dialog = dialog.set_title(&title).set_file_name(&suggested_name);
    if !extensions.is_empty() {
        let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter(&description, &extensions);
    }
    let Some(file) = dialog.blocking_save_file() else { return Ok(None) };
    let path = file.into_path().map_err(|error| error.to_string())?;
    let path = save_destination(&path).map_err(|error| error.to_string())?;
    app.state::<Files>().chosen(std::slice::from_ref(&path));
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Writes what the page sent before (header `x-bergwork-transfer`, see `transfer.rs`) to a document's file or a path chosen
/// in the save dialog (header `x-bergwork-path`, URI-encoded) and returns the new stamp. None means published but stat failed.
#[tauri::command(async)] // Off the main thread: a slow disk or network drive must not freeze the windows.
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
fn write_file(
    window: WebviewWindow,
    request: Request<'_>,
    transfers: State<'_, Transfers>,
    files: State<'_, Files>,
    saves: State<'_, atomic_file::Saves>,
    app: AppHandle,
) -> Result<Option<FileStamp>, String> {
    let path = PathBuf::from(percent_decode(header(&request, "x-bergwork-path")?)?);
    if !files.is_allowed(&path) {
        return Err("This location was not chosen in the save dialog.".into());
    }
    let expected = header(&request, "x-bergwork-expected")?;
    // null means the path did not exist. A missing or malformed stamp never permits overwriting.
    let expected = serde_json::from_str(expected).map_err(|_| "Invalid file stamp.")?;
    let receipts = app.path().app_local_data_dir().map_err(|error| error.to_string())?.join("pending-saves");
    let save_as = request.headers().get("x-bergwork-save-as").is_some_and(|value| value == "1");
    let sent = header(&request, "x-bergwork-transfer")?;
    transfers.contents(window.label(), sent, |contents| {
        write_in_turn(&saves, &path, contents, &receipts, expected, || save_as && app.state::<Windows>().is_open(&path))
    }).map_err(|error| error.to_string())?
}

/// Returns the size written.
fn publish_checked(path: &Path, mut contents: impl Read, receipts: &Path, overwrite: bool) -> std::io::Result<u64> {
    // Without `overwrite`: a file can appear between the host's stamp check and the writer's first look at the path.
    let mut save = AtomicFile::begin(path, overwrite, receipts)?;
    let mut block = Vec::with_capacity(transfer::BLOCK);
    let mut written = 0;
    loop {
        block.clear();
        contents.by_ref().take(transfer::BLOCK as u64).read_to_end(&mut block)?;
        if block.is_empty() {
            break;
        }
        save.write(&block)?;
        written += block.len() as u64;
    }
    save.publish()?;
    Ok(written)
}

fn write_in_turn(
    saves: &atomic_file::Saves,
    path: &Path,
    contents: impl Read,
    receipts: &Path,
    expected: Option<FileStamp>,
    target_in_use: impl FnOnce() -> bool,
) -> Result<Option<FileStamp>, String> {
    saves.in_turn(path, || {
        if target_in_use() {
            return Err("target-open".into());
        }
        // An earlier save can publish between the page's stat and this turn. The atomic
        // writer also checks for changes while it fills the temporary file.
        if current_stamp(path)? != expected {
            return Err("target-changed".into());
        }
        let written = publish_checked(path, contents, receipts, expected.is_some()).or_else(|error| {
            if cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33)) {
                return Err("target-read-only".into());
            }
            if current_stamp(path)? != expected {
                return Err("target-changed".into());
            }
            Err(match error.kind() {
                std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => "target-read-only".into(),
                _ => error.to_string(),
            })
        })?;
        // The atomic rename already committed. Keep this destination even if a
        // network drive disappears or someone else replaces the file before the last stat.
        Ok(published_stamp(path, written))
    })
}

fn published_stamp(path: &Path, written: u64) -> Option<FileStamp> {
    stamp_of(path).ok().filter(|stamp| stamp.size == written)
}

/// Decodes `encodeURIComponent` output.
fn percent_decode(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = value.get(index + 1..index + 3).ok_or("Malformed path.")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "Malformed path.")?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "The path is not valid UTF-8.".into())
}

/// Update state for the title bar: supported here, channel, version, a downloaded update, the notice after one.
#[cfg(desktop)]
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn update_status(app: AppHandle, updates: State<'_, Updates>) -> UpdateStatus {
    bergwork_update::status(&app, &updates)
}

/// Looks for a newer version and downloads it; `force` for "Check for updates", automatic checks share one.
#[cfg(desktop)]
#[tauri::command]
async fn update_check(app: AppHandle, updates: State<'_, Updates>, force: bool) -> Result<Option<UpdateInfo>, String> {
    bergwork_update::check(&app, &updates, force).await
}

/// "Restart now": quits the way Ctrl+Q does (every window asks about unsaved changes and keeps its documents for the
/// next start); when the last window is gone, `RunEvent::Exit` installs the update and starts the new version. A
/// window that stays open calls the install off (`windows::window_close_cancelled`).
#[cfg(desktop)]
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn update_install(app: AppHandle, updates: State<'_, Updates>, windows: State<'_, Windows>) -> Result<(), String> {
    bergwork_update::arm(&updates)?;
    windows::quit_app(app, windows);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    clipboard_guard::install();
    // Generated once: the frontend is embedded in the binary only one time, for the app and for the MCP mode.
    let context = tauri::generate_context!();
    // `--mcp-stdio` before the single-instance plugin and any window: an assistant's server process must not hand its
    // arguments to a running app (crates/agent-mcp, decision 2026-12-21).
    // `--mcp-install/--mcp-uninstall/--mcp-status`: an agent connects the installed app by itself (crates/agent-mcp/src/cli.rs)
    #[cfg(desktop)]
    if let Some(code) = bergwork_agent_mcp::cli::handle(&context.config().identifier, "bergwork-pdf") {
        std::process::exit(code);
    }
    #[cfg(desktop)]
    if bergwork_agent_mcp::wanted() {
        bergwork_agent_mcp::run(context, bergwork_agent_mcp::Spec {
            name: "bergwork-pdf",
            title: "berg:work PDF",
            page: "mcp/mcp.html",
            manifest: "mcp/tools.json",
            call_timeout: std::time::Duration::from_secs(300),
            start_timeout: std::time::Duration::from_secs(60),
        });
        return;
    }
    #[cfg(target_os = "linux")]
    let program = start_folder::enter();
    let launch = launch_documents(&std::env::args().collect::<Vec<_>>(), None);
    let files = Files::default();
    files.chosen(&launch_paths(&launch));
    let windows = Windows::default();
    windows.queue_for_main(launch);

    let builder = tauri::Builder::default();

    // Must be the first plugin: a second launch hands its documents to the running app and exits.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        let documents = launch_documents(&argv, Some(Path::new(&cwd)));
        if documents.is_empty() {
            windows::focus_last_window(app);
        } else {
            app.state::<Files>().chosen(&launch_paths(&documents));
            windows::open_documents(app, documents);
        }
    }));
    // The command line is read, here and by a second launch: back to where the program finds its parts.
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("start-folder")
            .setup(move |_, _| {
                start_folder::back_to_program(program.as_deref());
                Ok(())
            })
            .build(),
    );
    // Signed updates from updates.bergwork.app (AppImage and Windows installer; see crates/bergwork-update)
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::init());

    builder
        .manage(files)
        .manage(atomic_file::Saves::default())
        .manage(Transfers::default())
        .manage(windows)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(windows::on_window_event)
        .on_page_load(|view, page| {
            // A reloaded page knows nothing of the transfers before.
            if matches!(page.event(), tauri::webview::PageLoadEvent::Started) {
                view.state::<Transfers>().forget(view.window().label());
                #[cfg(target_os = "linux")]
                windows::page_starts(view.app_handle(), view.window().label());
            }
        })
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            #[cfg(desktop)]
            atomic_file::clean_after_crash(&app.path().app_local_data_dir()?.join("pending-saves"));
            #[cfg(desktop)]
            app.manage(Updates::new(data_dir.clone(), "BERGWORK_PDF"));
            #[cfg(target_os = "linux")]
            app.manage(print::Sheets::default());
            // „KI-Assistent verbinden“ (Info menu): this program with --mcp-stdio in the assistants' configuration
            #[cfg(desktop)]
            app.manage(bergwork_agent_mcp::connect::Connector::new("bergwork-pdf"));
            let state_file = data_dir.join("desktop-state.json");
            let granted = app.state::<Windows>().load(state_file);
            app.state::<Files>().allow(&granted);
            #[cfg(target_os = "macos")]
            {
                bergwork_mac::set_menu(app.handle(), "berg:work PDF")?;
                let handle = app.handle().clone();
                if !bergwork_mac::on_quit(move || windows::quit_app(handle.clone(), handle.state())) {
                    eprintln!("[bergwork] Cmd+Q cannot be answered here and ends the app at once");
                }
            }
            #[cfg(desktop)]
            windows::create_window(app.handle(), windows::MAIN_WINDOW, None)?;
            // Android: one full-screen window; the page runs the editor's phone UI (android.rs)
            #[cfg(mobile)]
            tauri::WebviewWindowBuilder::new(app, windows::MAIN_WINDOW, tauri::WebviewUrl::default()).build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(any(target_os = "linux", windows))]
            clipboard_image::clipboard_image,
            read_file,
            file_stamp,
            choose_save_path,
            write_file,
            transfer::begin_transfer,
            transfer::send_block,
            transfer::receive_block,
            transfer::end_transfer,
            transfer::transfer_busy,
            memory::available_memory_bytes,
            #[cfg(target_os = "macos")]
            print_mac::print_pdf,
            #[cfg(target_os = "linux")]
            print::print_sheet,
            #[cfg(target_os = "linux")]
            print::print_sheets,
            #[cfg(target_os = "linux")]
            print::print_discard,
            windows::take_launch_files,
            windows::take_restore_scan,
            windows::choose_open_paths,
            windows::open_window,
            windows::window_documents,
            windows::recent_files,
            windows::open_recent,
            windows::window_close_answered,
            windows::window_close_cancelled,
            windows::window_close_confirmed,
            windows::quit_app,
            #[cfg(desktop)]
            bergwork_agent_mcp::connect::agent_targets,
            #[cfg(desktop)]
            bergwork_agent_mcp::connect::agent_connect,
            #[cfg(desktop)]
            bergwork_agent_mcp::connect::agent_disconnect,
            #[cfg(desktop)]
            update_status,
            #[cfg(desktop)]
            update_check,
            #[cfg(desktop)]
            update_install,
            #[cfg(target_os = "android")]
            android::android_take_incoming,
            #[cfg(target_os = "android")]
            android::android_save,
            #[cfg(target_os = "android")]
            android::android_share,
            #[cfg(target_os = "android")]
            android::android_print,
        ])
        .build(context)
        .expect("berg:work PDF failed to start")
        .run(|_app, _event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::Exit = _event {
                bergwork_update::install_on_exit(_app, &_app.state::<Updates>());
            }
            // Double-click in Finder, "Open with", a file dropped on the Dock icon; before the first page is there too
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &_event {
                let documents: Vec<Launch> = bergwork_mac::opened_files(urls).iter().filter_map(|path| normal_path(path)).map(|path| (path, None)).collect();
                if !documents.is_empty() {
                    _app.state::<Files>().chosen(&launch_paths(&documents));
                    windows::open_documents(_app, documents);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use atomic_file::replace_file;

    #[cfg(unix)]
    #[test]
    fn save_as_uses_the_open_path_before_and_after_creation() {
        let directory = tempfile::tempdir().unwrap();
        let alias = directory.path().join("alias");
        std::os::unix::fs::symlink(directory.path(), &alias).unwrap();
        let target = directory.path().join("file.pdf");
        let chosen = save_destination(&alias.join("file.pdf")).unwrap();
        std::fs::write(&target, b"example").unwrap();
        assert_eq!(Some(chosen.clone()), normal_path(&target));
        assert_eq!(save_destination(&alias.join("file.pdf")).unwrap(), chosen);
        let stamp = current_stamp(&chosen).unwrap();
        let result = write_in_turn(&atomic_file::Saves::default(), &chosen, &b"wrong"[..], directory.path(), stamp, || true);
        assert_eq!(result.unwrap_err(), "target-open");
        assert_eq!(std::fs::read(target).unwrap(), b"example");
    }

    #[test]
    fn decodes_uri_components() {
        assert_eq!(percent_decode("%2Fhome%2Fa%20b%C3%A4.pdf").unwrap(), "/home/a bä.pdf");
        assert!(percent_decode("%2").is_err());
    }

    #[test]
    fn replaces_a_file_and_keeps_its_permissions() {
        let directory = std::env::temp_dir().join(format!("bergwork-write-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("a.pdf");
        std::fs::write(&file, b"old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        }
        replace_file(&file, b"new contents", &directory.join("receipts")).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"new contents");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o640);
        }
        assert_eq!(std::fs::read_dir(&directory).unwrap().flatten().filter(|entry| entry.path().is_file()).count(), 1, "no temporary file stays behind");
        assert_eq!(stamp_of(&file).unwrap().size, 12);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_new_file_cannot_replace_one_created_after_the_stamp_check() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("a.pdf");
        let receipts = directory.path().join("receipts");
        let expected = current_stamp(&file).unwrap();
        assert!(expected.is_none());
        std::fs::write(&file, b"other").unwrap();
        let error = publish_checked(&file, &b"mine"[..], &receipts, expected.is_some()).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&file).unwrap(), b"other");
        let fresh = directory.path().join("fresh.pdf");
        write_in_turn(&atomic_file::Saves::default(), &fresh, &b"mine"[..], &receipts, None, || false).unwrap();
        assert_eq!(std::fs::read(&fresh).unwrap(), b"mine");
    }

    #[test]
    fn a_second_save_cannot_replace_the_first_on_stale_permission() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("a.pdf");
        let receipts = directory.path().join("receipts");
        let saves = atomic_file::Saves::default();
        std::fs::write(&file, b"old").unwrap();
        let stale = current_stamp(&file).unwrap();
        let first = write_in_turn(&saves, &file, &b"first"[..], &receipts, stale.clone(), || false).unwrap();
        for expected in [stale, None] {
            let result = write_in_turn(&saves, &file, &b"second"[..], &receipts, expected, || false);
            assert_eq!(result.unwrap_err(), "target-changed");
            assert_eq!(std::fs::read(&file).unwrap(), b"first");
        }
        write_in_turn(&saves, &file, &b"second"[..], &receipts, first, || false).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"second");
    }

    /// More than one block, then the page's contents break off.
    struct Interrupted(usize);

    impl Read for Interrupted {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if self.0 == 0 {
                return Err(std::io::Error::other("gone"));
            }
            let length = buffer.len().min(self.0);
            buffer[..length].fill(1);
            self.0 -= length;
            Ok(length)
        }
    }

    #[test]
    fn a_save_that_breaks_off_leaves_the_file_and_the_folder_as_they_were() {
        let directory = tempfile::tempdir().unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let file = directory.path().join("a.pdf");
        for existing in [None, Some(b"old")] {
            if let Some(old) = existing {
                std::fs::write(&file, old).unwrap();
            }
            let stamp = current_stamp(&file).unwrap();
            let contents = Interrupted(transfer::BLOCK + 9);
            let result = write_in_turn(&atomic_file::Saves::default(), &file, contents, receipts.path(), stamp.clone(), || false);
            assert_eq!(result.unwrap_err(), "gone");
            assert_eq!(current_stamp(&file).unwrap(), stamp);
            assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), usize::from(existing.is_some()));
            assert_eq!(std::fs::read_dir(receipts.path()).unwrap().count(), 0);
        }
    }

    #[test]
    fn of_two_saves_at_once_one_is_whole_and_the_other_asks() {
        let directory = tempfile::tempdir().unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let file = directory.path().join("a.pdf");
        std::fs::write(&file, b"old").unwrap();
        let stamp = current_stamp(&file).unwrap();
        let saves = atomic_file::Saves::default();
        let large = |byte: u8| vec![byte; transfer::BLOCK * 2 + 3];
        let results = std::thread::scope(|scope| {
            [1, 2]
                .map(|byte| {
                    let (saves, file, receipts, stamp) = (&saves, &file, receipts.path(), stamp.clone());
                    scope.spawn(move || write_in_turn(saves, file, &large(byte)[..], receipts, stamp, || false))
                })
                .map(|save| save.join().unwrap())
        });
        let first = results.iter().position(Result::is_ok).unwrap();
        assert_eq!(results[1 - first].as_ref().unwrap_err(), "target-changed");
        assert!(std::fs::read(&file).unwrap() == large(if first == 0 { 1 } else { 2 }));
    }

    #[test]
    fn a_different_length_after_publication_is_not_our_stamp() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("a.pdf");
        std::fs::write(&file, b"external NEW").unwrap();
        assert_eq!(published_stamp(&file, 5), None);
        assert_eq!(published_stamp(&file, 12), Some(stamp_of(&file).unwrap()));
    }

    #[test]
    fn a_failed_write_leaves_the_target_alone() {
        let missing = std::env::temp_dir().join("bergwork-no-such-directory").join("a.pdf");
        assert!(replace_file(&missing, b"x", &missing).is_err());
    }

    #[test]
    fn keeps_only_existing_files() {
        let dir = std::env::temp_dir();
        let file = dir.join("bergwork-arg-test.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        let args = vec![
            "bergwork-pdf".to_string(),
            "--flag".to_string(),
            file.to_string_lossy().into_owned(),
            "/does/not/exist.pdf".to_string(),
        ];
        let documents = launch_documents(&args, None);
        assert_eq!(documents, vec![(file.canonicalize().unwrap(), None)]);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn reads_the_page_to_open() {
        let dir = std::env::temp_dir();
        let first = dir.join("bergwork-page-a.pdf");
        let second = dir.join("bergwork-page-b.pdf");
        std::fs::write(&first, b"%PDF").unwrap();
        std::fs::write(&second, b"%PDF").unwrap();
        let name = |path: &PathBuf| path.to_string_lossy().into_owned();
        let launch = |args: &[String]| {
            launch_documents(&[vec!["bergwork-pdf".to_string()], args.to_vec()].concat(), None)
        };
        let a = first.canonicalize().unwrap();
        let b = second.canonicalize().unwrap();
        assert_eq!(launch(&["--page".into(), "4".into(), name(&first)]), vec![(a.clone(), Some(4))]);
        assert_eq!(launch(&[name(&first), "--page=2".into()]), vec![(a.clone(), Some(2))]);
        assert_eq!(launch(&[format!("{}#page=7", name(&first)), name(&second)]), vec![(a.clone(), Some(7)), (b.clone(), None)]);
        assert_eq!(launch(&["--page".into(), "0".into(), name(&first)]), vec![(a, None)]);
        assert_eq!(launch(&[format!("{}#page=3", name(&dir.join("missing.pdf")))]), vec![]);
        std::fs::remove_file(first).unwrap();
        std::fs::remove_file(second).unwrap();
    }
}
