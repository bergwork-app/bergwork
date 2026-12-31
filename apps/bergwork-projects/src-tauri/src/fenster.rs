//! Projekt bzw. Bereich in eigenem Fenster (Rückmeldung 20.11.2026: ein Projekt in einem eigenen Fenster öffnen, nur
//! mit seinen Reitern; 23.11.: auch den eigenen Bereich und das Unternehmen in einem eigenen Fenster öffnen können). Wie Outlook (Mail im eigenen Fenster) und der Explorer: ein Programm, mehrere Fenster,
//! ein Datenstand.
//!
//! - Jedes eigene Fenster ist eine eigene Webview (`index.html?fenster=<Projekt-ID>` bzw. `?bereich=personal|company`).
//!   Den Datenstand führt allein das Hauptfenster (Abgleich, Wächter, Speichern, Automationen); eigene Fenster sind
//!   Abbilder davon und schicken ihre Änderungen dorthin (src/store/fenster-leiter.ts, src/store/fenster-folger.ts).
//!   Die Nachrichten laufen als Tauri-Ereignisse zwischen den Fenstern; Rust legt nur Fenster an, holt sie nach vorn
//!   und meldet geschlossene.
//! - Ein Ort (Projekt oder Bereich) hat höchstens ein eigenes Fenster: erneutes Öffnen holt das vorhandene nach vorn
//!   (wie VS Code bei einem schon offenen Ordner); die Kennung leitet sich aus dem Ort ab.
//! - Größe und Lage merkt sich die Seite je Ort; liegt die gemerkte Lage auf keinem Bildschirm mehr (Laptop ohne
//!   zweiten Bildschirm), wird das Fenster wie das Hauptfenster an den Bildschirm angepasst ([`crate::window_fit`]).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

/// Präfix der Fensterkennung (auch in capabilities/default.json)
pub const PREFIX: &str = "fenster-";
/// Kleinstgröße eines eigenen Fensters (logisch): ohne Seitenleiste reicht weniger als beim Hauptfenster, aber breiter
/// als die Handy-Ansicht (CSS `max-width: 760px`) – am Desktop nie Handy-Bedienung nur wegen der Fensterbreite (wie
/// Outlook/Teams eine Mindestgröße haben). Auf kleineren Bildschirmen begrenzt window_fit auf die freie Fläche.
const MIN: (f64, f64) = (800.0, 500.0);
/// Startgröße ohne gemerkte Lage (logisch)
const DEFAULT: (f64, f64) = (1100.0, 800.0);
/// Objektfenster (Aufgabe, Termin, #298): schmaler als ein Ort, wie ein Outlook-Termin; nie Handy-Bedienung, die
/// greift erst unter 760 px Breite – darum dieselbe Mindestbreite wie die Orte nicht, aber eine Höhe für Kopf + Inhalt
const ITEM_MIN: (f64, f64) = (480.0, 360.0);
const ITEM_DEFAULT: (f64, f64) = (780.0, 820.0);

/// Gemerkte Lage (physische Pixel, wie `outerPosition`/`innerSize` der Seite)
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

/// Was ein eigenes Fenster zeigt: ein Projekt oder einen Bereich („Ich“ = `personal`, Unternehmen = `company`)
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Ort {
    Project { id: String },
    Scope { scope: String },
    /// Aufgabe bzw. Termin (#298): je Objekt ein Fenster, mehrere gleichzeitig
    Item { item: String, id: String },
}

impl Ort {
    /// Stabiler Schlüssel (Grundlage der Fensterkennung)
    pub fn key(&self) -> String {
        match self {
            Ort::Project { id } => format!("projekt:{id}"),
            Ort::Scope { scope } => format!("bereich:{scope}"),
            Ort::Item { item, id } => format!("objekt:{item}:{id}"),
        }
    }

    /// Kleinst- und Startgröße (logisch)
    fn sizes(&self) -> ((f64, f64), (f64, f64)) {
        match self {
            Ort::Item { .. } => (ITEM_MIN, ITEM_DEFAULT),
            _ => (MIN, DEFAULT),
        }
    }

