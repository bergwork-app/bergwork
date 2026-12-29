//! Handy-Teile der Hülle (Android, später iOS):
//! - Refresh-Token dauerhaft im Android-Keystore ([`AndroidKeystore`], Kotlin-Teil `KeystorePlugin.kt` in
//!   `gen/android`): AES-Schlüssel nur im Keystore, verschlüsselte Werte in den privaten Einstellungen der App.
//! - Anmelde-Rückweg per Deep-Link (`msauth.app.bergwork.projects://auth`, tauri-plugin-deep-link) an
//!   [`crate::auth::deliver_redirect`].
//! - Lokale Benachrichtigungen (tauri-plugin-notification): sofort ([`notify_show`]) und vorab geplant
//!   ([`reminders_schedule`], Termine und Aufgaben – die App läuft im Hintergrund nicht). Kein Push-Server.
//!   Antippen öffnet die App; die Kennung der Meldung holt die Seite mit [`notify_take`] ab und springt zum Ziel.
//!
//! Am Desktop bleiben die Befehle ohne Wirkung: die Seite nutzt dort die Notification-API der Webview.

use serde::Deserialize;
use tauri::AppHandle;

/// Geplante Meldung aus der Seite (`src/features/tasks/mobileReminders.ts`)
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(mobile), allow(dead_code))]
pub struct Planned {
    pub id: i32,
    /// Zeitpunkt in Millisekunden seit 1970 (UTC)
    pub at: i64,
    pub title: String,
    pub body: String,
}

/// Berechtigung für Benachrichtigungen: `granted`, `denied` oder `default` (noch nicht gefragt); `request` fragt
/// (Android 13+: Systemdialog)
#[tauri::command]
pub async fn notify_permission(app: AppHandle, request: bool) -> Result<String, String> {
    #[cfg(mobile)]
    {
        use tauri_plugin_notification::{NotificationExt, PermissionState};
        let n = app.notification();
        let state = if request { n.request_permission() } else { n.permission_state() }.map_err(|e| e.to_string())?;
        Ok(match state {
            PermissionState::Granted => "granted",
            PermissionState::Denied => "denied",
            _ => "default",
        }
        .into())
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, request);
        Err(tr("Nur auf dem Handy", "Mobile only").into())
    }
}

/// Sofortige Systembenachrichtigung (Handy)
#[tauri::command]
pub async fn notify_show(app: AppHandle, id: i32, title: String, body: String) -> Result<(), String> {
    #[cfg(mobile)]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification().builder().id(id).title(title).body(body).icon(ICON).auto_cancel().show().map_err(|e| e.to_string())
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, id, title, body);
        Err(tr("Nur auf dem Handy", "Mobile only").into())
    }
}

/// Ersetzt alle geplanten Meldungen der App durch `items` (vergangene werden übersprungen); Rückgabe: Anzahl geplant
#[tauri::command]
pub async fn reminders_schedule(app: AppHandle, items: Vec<Planned>) -> Result<usize, String> {
    #[cfg(mobile)]
    {
        use tauri_plugin_notification::{NotificationExt, Schedule};
        let n = app.notification();
        let old: Vec<i32> = n.pending().map_err(|e| e.to_string())?.iter().map(|p| p.id()).collect();
        if !old.is_empty() {
            n.cancel(old).map_err(|e| e.to_string())?;
        }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let mut count = 0;
        for p in items.into_iter().filter(|p| p.at > now) {
            let Ok(date) = time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(p.at) * 1_000_000) else { continue };
            n.builder()
                .id(p.id)
                .title(p.title)
                .body(p.body)
                .icon(ICON)
                .auto_cancel()
                .schedule(Schedule::At { date, repeating: false, allow_while_idle: true })
                .show()
                .map_err(|e| e.to_string())?;
            count += 1;
        }
        Ok(count)
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, items);
        Err(tr("Nur auf dem Handy", "Mobile only").into())
    }
}

