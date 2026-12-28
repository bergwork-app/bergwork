use std::sync::Mutex;
use std::{
    env,
    fs::OpenOptions,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    webview::WebviewWindowBuilder,
    AppHandle, Emitter, Manager, WebviewUrl,
};

#[path = "../../../../packages/host-tauri/src/atomic_file.rs"]
pub mod atomic_file;
mod clipboard;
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
#[path = "../../../../packages/host-tauri/src/start_folder.rs"]
mod start_folder;
mod host;
mod legacy;
mod project_files;
mod raw_codec;
mod screen_color;
mod scratch;
mod save;

#[cfg(feature = "measurement")]
#[tauri::command]
fn write_matrix_result(result: String) -> Result<(), String> {
    let path = env::var_os("FERNWORK_MATRIX_RESULT")
        .map(PathBuf::from)
        .ok_or_else(|| "FERNWORK_MATRIX_RESULT is not set".to_string())?;
    std::fs::write(path, result).map_err(|error| error.to_string())
}

#[tauri::command]
fn a4d_write_progress(progress: String) -> Result<(), String> {
    let Some(path) = env::var_os("FERNWORK_A4D_PROGRESS").map(PathBuf::from) else {
        return Ok(());
    };
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    writeln!(file, "{progress}").map_err(|error| error.to_string())
}

#[tauri::command]
fn a4c_archive_path() -> Result<String, String> {
    env::var("FERNWORK_A4C_ARCHIVE").map_err(|_| "FERNWORK_A4C_ARCHIVE is not set".to_string())
}

/// Where the page's next file dialog starts: the first usable of the `wanted` folders, else the user's documents.
/// `None` outside Linux, where the system remembers the folder itself.
#[tauri::command]
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
async fn start_folder(app: AppHandle, wanted: Vec<PathBuf>, writing: bool) -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    return Some(dialog_folder::dialog_folder(&app, wanted, writing));
    #[cfg(not(target_os = "linux"))]
    None
}

// Off the UI thread, including sync and rename on a network drive.
#[tauri::command]
async fn begin_save(window: tauri::Window, path: PathBuf, overwrite: bool) -> Result<u32, String> {
    // A queued writer must not occupy the executor needed by the previous writer's finish/abort.
    let saves = window.state::<save::Windows>().for_window(window.label());
    tauri::async_runtime::spawn_blocking(move || saves.begin(&path, overwrite))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn save_file_chunk(window: tauri::Window, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Expected binary save data.".into());
    };
    let (id, bytes) = body.split_first_chunk::<4>().ok_or("Missing save id.")?;
    window.state::<save::Windows>().for_window(window.label())
        .write(u32::from_le_bytes(*id), bytes).map_err(|error| error.to_string())
}

#[tauri::command]
async fn staged_size(window: tauri::Window, id: u32) -> Result<u64, String> {
    let saves = window.state::<save::Windows>().for_window(window.label());
    tauri::async_runtime::spawn_blocking(move || saves.staged_size(id))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn read_staged_chunk(window: tauri::Window, id: u32, offset: u64, length: usize) -> Result<Response, String> {
    window.state::<save::Windows>().for_window(window.label())
        .read_staged(id, offset, length).map(Response::new).map_err(|error| error.to_string())
}

#[tauri::command]
async fn finish_save(window: tauri::Window, id: u32) -> Result<(), String> {
    let saves = window.state::<save::Windows>().for_window(window.label());
    tauri::async_runtime::spawn_blocking(move || saves.finish(id))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
fn abort_save(window: tauri::Window, id: u32) -> Result<(), String> {
    window.state::<save::Windows>().for_window(window.label()).abort(id).map_err(|error| error.to_string())
}

#[tauri::command]
fn file_size(path: String) -> Result<u64, String> {
    std::fs::metadata(path)
        .map(|value| value.len())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn read_file_chunk(path: String, offset: u64, length: usize) -> Result<Response, String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|error| error.to_string())?;
    let mut bytes = vec![0; length.min(4 * 1024 * 1024)];
    let read = file.read(&mut bytes).map_err(|error| error.to_string())?;
    bytes.truncate(read);
    Ok(Response::new(bytes))
}

fn editor_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let new = MenuItemBuilder::with_id("new-project", "New Project")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let close = MenuItemBuilder::with_id("close-project", "Close Project")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit berg:work Image")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&new)
        .item(&close)
        .separator()
        .item(&quit)
        .build()?;
    MenuBuilder::new(app).item(&file).build()
}