    fn check(&self) -> Result<(), String> {
        match self {
            Ort::Project { id } if id.is_empty() => Err("Projekt fehlt".into()),
            Ort::Scope { scope } if scope != "personal" && scope != "company" => Err(format!("unbekannter Bereich {scope}")),
            Ort::Item { item, .. } if item != "task" && item != "event" => Err(format!("unbekannte Art {item}")),
            Ort::Item { id, .. } if id.is_empty() => Err("Objekt fehlt".into()),
            _ => Ok(()),
        }
    }
}

/// Fensterkennung für einen Ort: Tauri erlaubt nur `a-zA-Z0-9-/:_`, Projekt-IDs können mehr enthalten (Ordnernamen)
pub fn label_for(ort: &Ort) -> String {
    let hash = Sha256::digest(ort.key().as_bytes());
    let hex: String = hash.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("{PREFIX}{hex}")
}

pub fn is_own_window(label: &str) -> bool {
    label.starts_with(PREFIX)
}

/// Prozentkodierung für Adressteile (Abfrage, Hash) – alles außer unreservierten Zeichen
fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Seite des eigenen Fensters: Abfrage `fenster` = Projekt bzw. `bereich`, Hash = Ort (Reiter, Auswahl) wie im
/// Hauptfenster
pub fn page_for(ort: &Ort, hash: &str) -> String {
    match ort {
        Ort::Project { id } => {
            let hash = if hash.starts_with("#/") { hash.to_string() } else { format!("#/project/{}/files", encode(id)) };
            format!("index.html?fenster={}{hash}", encode(id))
        }
        Ort::Scope { scope } => {
            let hash = if hash.starts_with("#/") { hash.to_string() } else { format!("#/{scope}/") };
            format!("index.html?bereich={scope}{hash}")
        }
        Ort::Item { item, id } => {
            let hash = if hash.starts_with("#/") { hash.to_string() } else { "#/".to_string() };
            format!("index.html?objekt={item}:{}{hash}", encode(id))
        }
    }
}

/// Liegt die gemerkte Lage sichtbar auf einem der Bildschirme? (mindestens 120 × 80 px der Titelleiste)
pub fn visible_on(geo: &Geometry, monitors: &[(i32, i32, u32, u32)]) -> bool {
    monitors.iter().any(|&(mx, my, mw, mh)| {
        let left = geo.x.max(mx);
        let right = (geo.x + geo.width as i32).min(mx + mw as i32);
        let top = geo.y.max(my);
        let bottom = (geo.y + 40).min(my + mh as i32);
        right - left >= 120 && bottom - top >= 20 && geo.y >= my - 8 && geo.y < my + mh as i32 - 80
    })
}