/// Kennung der zuletzt angetippten Meldung (einmal; danach `None`). Der Kotlin-Teil merkt sie sich beim Start bzw.
/// beim Zurückholen der App – ein Ereignis an die Seite ginge beim Kaltstart verloren, weil sie noch nicht lauscht.
#[tauri::command]
pub async fn notify_take(app: AppHandle) -> Result<Option<i32>, String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || imp::take_tapped(&app)).await.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(None)
    }
}

/// Systemleisten passend zum Design der Seite: `light` = dunkle Symbole auf hellem Grund; `color` (`#rrggbb`) ist der
/// Grund unter den Leisten (die App zeichnet randlos, Android 15 erzwingt das)
#[tauri::command]
pub async fn system_bars(app: AppHandle, light: bool, color: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || imp::system_bars(&app, light, &color)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, light, color);
        Ok(())
    }
}

#[cfg(not(mobile))]
use crate::i18n::tr;

/// Einfarbiges Benachrichtigungssymbol (gen/android/app/src/main/res/drawable/ic_stat_bergwork.xml)
#[cfg(mobile)]
const ICON: &str = "ic_stat_bergwork";

/// Gerätename für die Geräteliste (statt „Computer“): Hersteller und Modell aus den Systemeigenschaften
#[cfg(target_os = "android")]
pub fn device_name() -> Option<String> {
    let prop = |k: &str| {
        std::process::Command::new("getprop").arg(k).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|s| !s.is_empty())
    };
    let model = prop("ro.product.model")?;
    Some(match prop("ro.product.manufacturer") {
        Some(m) if !model.to_lowercase().starts_with(&m.to_lowercase()) => format!("{} {model}", capitalize(&m)),
        _ => model,
    })
}

#[cfg(target_os = "android")]
fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

// ---------------------------------------------------------------- Plugin (Android-Keystore) und Deep-Link

#[cfg(target_os = "android")]
pub use imp::{open_download, save_download};

#[cfg(mobile)]
pub use imp::{init, setup, store};

#[cfg(mobile)]
mod imp {
    use crate::auth::store::TokenStore;
    use tauri::plugin::{Builder, TauriPlugin};
    use tauri::{Manager, Runtime};

    /// Kotlin-Klasse im App-Modul (`gen/android/app/src/main/java/app/bergwork/projects/KeystorePlugin.kt`)
    #[cfg(target_os = "android")]
    const KEYSTORE_CLASS: (&str, &str) = ("app.bergwork.projects", "KeystorePlugin");

    #[cfg(target_os = "android")]
    #[derive(Clone)]
    pub struct Keystore(tauri::plugin::PluginHandle<tauri::Wry>);

    /// Kleines App-eigenes Plugin: meldet den Kotlin-Teil an
    pub fn init() -> TauriPlugin<tauri::Wry> {
        Builder::new("bergwork-mobile")
            .setup(|app, api| {
                #[cfg(target_os = "android")]
                {
                    let handle = api.register_android_plugin(KEYSTORE_CLASS.0, KEYSTORE_CLASS.1)?;
                    app.manage(Keystore(handle));
                }
                #[cfg(not(target_os = "android"))]
                let _ = (app, api);
                Ok(())
            })
            .build()
    }

    /// Nur aus Hintergrund-Threads (wartet auf den Haupt-Thread von Android)
    #[cfg(target_os = "android")]
    pub fn take_tapped(app: &tauri::AppHandle) -> Option<i32> {
        #[derive(serde::Deserialize)]
        struct Tapped {
            #[serde(default)]
            id: Option<i32>,
        }
        let k = app.try_state::<Keystore>()?;
        k.0.run_mobile_plugin::<Tapped>("takeTapped", serde_json::json!({})).ok()?.id
    }

    #[cfg(target_os = "android")]
    pub fn system_bars(app: &tauri::AppHandle, light: bool, color: &str) -> Result<(), String> {
        let Some(k) = app.try_state::<Keystore>() else { return Ok(()) };
        k.0.run_mobile_plugin::<serde_json::Value>("setSystemBars", serde_json::json!({ "light": light, "color": color })).map(|_| ()).map_err(|e| e.to_string())
    }