fn emit_shortcut(app: &AppHandle, event: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit(event, ());
    }
}

/// Chromium switches for the WebView2 runtime: keep Tauri's defaults and switch off every background service that
/// talks to the network on its own (SmartScreen, component updates, safe-browsing/phishing checks, translation,
/// domain reliability, sync, pings, optimization hints).
const WEBVIEW2_ARGS: &str = concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,msEdgeTranslate,msImplicitSignin,",
    "OptimizationHints,OptimizationHintsFetching,AutofillServerCommunication,MediaRouter,InterestFeedContentSuggestions ",
    "--disable-background-networking --disable-component-update --disable-client-side-phishing-detection ",
    "--disable-domain-reliability --disable-sync --no-pings --disable-default-apps --no-first-run"
);

/// Update state for the notice: supported here, channel, version, a downloaded update, the notice after one.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn update_status(app: AppHandle, updates: tauri::State<'_, bergwork_update::Updates>) -> bergwork_update::UpdateStatus {
    bergwork_update::status(&app, &updates)
}

/// Looks for a newer version and downloads it (crates/bergwork-update).
#[tauri::command]
async fn update_check(
    app: AppHandle,
    updates: tauri::State<'_, bergwork_update::Updates>,
    force: bool,
) -> Result<Option<bergwork_update::UpdateInfo>, String> {
    bergwork_update::check(&app, &updates, force).await
}