/// Eigenes Fenster für einen Ort öffnen oder vorhandenes nach vorn holen. `at` = Bildschirmposition (physisch), an
/// der ein aus der Seitenleiste gezogenes Projekt bzw. ein gezogener Bereich losgelassen wurde: das neue Fenster
/// beginnt dort (Titelleiste unter dem Zeiger). Asynchron: ein Fenster aus einem synchronen Befehl anzulegen,
/// blockiert unter Windows (WebView2) die App.
#[tauri::command]
pub async fn fenster_oeffnen(app: AppHandle, ort: Ort, title: String, hash: String, geometry: Option<Geometry>, at: Option<(i32, i32)>) -> Result<String, String> {
    ort.check()?;
    let label = label_for(&ort);
    if let Some(window) = app.get_webview_window(&label) {
        front(&window);
        return Ok(label);
    }
    let page = page_for(&ort, &hash);
    let (min, default) = ort.sizes();
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(page.into()))
        .title(format!("{title} – berg:work Projects"))
        .inner_size(default.0, default.1)
        .min_inner_size(min.0, min.1)
        .decorations(false)
        .shadow(true)
        .resizable(true)
        .disable_drag_drop_handler()
        // erst zeigen, wenn die Seite gezeichnet hat (wie das Hauptfenster); spätestens nach SHOW_FALLBACK
        .visible(false);
    // Mac: die Fensterknöpfe des Systems über der eigenen Titelleiste, wie im Hauptfenster (tauri.macos.conf.json)
    #[cfg(target_os = "macos")]
    {
        builder = builder.decorations(true).title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let _ = bergwork_mac::place_buttons(&window);
    let monitors: Vec<(i32, i32, u32, u32)> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let a = m.work_area();
            (a.position.x, a.position.y, a.size.width, a.size.height)
        })
        .collect();
    match (geometry, at) {
        (_, Some((x, y))) => {
            // gezogen: Fenster unter dem Zeiger (etwas links oberhalb), Größe wie gemerkt bzw. Standard
            let _ = window.set_position(PhysicalPosition::new(x - 160, y - 18));
            window_fit::apply_keep_position(&window, min);
        }
        (Some(geo), None) if visible_on(&geo, &monitors) => {
            // erst auf den Zielbildschirm, dann die Größe: auf einem Bildschirm mit anderer Skalierung rechnet Windows
            // das Fenster beim Wechsel um (WM_DPICHANGED) – zuerst gesetzt, wäre die Größe danach falsch (#215)
            let _ = window.set_position(PhysicalPosition::new(geo.x, geo.y));
            let _ = window.set_size(PhysicalSize::new(geo.width, geo.height));
            let _ = window.set_position(PhysicalPosition::new(geo.x, geo.y));
            if geo.maximized {
                let _ = window.maximize();
            }
        }
        _ => {
            // versetzt zum Hauptfenster (wie neue Explorer-Fenster), dann an den Bildschirm anpassen
            if let Some(main) = app.get_webview_window("main") {
                if let Ok(pos) = main.outer_position() {
                    let _ = window.set_position(PhysicalPosition::new(pos.x + 48, pos.y + 48));
                }
            }
            window_fit::apply(&window, min);
        }
    }
    // Alt allein: kein Menümodus wie im Hauptfenster (#303)
    crate::menumodus::install(&window);
    // Hineinziehen aus dem Explorer über echte Pfade wie im Hauptfenster (#305)
    crate::dropweg::install(&window);
    {
        // Fenster zurückgeholt: Ablage nachprüfen wie beim Hauptfenster (watch.rs); geschlossen: dem Hauptfenster melden
        let handle = app.clone();
        let closed = label.clone();
        window.on_window_event(move |e| match e {
            tauri::WindowEvent::Focused(true) => handle.state::<crate::watch::Watchers>().focus(),
            tauri::WindowEvent::Destroyed => {
                let _ = handle.emit_to("main", "bw-fenster:zu", closed.clone());
            }
            _ => {}
        });
    }
    {
        // Rückfall: Seite meldet sich nicht (Fehler beim Start) – trotzdem zeigen, sie zeigt dann ihr Fehlerbild
        let w = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(SHOW_FALLBACK);
            if !w.is_visible().unwrap_or(true) {
                let _ = w.show();
                let _ = w.set_focus();
            }
        });
    }
    Ok(label)
}

const SHOW_FALLBACK: std::time::Duration = std::time::Duration::from_secs(8);

fn front(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Hauptfenster zeigen (aus einem eigenen Fenster: „Im Hauptfenster öffnen“, Projekt aus der Suche)
#[tauri::command]
pub fn fenster_haupt_zeigen(app: AppHandle) {
    crate::window_front::bring_to_front(&app);
}

/// Eigenes Fenster zeigen (die Seite hat gezeichnet) bzw. nach vorn holen
#[tauri::command]
pub fn fenster_zeigen(window: tauri::WebviewWindow) {
    front(&window);
}

/// Offene eigene Fenster (Kennungen), z. B. nach dem Neuladen des Hauptfensters
#[tauri::command]
pub fn fenster_liste(app: AppHandle) -> Vec<String> {
    app.webview_windows().into_keys().filter(|l| is_own_window(l)).collect()
}

/// Fenster zu einer Bildschirmposition (physisch): für das Ablegen aus einem anderen Fenster
#[tauri::command]
pub fn fenster_unter(app: AppHandle, x: i32, y: i32) -> Option<String> {
    // Windows: das oberste Fenster am Punkt (Reihenfolge des Systems); liegt ein anderes Programm darüber, keines
    #[cfg(windows)]
    {
        top_window_at(&app, x, y)
    }
    #[cfg(not(windows))]
    {
        window_containing(&app, x, y)
    }
}

/// Oberstes Fenster am Bildschirmpunkt (WindowFromPoint → Hauptfenster des Treffers), sofern es eines der App ist
#[cfg(windows)]
fn top_window_at(app: &AppHandle, x: i32, y: i32) -> Option<String> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    // SAFETY: reine Abfragen ohne Zeiger in unseren Speicher
    let root = unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) };
    if root.is_invalid() {
        return None;
    }
    app.webview_windows()
        .into_iter()
        .find(|(_, w)| w.hwnd().is_ok_and(|h| std::ptr::eq(h.0.cast::<u8>(), root.0.cast::<u8>())))
        .map(|(label, _)| label)
}

