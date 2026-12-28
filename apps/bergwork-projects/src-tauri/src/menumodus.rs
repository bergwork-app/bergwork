//! Alt allein schickt das App-Fenster nicht in den Menümodus von Windows (#303).
//!
//! Ein einzelner Alt-Druck (losgelassen ohne weitere Taste) lässt `DefWindowProc` dem obersten Fenster
//! `WM_SYSCOMMAND`/`SC_KEYMENU` schicken; das Fenster geht dann in die modale Menüschleife, obwohl es kein Menü hat.
//! Solange sie läuft, stehen WebView2 und ihr Protokoll still (CDP antwortet nicht, `app.log` schweigt), bis ein Klick
//! sie beendet – ein aus dem Explorer gezogener Ordner ging dabei ohne Meldung verloren (Windows-Prüfung 03.12.2026,
//! 0.1.65 und 0.1.66). Alt kommt nicht nur vom Nutzer: tao drückt es selbst per `SendInput`, wenn `set_focus` das
//! Fenster nicht in den Vordergrund holen darf (`force_window_active`, tao 0.37), z. B. beim Nachvornholen nach der
//! Anmeldung oder aus dem Infobereich (window_front.rs).
//!
//! Das Fenster hat keine Menüleiste, also geht nichts verloren. Alt+Leertaste (Systemmenü) und Tastenkürzel mit Alt in
//! der Oberfläche bleiben, weil dort `lParam` das Zeichen trägt bzw. die WebView die Taste selbst behandelt.

/// `WM_SYSCOMMAND`
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
pub const WM_SYSCOMMAND: u32 = 0x0112;
/// `SC_KEYMENU`: Menü per Tastatur
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
pub const SC_KEYMENU: usize = 0xF100;

/// Nachricht verschlucken? Nur `SC_KEYMENU` ohne Zeichen (Alt allein). Die unteren vier Bits von `wParam` gehören dem
/// System (Doku zu `WM_SYSCOMMAND`).
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
pub fn swallow(msg: u32, wparam: usize, lparam: isize) -> bool {
    msg == WM_SYSCOMMAND && (wparam & 0xFFF0) == SC_KEYMENU && lparam == 0
}

/// Am obersten Fenster einhängen (Hauptfenster und Projektfenster)
#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};

    unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
        if swallow(msg, wparam.0, lparam.0) {
            crate::applog::write("info", "[fenster] Alt allein: Menümodus verhindert");
            return LRESULT(0);
        }
        // SAFETY: Weitergabe an die nächste Fensterprozedur der Kette, gleiche Argumente
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    let raw = match window.hwnd() {
        Ok(h) => h.0 as isize,
        Err(e) => {
            crate::applog::write("warn", &format!("[fenster] Menümodus-Schutz ohne Fenster: {e}"));
            return;
        }
    };
    let label = window.label().to_string();
    // Unterklasse nur im Thread, dem das Fenster gehört
    let result = window.run_on_main_thread(move || {
        // SAFETY: eigenes, lebendes Fenster dieses Prozesses; `proc` bleibt für die Laufzeit gültig (statische Funktion)
        let ok = unsafe { SetWindowSubclass(HWND(raw as *mut core::ffi::c_void), Some(proc), 0x303, 0) }.as_bool();
        if !ok {
            crate::applog::write("warn", &format!("[fenster] Menümodus-Schutz nicht eingehängt ({label})"));
        }
    });
    if let Err(e) = result {
        crate::applog::write("warn", &format!("[fenster] Menümodus-Schutz: {e}"));
    }
}

#[cfg(not(windows))]
pub fn install(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swallows_only_alt_alone() {
        // Alt allein: SC_KEYMENU, lParam 0 – auch mit gesetzten Systembits
        assert!(swallow(WM_SYSCOMMAND, SC_KEYMENU, 0));
        assert!(swallow(WM_SYSCOMMAND, SC_KEYMENU | 0x3, 0));
        // Alt+Leertaste (Systemmenü) und Alt+Buchstabe bleiben
        assert!(!swallow(WM_SYSCOMMAND, SC_KEYMENU, i32::from(b' ') as isize));
        assert!(!swallow(WM_SYSCOMMAND, SC_KEYMENU, i32::from(b'f') as isize));
        // andere Systembefehle (Schließen, Minimieren, Mausmenü) und andere Nachrichten bleiben
        assert!(!swallow(WM_SYSCOMMAND, 0xF060, 0));
        assert!(!swallow(WM_SYSCOMMAND, 0xF020, 0));
        assert!(!swallow(WM_SYSCOMMAND, 0xF090, 0));
        assert!(!swallow(0x0105, SC_KEYMENU, 0));
    }
}