/// "Restart now" (all editor windows have confirmed they are safe): back up, install, start the new version.
/// Windows: starting the installer can wait for a virus scanner; on the main thread the window could not even say so.
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
#[allow(clippy::needless_pass_by_value)]
fn update_install(app: AppHandle, updates: tauri::State<'_, bergwork_update::Updates>) -> Result<(), String> {
    bergwork_update::install(&app, &updates)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    clipboard_guard::install();
    // Generated once: the frontend is embedded only one time, for the app and for the MCP mode.
    let context = tauri::generate_context!();
    // `--mcp-stdio` before the single-instance plugin and any window (crates/agent-mcp, decision 2026-12-21). It reads
    // no app data, so the folder takeover (legacy::migrate) in setup() still runs before any file access of the app.
    // `--mcp-install/--mcp-uninstall/--mcp-status`: an agent connects the installed app by itself (crates/agent-mcp/src/cli.rs)
    if let Some(code) = bergwork_agent_mcp::cli::handle(&context.config().identifier, "bergwork-image") {
        std::process::exit(code);
    }
    if bergwork_agent_mcp::wanted() {
        bergwork_agent_mcp::run(context, bergwork_agent_mcp::Spec {
            name: "bergwork-image",
            title: "berg:work Image",
            page: "mcp.html",
            manifest: "mcp/tools.json",
            call_timeout: std::time::Duration::from_secs(300),
            start_timeout: std::time::Duration::from_secs(60),
        });
        return;
    }
    // Release-build smoke mode logs native discovery before WebKit starts, so it also diagnoses a failed webview.
    if env::var_os("FERNWORK_HOST_SMOKE").is_some() {
        let _ = host::list_system_fonts();
        let _ = host::display_icc_profile();
    }

    #[cfg(target_os = "linux")]
    let program = start_folder::enter();
    let builder = tauri::Builder::default()
        .manage(project_files::Owners::default())
        .manage(host::StartupFiles(Mutex::new(Some(host::file_references(
            env::args().skip(1),
            &env::current_dir().unwrap_or_default(),
        )))))
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let files = host::file_references(argv.into_iter().skip(1), Path::new(&cwd));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if files.is_empty() {
                return;
            }
            let startup = app.state::<host::StartupFiles>();
            if let Some(pending) = startup.0.lock().expect("startup file lock poisoned").as_mut() {
                pending.extend(files);
                return;
            }
            host::allow_opened_files(app, &files);
            let _ = app.emit_to("main", "fernwork-open-files", files);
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
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // Signed updates from updates.bergwork.app (AppImage and Windows installer; crates/bergwork-update)
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Help › licence, terms, privacy, legal notice and the enterprise email: in the system browser or mail program.
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            #[cfg(feature = "measurement")]
            write_matrix_result,
            a4d_write_progress,
            host::list_system_fonts,
            host::load_system_font,
            project_files::project_file_state,
            project_files::claim_project,
            project_files::release_project,
            host::recent_files,
            host::record_recent_file,
            host::startup_files,
            start_folder,
            clipboard::clipboard_change_count,
            #[cfg(any(target_os = "linux", windows))]
            clipboard_image::clipboard_image,
            host::run_compute_job,
            raw_codec::decode_raw_binary,
            host::available_memory_bytes,
            host::read_cached_model,
            host::begin_model_save,
            raw_codec::raw_codec_available,
            host::display_icc_profile,
            host::list_output_profiles,
            screen_color::pick_screen_color,
            screen_color::screen_color_support,
            a4c_archive_path,
            begin_save,
            save_file_chunk,
            staged_size,
            read_staged_chunk,
            finish_save,
            abort_save,
            file_size,
            read_file_chunk,
            scratch::scratch_write,
            scratch::scratch_read,
            scratch::scratch_remove,
            scratch::scratch_list,
            scratch::scratch_publish,
            scratch::scratch_flush,
            update_status,
            update_check,
            update_install,
            bergwork_agent_mcp::connect::agent_targets,
            bergwork_agent_mcp::connect::agent_connect,
            bergwork_agent_mcp::connect::agent_disconnect,
        ])
        .setup(|app| {
            #[cfg(target_os = "linux")]
            clipboard::watch_owner();
            // New identifier (app.bergwork.image): take over a test installation's folders before anything opens them
            legacy::migrate(app.handle());
            app.manage(bergwork_update::Updates::new(app.path().app_data_dir()?, "BERGWORK_IMAGE"));
            // Help › Connect AI assistant: this program with --mcp-stdio in the assistants' configuration
            app.manage(bergwork_agent_mcp::connect::Connector::new("bergwork-image"));
            app.manage(save::Windows::new(app.path().app_local_data_dir()?.join("pending-saves")));
            let scratch_path = app.path().app_cache_dir()?.join("scratch");
            app.manage(scratch::ScratchManager::open(scratch_path).map_err(std::io::Error::other)?);
            let measuring = cfg!(feature = "measurement") && env::var_os("FERNWORK_WEBVIEW_MATRIX").is_some();
            let measuring_a4c = cfg!(feature = "measurement") && env::var_os("FERNWORK_A4C_ACCEPTANCE").is_some();
            let url = if measuring {
                WebviewUrl::App("index.html?webview-matrix=1".into())
            } else if measuring_a4c {
                WebviewUrl::App("index.html?a4c-acceptance=1".into())
            } else {
                WebviewUrl::App("index.html".into())
            };
            let mut window = WebviewWindowBuilder::new(app, "main", url)
                .title(if measuring_a4c {
                    "Fernwork A4c Acceptance"
                } else if measuring {
                    "Fernwork WebView Matrix"
                } else {
                    "berg:work Image"
                })
                .inner_size(1440.0, 900.0)
                // Offline and without telemetry (PRODUCT-PLAN P1/P9/E6, finding M8): WebView2 must not phone home.
                // These replace Tauri's defaults, which are kept in the first --disable-features list. No effect
                // outside Windows.
                .additional_browser_args(WEBVIEW2_ARGS);
            // One menu, one way (PRODUCT-PLAN P4): the editor draws its own menu bar inside the window. Only macOS gets
            // the native menu, because there it is the global menu bar at the top of the screen.
            if !measuring && !measuring_a4c && cfg!(target_os = "macos") {
                window = window.menu(editor_menu(app.handle())?);
            }
            let _window = window.build()?;
            Ok(())
        })
        .on_page_load(|view, page| {
            if matches!(page.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(saves) = view.try_state::<save::Windows>() {
                    saves.detach(view.window().label());
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(saves) = window.try_state::<save::Windows>() {
                    saves.detach(window.label());
                }
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "new-project" => emit_shortcut(app, "fernwork-menu-new"),
            "close-project" => emit_shortcut(app, "fernwork-menu-close"),
            "quit" => request_close_all(app),
            _ => {}
        })
        .build(context)
        .expect("berg:work Image failed to start")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                // A user quit must go through each window's normal close handler.
                // The updater has already checked all windows before restarting.
                if code != Some(tauri::RESTART_EXIT_CODE) && !app.webview_windows().is_empty() {
                    api.prevent_exit();
                    request_close_all(app);
                }
            }
        });
}

fn request_close_all(app: &AppHandle) {
    for window in app.webview_windows().values() {
        let _ = window.close();
    }
}
