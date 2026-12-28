//! Dateien aus berg:work hinausziehen (Explorer, Desktop, Outlook, USB-Stick): echtes Ziehen des Betriebssystems mit
//! den Dateien der Auswahl, wie aus dem Explorer selbst.
//!
//! Windows: Shell-Datenobjekt aus den Pfaden (`SHCreateShellItemArrayFromIDLists` → `BHID_DataObject`, Dateien aus
//! verschiedenen Ordnern gehen zusammen, OneDrive-Platzhalter holt der Explorer beim Ablegen selbst) und
//! `SHDoDragDrop` im UI-Faden, solange die Maustaste noch gedrückt ist. Angeboten wird nur **Kopieren**: Der Explorer
//! verschöbe sonst auf demselben Laufwerk (Projektordner → Desktop) und die Datei wäre aus der Ablage verschwunden.
//! Linux zieht über das Ziehen der Webview (`text/uri-list`, features/files/dragOut.ts), macOS noch nicht.

use std::path::PathBuf;

#[cfg(windows)]
pub fn start(window: &tauri::WebviewWindow, paths: Vec<PathBuf>) -> Result<String, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(win::drag(hwnd, &paths));
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
pub fn start(_window: &tauri::WebviewWindow, _paths: Vec<PathBuf>) -> Result<String, String> {
    Err("unsupported".into())
}

/// Strg C im Dateien-Reiter: dieselben Dateien wie beim Hinausziehen in die Zwischenablage des Betriebssystems, damit
/// Strg V im Explorer, auf dem Desktop oder in Outlook sie einfügt. Wie beim Ziehen nur Kopieren (auch nach Strg X).
#[cfg(windows)]
pub fn copy(window: &tauri::WebviewWindow, paths: Vec<PathBuf>) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(win::copy(&paths));
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
pub fn copy(_window: &tauri::WebviewWindow, _paths: Vec<PathBuf>) -> Result<(), String> {
    Err("unsupported".into())
}

#[cfg(windows)]
mod win {
    use std::path::PathBuf;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{OleFlushClipboard, OleInitialize, OleSetClipboard, DROPEFFECT_COPY, DROPEFFECT_NONE};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{BHID_DataObject, ILCreateFromPathW, ILFree, SHCreateShellItemArrayFromIDLists, SHDoDragDrop};

    /// Shell-Datenobjekt der Dateien (wie der Explorer es beim Ziehen/Kopieren erzeugt) an `use_it` geben
    fn with_data<T>(paths: &[PathBuf], use_it: impl FnOnce(&IDataObject) -> Result<T, String>) -> Result<T, String> {
        // OLE im UI-Faden (Ziehen und Zwischenablage brauchen es; ohne Ziehen-Annahme des Fensters hat es niemand
        // eingerichtet). Mehrfach aufgerufen liefert es S_FALSE, das ist kein Fehler.
        // SAFETY: Aufruf im UI-Faden ohne Reserviert-Zeiger
        let _ = unsafe { OleInitialize(None) };
        let mut pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());
        for p in paths {
            let wide: Vec<u16> = p.as_os_str().to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
            // SAFETY: nullterminierter Pfad; das Ergebnis wird unten mit ILFree freigegeben
            let pidl = unsafe { ILCreateFromPathW(PCWSTR(wide.as_ptr())) };
            if !pidl.is_null() {
                pidls.push(pidl.cast_const());
            }
        }
        let result = (|| {
            if pidls.is_empty() {
                return Err("no files".to_string());
            }
            // SAFETY: gültige, absolute ID-Listen
            let items = unsafe { SHCreateShellItemArrayFromIDLists(&pidls) }.map_err(|e| e.to_string())?;
            // SAFETY: Schnittstelle aus der Shell, Ergebnis-Typ passt zu BHID_DataObject
            let data: IDataObject = unsafe { items.BindToHandler(None, &BHID_DataObject) }.map_err(|e| e.to_string())?;
            use_it(&data)
        })();
        for pidl in pidls {
            // SAFETY: aus ILCreateFromPathW
            unsafe { ILFree(Some(pidl)) };
        }
        result
    }

    pub fn drag(hwnd: isize, paths: &[PathBuf]) -> Result<String, String> {
        // MIME kann erst geladen werden müssen. Loslassen außerhalb der Webview erzeugt dort kein mouseup;
        // verspätetes Vorbereiten darf dann keinen Drag mehr beginnen.
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        // SAFETY: reine Abfrage des aktuellen Tastenstatus auf dem UI-Thread.
        if unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) } >= 0 {
            return Ok("none".into());
        }
        with_data(paths, |data| {
            // Shell-Standard-Ziehquelle (Drag-Bild wie im Explorer); blockiert bis zum Loslassen
            // SAFETY: Fenstergriff des aufrufenden Fensters, gültiges Datenobjekt
            let effect = unsafe { SHDoDragDrop(Some(HWND(hwnd as *mut core::ffi::c_void)), data, None, DROPEFFECT_COPY) }.map_err(|e| e.to_string())?;
            Ok(if effect == DROPEFFECT_NONE { "none".to_string() } else { "copy".to_string() })
        })
    }

    /// In die Zwischenablage; `OleFlushClipboard` legt die Formate (Dateiliste, Shell-IDs) fest ab, damit sie auch
    /// nach dem Schließen der App einfügbar bleiben. Ohne „Preferred DropEffect“ fügt der Explorer als Kopie ein.
    pub fn copy(paths: &[PathBuf]) -> Result<(), String> {
        with_data(paths, |data| {
            // SAFETY: gültiges Datenobjekt, Aufruf im UI-Faden mit eingerichtetem OLE
            unsafe { OleSetClipboard(data) }.map_err(|e| e.to_string())?;
            // SAFETY: wie oben
            unsafe { OleFlushClipboard() }.map_err(|e| e.to_string())
        })
    }
}