    /// Auf dem Hintergrund-Thread, mit lebender Zwischendatei bis Kotlin den Eintrag veröffentlicht hat.
    #[cfg(target_os = "android")]
    pub fn save_download(app: &tauri::AppHandle, name: &str, data: crate::uebergabe::Inhalt<'_>) -> Result<String, String> {
        use crate::i18n::tr;
        #[derive(serde::Deserialize)]
        struct Saved {
            path: String,
        }
        let source = data.fuer_download().map_err(|e| e.to_string())?;
        let args = serde_json::json!({ "path": source.path(), "name": crate::transfers::safe_name(name) });
        // außenwirkung: Der Nutzer speichert diese Datei im öffentlichen Download-Ordner.
        app.state::<Keystore>().0.run_mobile_plugin::<Saved>("saveDownload", args).map(|r| r.path).map_err(|e| {
            if e.to_string().contains("permission") {
                tr("Kein Schreibzugriff auf Downloads.", "No permission to write to Downloads.").into()
            } else {
                tr("Download fehlgeschlagen.", "Download failed.").into()
            }
        })
    }

    #[cfg(target_os = "android")]
    pub async fn open_download(app: tauri::AppHandle, path: std::path::PathBuf, share: bool) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || {
            let args = serde_json::json!({ "path": path, "share": share });
            app.state::<Keystore>().0.run_mobile_plugin::<serde_json::Value>("openDownload", args)
                .map(|_| ()).map_err(|_| crate::i18n::tr("Keine passende App.", "No compatible app.").to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Token-Speicher dieses Geräts: Android-Keystore, sonst wie am Desktop (iOS: später Schlüsselbund)
    pub fn store<R: Runtime>(app: &tauri::App<R>, service: &str) -> Box<dyn TokenStore> {
        #[cfg(target_os = "android")]
        if let Some(k) = app.try_state::<Keystore>() {
            return Box::new(AndroidKeystore(k.inner().clone()));
        }
        let _ = app;
        crate::auth::store::best(service)
    }

    /// Deep-Link der Anmeldung an den wartenden Rückweg geben (auth/redirect.rs)
    pub fn setup<R: Runtime>(app: &tauri::App<R>) {
        use tauri_plugin_deep_link::DeepLinkExt;
        app.deep_link().on_open_url(|event| {
            for url in event.urls() {
                let taken = crate::auth::deliver_redirect(url.as_str());
                // Nur Schema und ob jemand wartete – nie den Code aus der Adresse ins Protokoll
                crate::applog::write("info", &format!("[deep-link] {}:// angekommen, Anmeldung wartete: {taken}", url.scheme()));
            }
        });
    }

    #[cfg(target_os = "android")]
    pub struct AndroidKeystore(Keystore);

    #[cfg(target_os = "android")]
    #[derive(serde::Deserialize)]
    struct Value {
        #[serde(default)]
        value: Option<String>,
    }

    /// Nur aus Hintergrund-Threads aufrufen (die Anmeldung läuft in `spawn_blocking`): der Aufruf wartet auf den
    /// Haupt-Thread von Android
    #[cfg(target_os = "android")]
    impl TokenStore for AndroidKeystore {
        fn get(&self, key: &str) -> Option<String> {
            self.0 .0.run_mobile_plugin::<Value>("get", serde_json::json!({ "key": key })).ok()?.value
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.0 .0.run_mobile_plugin::<serde_json::Value>("set", serde_json::json!({ "key": key, "value": value })).map(|_| ()).map_err(|e| e.to_string())
        }
        fn delete(&self, key: &str) {
            let _ = self.0 .0.run_mobile_plugin::<serde_json::Value>("delete", serde_json::json!({ "key": key }));
        }
        fn persistent(&self) -> bool {
            true
        }
    }
}
