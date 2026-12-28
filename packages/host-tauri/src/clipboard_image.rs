// WebKitGTK before 2.54 omits a copied PNG from the paste event's files.
// Ask the selection owner asynchronously. Never decode untrusted pixels on GTK's UI thread.
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn clipboard_image(window: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    use gtk::gdk::{Atom, SELECTION_CLIPBOARD};
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let view = window.clone();
    window.run_on_main_thread(move || {
        if !view.is_focused().unwrap_or(false) {
            return;
        }
        gtk::Clipboard::get(&SELECTION_CLIPBOARD).request_contents(&Atom::intern("image/png"), move |_, data| {
            // GTK returns -1 for no owner. gtk-rs casts that to usize inside data().
            if (8..=128 * 1024 * 1024).contains(&data.length()) && data.format() == 8 {
                let bytes = data.data();
                if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                    let _ = tx.try_send(bytes);
                }
            }
        });
    }).map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(rx.recv().await.unwrap_or_default()))
}

#[cfg(any(windows, test))]
#[path = "clipboard_windows.rs"]
mod clipboard_windows;

#[cfg(windows)]
#[tauri::command]
pub async fn clipboard_image(window: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    let image = tauri::async_runtime::spawn_blocking(move || {
        clipboard_windows::read(window.hwnd().ok()?.0)
    }).await.map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(image.unwrap_or_default()))
}
