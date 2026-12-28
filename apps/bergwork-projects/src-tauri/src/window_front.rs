//! Hauptfenster nach vorn holen: nach der Rückkehr aus dem Browser (Anmeldung, Zustimmung) und beim zweiten Start.
//!
//! Windows lässt einen Prozess, der gerade nicht vorne ist, oft nicht in den Vordergrund (die Taskleiste blinkt nur).
//! tao versucht in `set_focus` schon `SetForegroundWindow` samt dem üblichen Alt-Tasten-Trick. Zusätzlich hier kurz
//! „immer oben“ (HWND_TOPMOST → HWND_NOTOPMOST): Das Fenster liegt danach über dem Browser, auch wenn Windows den Fokus
//! verweigert. Kommt der Fokus trotzdem nicht an, macht die Taskleiste auf die App aufmerksam.
//! Linux/macOS: nur wiederherstellen, zeigen, fokussieren – „immer oben“ bleibt dort unberührt.
//!
//! Knopf „Zurück zu berg:work“ auf der Endseite im Browser (auth/redirect.rs): Der Browser startet die App über ihr
//! URL-Schema ein zweites Mal. Dieser zweite Prozess darf nach vorn (der Browser war vorne, der Klick war echt), die
//! laufende App nicht. [`lend_foreground`] gibt das Recht weiter, bevor die Einzelinstanz an die laufende App übergibt.

use std::time::Duration;

use tauri::{AppHandle, Manager, UserAttentionType};

/// Zeit, bis das Fokus-Ereignis angekommen sein sollte
const FOCUS_SETTLE: Duration = Duration::from_millis(400);

pub fn bring_to_front(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // Die Aufrufe laufen der Reihe nach im Ereignis-Thread: erst wiederherstellen, dann fokussieren
    let _ = window.unminimize();
    let _ = window.show();
    #[cfg(windows)]
    let pinned = window.is_always_on_top().unwrap_or(false);
    #[cfg(windows)]
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    #[cfg(windows)]
    if !pinned {
        let _ = window.set_always_on_top(false);
    }
    std::thread::spawn(move || {
        std::thread::sleep(FOCUS_SETTLE);
        if !window.is_focused().unwrap_or(true) {
            let _ = window.request_user_attention(Some(UserAttentionType::Informational));
        }
    });
}

/// Gestartet über ein URL-Schema der App (`bergwork-projects://…` der Anmelde-Endseite oder ein Objektlink
/// `bergwork://o/…`, src/links.rs)?
#[cfg_attr(not(windows), allow(dead_code))]
pub fn started_by_link(args: &[String]) -> bool {
    let auth = crate::auth::APP_LINK.split_once("://").map_or("", |(s, _)| s);
    let has_scheme = |a: &str, scheme: &str| a.get(..scheme.len()).is_some_and(|p| p.eq_ignore_ascii_case(scheme)) && a[scheme.len()..].starts_with(':');
    args.iter().skip(1).any(|a| has_scheme(a, auth) || crate::links::is_object_link(a))
}

/// Windows: beim Start über das URL-Schema darf danach jeder Prozess einmal nach vorn, also auch die laufende App,
/// an die die Einzelinstanz gleich übergibt (`AllowSetForegroundWindow`). Sonst nichts.
#[cfg(windows)]
pub fn lend_foreground(args: &[String]) {
    use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
    if started_by_link(args) {
        // SAFETY: reiner Systemaufruf ohne Zeiger
        let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

#[cfg(test)]
mod tests {
    use super::started_by_link;

    #[test]
    fn link_start_is_recognised() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(started_by_link(&args(&["C:\\x\\bergwork-projects.exe", "bergwork-projects://open"])));
        assert!(started_by_link(&args(&["app", "BERGWORK-PROJECTS://open/"])));
        assert!(!started_by_link(&args(&["bergwork-projects://open"])), "nur Argumente, nicht der Programmpfad");
        assert!(!started_by_link(&args(&["app"])));
        assert!(!started_by_link(&args(&["app", "--hidden"])));
        assert!(!started_by_link(&args(&["app", "bergwork-projectsx://open"])));
        assert!(started_by_link(&args(&["app", "bergwork://o/task?g=abc"])), "Objektlink aus Teams/Outlook");
        assert!(!started_by_link(&args(&["app", "bergwork://project/p1"])), "nur Objektlinks");
        assert!(!started_by_link(&args(&["app", "C:\\Ablage\\Übergabe.pdf", "ä"])), "Umlaute an der Schnittstelle");
    }
}
