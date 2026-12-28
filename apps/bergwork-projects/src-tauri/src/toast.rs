//! Windows-Benachrichtigungen unten rechts (#250, Rückmeldung 27.11.2026: Benachrichtigungen auch über die
//! Windows-Taskleiste). Die Notification-API der Webview kommt unter WebView2 nicht an (auf Windows 11 geprüft:
//! `requestPermission` liefert sofort „denied“), darum ein Toast über WinRT mit der AppUserModelID der App – die
//! Verknüpfung im Startmenü trägt sie (Installer der Tauri-Vorlage), ohne sie zeigt Windows nichts.
//!
//! Klick auf den Toast: Windows öffnet `bergwork://n/<Kennung>` (Protokoll-Aktivierung über das Schema, das der
//! Installer einträgt) – auch aus der Infozentrale und wenn die App inzwischen beendet ist. Der zweite Start reicht das an
//! die laufende App weiter (Einzelstart bringt sie nach vorn, src/links.rs meldet `bergwork-notify-open`), die Seite
//! öffnet das gemerkte Ziel (platform/notify.ts). Ein Ereignis am Toast selbst (`Activated`) kam auf Windows 11 aus der
//! Infozentrale nicht an (geprüft 27.11.2026). Fokus-Assistent bzw. „Nicht stören“ regelt Windows selbst.

#[cfg(windows)]
mod imp {
    use tauri::AppHandle;
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager};

    fn esc(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    }

    fn app_id(app: &AppHandle) -> HSTRING {
        HSTRING::from(app.config().identifier.as_str())
    }

    pub fn show(app: &AppHandle, id: u32, title: &str, body: &str) -> Result<(), String> {
        let xml = format!(
            r#"<toast activationType="protocol" launch="bergwork://n/{id}"><visual><binding template="ToastGeneric"><text hint-maxLines="1">{}</text><text>{}</text></binding></visual></toast>"#,
            esc(title),
            esc(body)
        );
        let doc = XmlDocument::new().map_err(|e| e.to_string())?;
        doc.LoadXml(&HSTRING::from(xml)).map_err(|e| e.to_string())?;
        let toast = ToastNotification::CreateToastNotification(&doc).map_err(|e| e.to_string())?;
        // gleiche Kennung ersetzt den Toast statt ihn zu doppeln (Tag höchstens 64 Zeichen)
        toast.SetTag(&HSTRING::from(format!("bw{id}"))).map_err(|e| e.to_string())?;
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&app_id(app)).map_err(|e| e.to_string())?;
        notifier.Show(&toast).map_err(|e| e.to_string())
    }

    /// Darf die App Toasts zeigen? (Einstellungen › Benachrichtigungen; „Nicht stören“ zählt nicht – das hält nur zurück)
    pub fn permission(app: &AppHandle) -> &'static str {
        match ToastNotificationManager::CreateToastNotifierWithId(&app_id(app)).and_then(|n| n.Setting()) {
            Ok(NotificationSetting::Enabled) => "granted",
            Ok(_) => "denied",
            Err(_) => "default",
        }
    }
}

/// Toast zeigen (nur Windows; sonst Fehler, die Seite nimmt dann die Notification-API der Webview)
#[tauri::command]
pub fn toast_show(app: tauri::AppHandle, id: u32, title: String, body: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        // je Toast eine Zeile (auch wenn er nicht über die Seite kam, z. B. aus einem Test über den CDP-Anschluss)
        let r = imp::show(&app, id, &title, &body);
        match &r {
            Ok(()) => crate::applog::write("info", &format!("[meldung] Toast gezeigt (Kennung {id})")),
            Err(e) => crate::applog::write("warn", &format!("[meldung] Toast nicht gezeigt: {e}")),
        }
        r
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id, title, body);
        Err("unsupported".into())
    }
}

#[tauri::command]
pub fn toast_permission(app: tauri::AppHandle) -> &'static str {
    #[cfg(windows)]
    {
        imp::permission(&app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        "unsupported"
    }
}
