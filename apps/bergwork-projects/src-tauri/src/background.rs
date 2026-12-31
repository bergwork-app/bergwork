//! Hintergrundbetrieb für Automationen (docs/AUTOMATIONEN.md §1e): wie OneDrive.
//!
//! - **Weiterlaufen**: Solange das Frontend `keep` setzt (es gibt eingeschaltete Automationen mit Ereignis/Zeitplan und
//!   die Person hat es nicht ausgeschaltet), schließt das Fenster nicht, sondern versteckt sich; die Seite läuft weiter
//!   (dort laufen die Automationen). Ein Symbol im Infobereich holt das Fenster zurück oder beendet die App.
//!   Das Verstecken selbst macht die Seite nach dem Speichern (`platform/tauri.ts`, `onCloseRequested`).
//! - **Autostart** (#249, Rückmeldung 27.11.2026: Autostart anbieten): bei der Anmeldung mit
//!   `--background` starten – wie Outlook und Teams, unabhängig von Automationen (Abgleich und Benachrichtigungen
//!   laufen). Das Fenster startet minimiert in der Taskleiste, kein großes Fenster mitten auf dem Bildschirm; das
//!   Symbol im Infobereich kommt nur mit dem Weiterlaufen der Automationen. Schalter je Gerät in den persönlichen
//!   Einstellungen, ohne Eingriff an. Windows über `HKCU\…\Run` wie OneDrive (die Deinstallation entfernt den Eintrag,
//!   installer/hooks.nsh), Linux über `~/.config/autostart`. Nie in Entwicklungs- und Testläufen.
//! - Zweiter Start ohne `--background` holt das Fenster nach vorn (single-instance), mit `--background` bleibt es versteckt.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::i18n::tr;

pub const ARG: &str = "--background";
/// Name des Autostart-Eintrags (Windows-Registrierung, Linux-Datei)
const NAME: &str = "berg:work Projects";
/// Beenden aus dem Infobereich: so lange darf die Seite speichern, dann endet die App trotzdem
const QUIT_GRACE: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct Background {
    keep: AtomicBool,
    tray: Mutex<Option<TrayIcon>>,
}

/// Mit `--background` gestartet (Autostart)
pub fn hidden_start(args: &[String]) -> bool {
    args.iter().any(|a| a == ARG)
}

/// Nach dem Einrichten: Fenster zeigen; beim Autostart minimiert in der Taskleiste (das Fenster ist in tauri.conf.json
/// unsichtbar angelegt). Läuft das Weiterlaufen der Automationen, versteckt es sich beim Schließen wie bisher.
pub fn setup(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let args = std::env::args().collect::<Vec<_>>();
    crate::applog::write("info", start_line(&args));
    if hidden_start(&args) {
        show_minimized(&window);
        return;
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// Protokollzeile zum Start (Q 27.11.2026: ein Start über den Autostart war im Protokoll nicht zu erkennen) – ohne Pfade
pub fn start_line(args: &[String]) -> &'static str {
    if hidden_start(args) {
        "[start] Autostart (--background), minimiert"
    } else if args.iter().any(|a| crate::links::notify_id(a).is_some()) {
        "[start] Start über einen Klick auf eine Meldung"
    } else if args.iter().any(|a| a.get(..11).is_some_and(|p| p.eq_ignore_ascii_case("bergwork://"))) {
        "[start] Start über einen berg:work-Link"
    } else {
        "[start] Start von Hand, Fenster vorn"
    }
}

/// Autostart: Taskleisten-Knopf, Fenster minimiert, nicht im Vordergrund. Windows: `minimize()` allein ließ das
/// unsichtbar angelegte Fenster unsichtbar (auf Windows 11 geprüft: minimiert, aber ohne Taskleisten-Knopf) – darum
/// direkt `SW_SHOWMINNOACTIVE` (zeigen, minimiert, ohne Fokus zu nehmen).
fn show_minimized(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWMINNOACTIVE};
        if let Ok(h) = window.hwnd() {
            // SAFETY: Fenstergriff des eigenen, eben angelegten Hauptfensters; ShowWindow ändert nur seinen Zustand
            let _ = unsafe { ShowWindow(HWND(h.0.cast()), SW_SHOWMINNOACTIVE) };
            return;
        }
    }
    let _ = window.show();
    let _ = window.minimize();
}

/// Weiterlaufen beim Schließen? (fragt die Seite nach dem Speichern)
#[tauri::command]
pub fn app_background_keep(state: tauri::State<'_, Background>) -> bool {
    state.keep.load(Ordering::Relaxed)
}

/// Vom Frontend bei jeder Änderung der Automationen bzw. der beiden Schalter
#[tauri::command]
pub fn app_background_set(app: AppHandle, state: tauri::State<'_, Background>, keep: bool, autostart: bool) -> Result<(), String> {
    // Ohne Symbol im Infobereich käme man an das versteckte Fenster nicht mehr heran: dann wie bisher schließen
    let keep = keep && tray_supported();
    state.keep.store(keep, Ordering::Relaxed);
    {
        let mut tray = state.tray.lock().map_err(|e| e.to_string())?;
        if keep && tray.is_none() {
            *tray = Some(build_tray(&app).map_err(|e| e.to_string())?);
        }
        if let Some(icon) = tray.as_ref() {
            let _ = icon.set_visible(keep);
        }
    }
    // Autostart unabhängig vom Weiterlaufen (#249): die App startet minimiert, Abgleich und Benachrichtigungen laufen
    set_autostart(autostart)
}

