//! The Android app (docs/bergwork/ANDROID.md): the page runs the editor's phone UI like the web app; files go through
//! `gen/android/…/DocumentsPlugin.kt` – "Open with" / "Share to" (`android_take_incoming`), "Save as" in Android's
//! document dialog and "Save" back to the chosen document (`android_save`), Android's share menu (`android_share`) and
//! Android's print dialog with the finished PDF (`android_print`; the web view's `window.print()` does nothing).
//! The page side is `web/src/android-files.ts`. Documents cross in blocks of at most 1 MiB (`transfer.rs`): one message with
//! a whole PDF as Base64 needed strings of several times its size (Java heap of a phone: about 192 to 512 MB).
//! Rust hands Kotlin a file in the app's cache instead of the bytes (`file`), and offers incoming documents the same way.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::ipc::Request;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use crate::transfer::{self, header, Transfers};

pub struct Documents<R: Runtime>(PluginHandle<R>);

/// Registers the Kotlin plugin; its handle is managed as [`Documents`].
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("bergwork-documents")
        .setup(|app, api| {
            let handle = api.register_android_plugin("app.bergwork.pdf", "DocumentsPlugin")?;
            app.manage(Documents(handle));
            Ok(())
        })
        .build()
}

#[derive(Debug, Deserialize, Serialize)]
pub struct SaveRequest {
    pub name: String,
    pub mime: String,
    /// A document chosen before ("Save" without the dialog)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    /// Opaque version of the last successful write, scoped to this handle.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
    /// The contents as a file in the app's cache, set here (the page sends them in blocks).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
}

/// Deliver one incoming document at a time until the page confirms receipt. Kotlin keeps each in a file; the page fetches
/// it in blocks (`transfer`, `receive_block`).
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn android_take_incoming(
    window: WebviewWindow,
    documents: State<'_, Documents<tauri::Wry>>,
    transfers: State<'_, Transfers>,
    acknowledged: Vec<String>,
    pending: Vec<String>,
) -> Result<Value, String> {
    let args = serde_json::json!({ "acknowledged": acknowledged, "pending": pending });
    let mut answer = documents.0.run_mobile_plugin::<Value>("takeIncoming", args).map_err(|e| e.to_string())?;
    if let Some(files) = answer.get_mut("files").and_then(Value::as_array_mut) {
        for item in files {
            let Some(path) = item.get("path").and_then(Value::as_str).map(str::to_owned) else { continue };
            if let Ok(file) = std::fs::File::open(&path) {
                item["transfer"] = Value::from(transfers.offer(window.label(), file));
            }
            if let Some(object) = item.as_object_mut() {
                object.remove("path");
            }
        }
    }
    Ok(answer)
}

/// Runs a Kotlin command with what the page sent before (header `x-bergwork-transfer`); the request itself (name, mime, uri,
/// stamp) comes as JSON in the header `x-bergwork-android`.
fn with_sent(
    app: &AppHandle,
    window: &WebviewWindow,
    request: &Request<'_>,
    transfers: &Transfers,
    documents: &Documents<tauri::Wry>,
    command: impl FnOnce(&SaveRequest) -> &'static str,
) -> Result<Value, String> {
    let mut save: SaveRequest =
        serde_json::from_str(header(request, "x-bergwork-android")?).map_err(|error| error.to_string())?;
    let sent = header(request, "x-bergwork-transfer")?;
    let directory = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("transfer");
    let name = command(&save);
    transfer::contents_as_file(transfers, window.label(), sent, &directory, |path| {
        save.file = Some(path.to_string_lossy().into_owned());
        documents.0.run_mobile_plugin::<Value>(name, &save).map_err(|e| e.to_string())
    })
    .map_err(|error| error.to_string())?
}

/// With `uri`: writes the document there. Without: Android's "Save as" dialog, then writes; `{ uri, name }`.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn android_save(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
    transfers: State<'_, Transfers>,
    documents: State<'_, Documents<tauri::Wry>>,
) -> Result<Value, String> {
    with_sent(&app, &window, &request, &transfers, &documents, |save| if save.uri.is_some() { "write" } else { "saveAs" })
}

/// Android's share menu with the document.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn android_share(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
    transfers: State<'_, Transfers>,
    documents: State<'_, Documents<tauri::Wry>>,
) -> Result<Value, String> {
    with_sent(&app, &window, &request, &transfers, &documents, |_| "share")
}

/// Android's print dialog with the finished PDF (`PrintManager`); answers once the dialog is open.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn android_print(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
    transfers: State<'_, Transfers>,
    documents: State<'_, Documents<tauri::Wry>>,
) -> Result<Value, String> {
    with_sent(&app, &window, &request, &transfers, &documents, |_| "print")
}
