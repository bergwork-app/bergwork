//! Links auf berg:work-Objekte (`bergwork://o/<art>?…`, docs/LINKS.md, Seite: src/domain/object-link.ts).
//!
//! Das Betriebssystem startet die App mit dem Link als einzigem Argument (Windows, Linux) bzw. meldet ihn (macOS).
//! Läuft die App schon, reicht tauri-plugin-single-instance (Feature `deep-link`) das Argument an die laufende App
//! weiter; tauri-plugin-deep-link prüft das Schema gegen `plugins.deep-link.desktop` und meldet `deep-link://new-url`.
//! Hier: Links merken, bis die Seite sie abholt ([`links_take`], auch der Link, mit dem die App gestartet wurde), und
//! die Seite mit dem Ereignis `object-link` wecken. Das Schema trägt der Installer ein (NSIS `deep_link_protocols`);
//! unter Windows trägt die App es zusätzlich für den Benutzer ein, wenn es auf ein anderes Programm zeigt (tragbarer
//! Start, verschobene Installation) – der zuletzt gestartete berg:work-Stand gewinnt, wie bei jedem Programm.

use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_deep_link::DeepLinkExt;

/// Höchstens so viele Links warten auf die Seite (ein hängendes Fenster sammelt nicht ohne Ende)
const MAX_PENDING: usize = 20;
/// Länger ist kein Link, den die App erzeugt (Schutz gegen sehr lange Argumente)
const MAX_LEN: usize = 8192;

#[derive(Default)]
pub struct Pending(Mutex<Vec<String>>);

/// Klick auf einen Windows-Toast (src/toast.rs, #250): `bergwork://n/<Kennung>` – die Seite kennt das Ziel der Kennung.
/// Gemerkt, bis die Seite sie abholt ([`toast_take`]), falls der Klick die App erst startet.
#[derive(Default)]
pub struct PendingNotify(Mutex<Option<u32>>);

pub fn notify_id(url: &str) -> Option<u32> {
    let rest = url.get(..13).filter(|p| p.eq_ignore_ascii_case("bergwork://n/")).map(|_| &url[13..])?;
    rest.trim_end_matches('/').parse().ok()
}

/// Nur Links auf Objekte; jedes andere Argument (auch ein anderes Schema) bleibt liegen
pub fn is_object_link(url: &str) -> bool {
    url.len() <= MAX_LEN && url.get(..13).is_some_and(|p| p.eq_ignore_ascii_case("bergwork://o/"))
}

fn push(pending: &Pending, url: &str) -> bool {
    if !is_object_link(url) {
        return false;
    }
    let mut list = pending.0.lock().unwrap_or_else(|e| e.into_inner());
    if list.iter().any(|x| x == url) {
        return false;
    }
    if list.len() >= MAX_PENDING {
        list.remove(0);
    }
    list.push(url.to_string());
    true
}

/// Beim Start (nach dem Deep-Link-Plugin): Startlink merken, weitere Links annehmen, Schema eintragen
pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    let pending = Arc::new(Pending::default());
    app.manage(Arc::clone(&pending));
    let toasts = Arc::new(PendingNotify::default());
    app.manage(Arc::clone(&toasts));
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            if let Some(id) = notify_id(url.as_str()) {
                *toasts.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);
                crate::applog::write("info", "[meldung] App über einen Klick auf eine Meldung gestartet");
            }
            if push(&pending, url.as_str()) {
                crate::applog::write("info", "[link] App mit einem berg:work-Link gestartet");
            }
        }
    }
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        let mut any = false;
        for url in event.urls() {
            // Klick auf eine Meldung: die laufende App ist schon vorn (Einzelstart, lib.rs), die Seite öffnet das Ziel
            if let Some(id) = notify_id(url.as_str()) {
                *toasts.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);
                crate::applog::write("info", "[meldung] Meldung angeklickt");
                let _ = handle.emit_to("main", "bergwork-notify-open", id);
            }
            any |= push(&pending, url.as_str());
        }
        if any {
            crate::applog::write("info", "[link] berg:work-Link angekommen");
            let _ = handle.emit_to("main", "object-link", ());
        }
    });
    #[cfg(windows)]
    register_for_user(app);
}

/// Windows: Schema für diesen Benutzer auf dieses Programm zeigen lassen, falls es woanders hin zeigt. Nicht in
/// Entwicklungs-Bauten und nicht mit `BERGWORK_NO_SCHEME` (Tests auf fremden Rechnern).
#[cfg(windows)]
fn register_for_user<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(debug_assertions) || std::env::var_os("BERGWORK_NO_SCHEME").is_some() {
        return;
    }
    let dl = app.deep_link();
    if dl.is_registered("bergwork").unwrap_or(false) {
        return;
    }
    match dl.register("bergwork") {
        Ok(()) => crate::applog::write("info", "[link] Schema bergwork:// für diesen Benutzer eingetragen"),
        Err(e) => crate::applog::write("warn", &format!("[link] Schema bergwork:// nicht eingetragen: {e}")),
    }
}

/// Wartende Links abholen (einmal; die Seite hört danach auf `object-link`)
#[tauri::command]
pub fn links_take(state: State<'_, Arc<Pending>>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap_or_else(|e| e.into_inner()))
}

/// Kennung der zuletzt angeklickten Meldung, einmal (danach null)
#[tauri::command]
pub fn toast_take(state: State<'_, Arc<PendingNotify>>) -> Option<u32> {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn klick_auf_meldung() {
        assert_eq!(notify_id("bergwork://n/424242"), Some(424242));
        assert_eq!(notify_id("BERGWORK://n/7/"), Some(7));
        assert_eq!(notify_id("bergwork://o/task?g=1"), None);
        assert_eq!(notify_id("bergwork://n/abc"), None);
    }

    #[test]
    fn only_object_links_are_kept() {
        let p = Pending::default();
        assert!(push(&p, "bergwork://o/task?g=abc"));
        assert!(push(&p, "BERGWORK://o/project?p=p1"));
        assert!(!push(&p, "bergwork://o/task?g=abc"), "doppelt");
        assert!(!push(&p, "bergwork://project/p1"), "MCP-Ressource, kein Objektlink");
        assert!(!push(&p, "msauth.app.bergwork.projects://auth?code=x"));
        assert!(!push(&p, "--autostart"));
        assert!(!push(&p, &format!("bergwork://o/task?g={}", "x".repeat(MAX_LEN))));
        assert_eq!(std::mem::take(&mut *p.0.lock().unwrap()), vec!["bergwork://o/task?g=abc".to_string(), "BERGWORK://o/project?p=p1".to_string()]);
    }

    #[test]
    fn the_queue_is_bounded() {
        let p = Pending::default();
        for i in 0..(MAX_PENDING + 5) {
            push(&p, &format!("bergwork://o/task?g={i}"));
        }
        let list = p.0.lock().unwrap();
        assert_eq!(list.len(), MAX_PENDING);
        assert_eq!(list[0], "bergwork://o/task?g=5");
    }
}