/// Linux/macOS: kennt keine Reihenfolge der Fenster – das fokussierte zuerst, sonst irgendeines, das den Punkt enthält
#[cfg(not(windows))]
fn window_containing(app: &AppHandle, x: i32, y: i32) -> Option<String> {
    let mut hits: Vec<(String, bool)> = app
        .webview_windows()
        .into_iter()
        .filter(|(_, w)| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .filter_map(|(label, w)| {
            let pos = w.inner_position().ok()?;
            let size = w.inner_size().ok()?;
            let inside = x >= pos.x && y >= pos.y && x < pos.x + size.width as i32 && y < pos.y + size.height as i32;
            inside.then(|| (label, w.is_focused().unwrap_or(false)))
        })
        .collect();
    // überlappend: das fokussierte Fenster zuerst (Reihenfolge der Fenster kennt Tauri nicht)
    hits.sort_by_key(|(_, focused)| !*focused);
    hits.into_iter().next().map(|(label, _)| label)
}

/// Lage beim Ziehen eines eigenen Fensters an seiner Titelleiste (wieder als Tab andocken, src/store/fenster-andocken.ts):
/// Zeiger (Bildschirm, physisch), linke Taste noch gedrückt (Windows; sonst unbekannt) und das App-Fenster unter dem
/// Zeiger außer dem gezogenen selbst
#[derive(Serialize)]
pub struct AndockLage {
    x: i32,
    y: i32,
    gedrueckt: Option<bool>,
    ziel: Option<String>,
}

#[tauri::command]
pub async fn fenster_andock_lage(app: AppHandle, ausser: String) -> Option<AndockLage> {
    let (x, y, gedrueckt) = zeiger(&app)?;
    let ziel = window_at_except(&app, x, y, &ausser);
    Some(AndockLage { x, y, gedrueckt, ziel })
}

#[cfg(windows)]
fn zeiger(_app: &AppHandle) -> Option<(i32, i32, Option<bool>)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT::default();
    // SAFETY: schreibt nur in den eigenen POINT; GetAsyncKeyState ist eine reine Abfrage
    unsafe { GetCursorPos(&mut p) }.ok()?;
    let down = (unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) } as u16) & 0x8000 != 0;
    Some((p.x, p.y, Some(down)))
}

#[cfg(not(windows))]
fn zeiger(app: &AppHandle) -> Option<(i32, i32, Option<bool>)> {
    let p = app.cursor_position().ok()?;
    Some((p.x.round() as i32, p.y.round() as i32, None))
}

/// App-Fenster, dessen Fläche den Punkt enthält, außer `except` (das gezogene Fenster liegt selbst unter dem Zeiger)
fn window_at_except(app: &AppHandle, x: i32, y: i32, except: &str) -> Option<String> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, w)| label != except && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .find(|(_, w)| {
            let (Ok(pos), Ok(size)) = (w.inner_position(), w.inner_size()) else { return false };
            x >= pos.x && y >= pos.y && x < pos.x + size.width as i32 && y < pos.y + size.height as i32
        })
        .map(|(label, _)| label)
}

/// Alle eigenen Fenster schließen (Beenden aus dem Infobereich, Abmelden)
pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_own_window(&label) {
            let _ = window.destroy();
        }
    }
}

use crate::window_fit;

#[cfg(test)]
mod tests {
    use super::*;

    fn projekt(id: &str) -> Ort {
        Ort::Project { id: id.into() }
    }
    fn bereich(scope: &str) -> Ort {
        Ort::Scope { scope: scope.into() }
    }
    fn objekt(item: &str, id: &str) -> Ort {
        Ort::Item { item: item.into(), id: id.into() }
    }