/// Linux: das Symbol braucht libayatana-appindicator bzw. libappindicator (tray-icon lädt sie erst zur Laufzeit und
/// bricht ohne sie mit einem Panic ab) – vorher selbst nachsehen
#[cfg(target_os = "linux")]
fn tray_supported() -> bool {
    static SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        ["libayatana-appindicator3.so.1", "libappindicator3.so.1", "libayatana-appindicator3.so", "libappindicator3.so"]
            .iter()
            // SAFETY: nur Öffnen und gleich wieder Schließen einer Systembibliothek, dieselbe wie tray-icon sie lädt
            .any(|name| unsafe { libloading::Library::new(name) }.is_ok())
    })
}

#[cfg(not(target_os = "linux"))]
fn tray_supported() -> bool {
    true
}

fn build_tray(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let open = MenuItem::with_id(app, "bw-open", tr("berg:work Projects öffnen", "Open berg:work Projects"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "bw-quit", tr("Beenden (Automationen halten an)", "Quit (automations stop)"), true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut builder = TrayIconBuilder::with_id("bergwork-background")
        .tooltip(tr("berg:work Projects – Automationen laufen im Hintergrund", "berg:work Projects – automations run in the background"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "bw-open" => crate::window_front::bring_to_front(app),
            "bw-quit" => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                crate::window_front::bring_to_front(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)
}

/// Beenden aus dem Infobereich, auf dem Mac auch Cmd+Q: Weiterlaufen aus, Projektfenster zu, dann normal schließen (die Seite speichert und gibt das Fenster frei)
pub fn quit_app(app: &AppHandle) {
    app.state::<Background>().keep.store(false, Ordering::Relaxed);
    // Projektfenster zuerst: solange eines offen ist, versteckt sich das Hauptfenster nur (src/store/fenster-leiter.ts)
    crate::fenster::close_all(app);
    match app.get_webview_window("main") {
        Some(window) => {
            let _ = window.close();
            let handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(QUIT_GRACE);
                handle.exit(0);
            });
        }
        None => app.exit(0),
    }
}

/// Entwicklungs- und Testläufe tragen sich nie in den Autostart ein
fn autostart_allowed() -> bool {
    !cfg!(debug_assertions) && std::env::var_os("BERGWORK_DATA_DIR").is_none()
}

/// Befehlszeile für den Autostart (AppImage: die Datei, nicht der entpackte Ort)
fn command_line() -> Option<String> {
    let exe = std::env::var_os("APPIMAGE").map(std::path::PathBuf::from).or_else(|| std::env::current_exe().ok())?;
    Some(format!("\"{}\" {ARG}", exe.display()))
}

#[cfg(windows)]
fn set_autostart(on: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;
    if !autostart_allowed() {
        return Ok(());
    }
    let (run, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", KEY_READ | KEY_WRITE)
        .map_err(|e| e.to_string())?;
    let current = run.get_value::<String, _>(NAME).ok();
    match (on, command_line()) {
        (true, Some(cmd)) if current.as_deref() != Some(cmd.as_str()) => run.set_value(NAME, &cmd).map_err(|e| e.to_string()),
        (false, _) if current.is_some() => run.delete_value(NAME).map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(target_os = "linux")]
fn set_autostart(on: bool) -> Result<(), String> {
    if !autostart_allowed() {
        return Ok(());
    }
    let Some(home) = std::env::var_os("XDG_CONFIG_HOME").map(std::path::PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config"))) else {
        return Ok(());
    };
    let file = home.join("autostart").join("app.bergwork.projects.desktop");
    match (on, command_line()) {
        (true, Some(cmd)) => {
            let text = desktop_entry(&cmd);
            if std::fs::read_to_string(&file).ok().as_deref() == Some(text.as_str()) {
                return Ok(());
            }
            std::fs::create_dir_all(file.parent().unwrap_or(&home)).map_err(|e| e.to_string())?;
            std::fs::write(&file, text).map_err(|e| e.to_string())
        }
        (false, _) if file.exists() => std::fs::remove_file(&file).map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn set_autostart(_on: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
fn desktop_entry(cmd: &str) -> String {
    format!("[Desktop Entry]\nType=Application\nName={NAME}\nExec={cmd}\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startzeile_ohne_pfade() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(start_line(&a(&["C:\\Users\\Pc\\bw.exe", ARG])), "[start] Autostart (--background), minimiert");
        assert_eq!(start_line(&a(&["bw.exe", "bergwork://n/42"])), "[start] Start über einen Klick auf eine Meldung");
        assert_eq!(start_line(&a(&["bw.exe", "bergwork://o/task?g=1"])), "[start] Start über einen berg:work-Link");
        assert_eq!(start_line(&a(&["bw.exe"])), "[start] Start von Hand, Fenster vorn");
        let l = start_line(&a(&["C:\\Users\\Pc\\bw.exe", ARG]));
        assert!(!l.contains('\\') && !l.contains("Users"));
    }

    #[test]
    fn versteckter_start_nur_mit_schalter() {
        assert!(hidden_start(&["bergwork-projects".into(), ARG.into()]));
        assert!(!hidden_start(&["bergwork-projects".into()]));
    }

    #[test]
    fn autostart_eintrag() {
        let text = desktop_entry("\"/opt/bw.AppImage\" --background");
        assert!(text.contains("Exec=\"/opt/bw.AppImage\" --background\n"));
        assert!(text.starts_with("[Desktop Entry]\n"));
    }
}