    #[test]
    fn objektfenster_je_objekt_eigene_kennung_und_seite() {
        let a = label_for(&objekt("task", "t1"));
        assert!(is_own_window(&a));
        assert_eq!(a, label_for(&objekt("task", "t1")));
        // zwei Aufgaben = zwei Fenster; Aufgabe und Termin mit gleicher ID ebenso; nie gleich einem Projekt
        assert_ne!(a, label_for(&objekt("task", "t2")));
        assert_ne!(a, label_for(&objekt("event", "t1")));
        assert_ne!(a, label_for(&projekt("t1")));
        assert_eq!(page_for(&objekt("task", "t1"), "#/?neu=1"), "index.html?objekt=task:t1#/?neu=1");
        assert_eq!(page_for(&objekt("event", "AAMk/x="), ""), "index.html?objekt=event:AAMk%2Fx%3D#/");
        let o: Ort = serde_json::from_str(r#"{"kind":"item","item":"task","id":"t1"}"#).unwrap();
        assert_eq!(o, objekt("task", "t1"));
        assert!(objekt("mail", "m1").check().is_err());
        assert!(objekt("task", "").check().is_err());
        assert!(objekt("event", "e1").check().is_ok());
        assert_eq!(objekt("task", "t1").sizes(), (ITEM_MIN, ITEM_DEFAULT));
        assert_eq!(projekt("p1").sizes(), (MIN, DEFAULT));
    }

    #[test]
    fn kennung_ist_gueltig_und_stabil() {
        let a = label_for(&projekt("p:Kirchweg 12/Ä"));
        assert_eq!(a, label_for(&projekt("p:Kirchweg 12/Ä")));
        assert_ne!(a, label_for(&projekt("p:Kirchweg 13")));
        assert!(a.starts_with(PREFIX));
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
        assert!(is_own_window(&a));
        assert!(!is_own_window("main"));
        // Bereiche: eigene Kennung, nie gleich einem Projekt namens „personal“
        let ich = label_for(&bereich("personal"));
        assert!(is_own_window(&ich));
        assert_ne!(ich, label_for(&projekt("personal")));
        assert_ne!(ich, label_for(&bereich("company")));
    }

    #[test]
    fn seite_kodiert_projekt_und_behaelt_den_ort() {
        assert_eq!(page_for(&projekt("p1"), "#/project/p1/mail?item=m2"), "index.html?fenster=p1#/project/p1/mail?item=m2");
        assert_eq!(page_for(&projekt("a b/ä"), ""), "index.html?fenster=a%20b%2F%C3%A4#/project/a%20b%2F%C3%A4/files");
        assert_eq!(page_for(&bereich("personal"), "#/personal/files?item=f1"), "index.html?bereich=personal#/personal/files?item=f1");
        assert_eq!(page_for(&bereich("company"), ""), "index.html?bereich=company#/company/");
    }

    #[test]
    fn ort_aus_der_seite_und_pruefung() {
        let p: Ort = serde_json::from_str(r#"{"kind":"project","id":"p1"}"#).unwrap();
        assert_eq!(p, projekt("p1"));
        let b: Ort = serde_json::from_str(r#"{"kind":"scope","scope":"company"}"#).unwrap();
        assert_eq!(b, bereich("company"));
        assert!(bereich("../x").check().is_err());
        assert!(projekt("").check().is_err());
        assert!(bereich("personal").check().is_ok());
    }

    #[test]
    fn gemerkte_lage_nur_auf_vorhandenem_bildschirm() {
        let full_hd = [(0, 0, 1920, 1040)];
        let geo = |x, y| Geometry { x, y, width: 1100, height: 800, maximized: false };
        assert!(visible_on(&geo(100, 100), &full_hd));
        // zweiter Bildschirm rechts ist weg
        assert!(!visible_on(&geo(2100, 100), &full_hd));
        assert!(visible_on(&geo(2100, 100), &[(0, 0, 1920, 1040), (1920, 0, 1920, 1040)]));
        // Titelleiste oberhalb des Bildschirms: nicht mehr greifbar
        assert!(!visible_on(&geo(100, -300), &full_hd));
        // fast ganz unten: nicht greifbar
        assert!(!visible_on(&geo(100, 1000), &full_hd));
    }
}
