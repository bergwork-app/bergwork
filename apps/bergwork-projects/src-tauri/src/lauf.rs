//! Wie endete der letzte Lauf? (#330, Fehlerkatalog #328 Lücke 5): Am 15.12. stürzte der Fenster-Prozess bei 4,2 GB
//! JS-Heap ab, für weitere Neustarts stand kein Grund im Protokoll. Die Marke `lauf.json` im Datenordner hält
//! Version, Start, letztes Lebenszeichen (Puls der Oberfläche alle 30 s, mit JS-Heap), Abstürze des Fenster-Prozesses
//! und Panics – und wie der Lauf endete: `sauber` (Programmende), `update` (Installer übernimmt). Fehlt das Ende, war
//! der Prozess plötzlich weg; lief der Rechner seit dem letzten Puls neu an, war es Herunterfahren, Stromausfall oder
//! ein Ruhezustand mit Neustart. Beim Start steht das als eine Zeile im Protokoll:
//!
//! `[start] letzter Lauf 0.1.75: Prozess weg ohne Ende (Absturz oder beendet), letztes Lebenszeichen … (vor 12 s),
//! Laufzeit 6 h 2 min, letzter Heap 4222 MB (höchster 4222 MB), Fenster-Prozess 1× abgestürzt (zuletzt …)`

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

pub const FILE: &str = "lauf.json";
/// Puls höchstens so oft auf die Platte (Sekunden)
const PULS_SCHREIBEN_S: u64 = 25;

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Lauf {
    pub version: String,
    /// Sekunden seit 1970 (UTC)
    pub start: u64,
    /// letztes Lebenszeichen
    pub puls: u64,
    pub heap_mb: Option<u32>,
    pub heap_max_mb: Option<u32>,
    /// `sauber` | `update`; fehlt: plötzlich weg
    pub ende: Option<String>,
    pub ende_at: Option<u64>,
    /// Abstürze des Fenster-Prozesses (WebView2 `ProcessFailed`) in diesem Lauf
    pub renderer: u32,
    pub renderer_at: Option<u64>,
    pub panics: u32,
}

struct Aktiv {
    path: PathBuf,
    lauf: Lauf,
    geschrieben: u64,
}

static AKTIV: Mutex<Option<Aktiv>> = Mutex::new(None);

fn now_s() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn lock() -> std::sync::MutexGuard<'static, Option<Aktiv>> {
    AKTIV.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Seit wann läuft der Rechner (Sekunden seit 1970)? `None`, wenn das System es nicht sagt
pub fn rechner_seit(now: u64) -> Option<u64> {
    #[cfg(windows)]
    {
        // GetTickCount64 zählt Ruhezustand mit; Windows-Schnellstart setzt ihn beim Herunterfahren nicht zurück
        // SAFETY: einfacher Systemaufruf ohne Zeiger
        let ms = unsafe { windows::Win32::System::SystemInformation::GetTickCount64() };
        Some(now.saturating_sub(ms / 1000))
    }
    #[cfg(target_os = "linux")]
    {
        let up: f64 = std::fs::read_to_string("/proc/uptime").ok()?.split_whitespace().next()?.parse().ok()?;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        Some(now.saturating_sub(up as u64))
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = now;
        None
    }
}

fn dauer(s: u64) -> String {
    match s {
        0..=119 => format!("{s} s"),
        120..=7199 => format!("{} min", s / 60),
        _ => format!("{} h {} min", s / 3600, s % 3600 / 60),
    }
}

/// Zeile über den vorigen Lauf (Stufe, Text) – ohne Marke: erster Start bzw. Version vor #330
pub fn beschreibe(prev: Option<&Lauf>, now: u64, rechner_seit: Option<u64>) -> (&'static str, String) {
    let Some(p) = prev else {
        return ("info", "[start] letzter Lauf: keine Marke (erster Start oder Version ohne Marke)".into());
    };
    let stamp = crate::auth::log::stamp_at;
    let (level, wie) = match p.ende.as_deref() {
        Some("sauber") => ("info", format!("sauber beendet {}", stamp(p.ende_at.unwrap_or(p.puls)))),
        Some("update") => ("info", format!("für ein Update beendet {}", stamp(p.ende_at.unwrap_or(p.puls)))),
        Some(other) => ("warn", format!("beendet ({other})")),
        None if rechner_seit.is_some_and(|b| b > p.puls) => (
            "warn",
            format!("nicht beendet, Rechner danach neu gestartet {} (Herunterfahren, Stromausfall oder Ruhezustand mit Neustart)", stamp(rechner_seit.unwrap_or_default())),
        ),
        None => ("warn", "Prozess weg ohne Ende (Absturz oder beendet)".into()),
    };
    let mut line = format!("[start] letzter Lauf {}: {wie}, letztes Lebenszeichen {} (vor {})", if p.version.is_empty() { "?" } else { &p.version }, stamp(p.puls), dauer(now.saturating_sub(p.puls)));
    line.push_str(&format!(", Laufzeit {}", dauer(p.puls.saturating_sub(p.start))));
    if let Some(h) = p.heap_mb {
        line.push_str(&format!(", letzter Heap {h} MB"));
        if let Some(m) = p.heap_max_mb.filter(|m| *m > h) {
            line.push_str(&format!(" (höchster {m} MB)"));
        }
    }
    if p.renderer > 0 {
        line.push_str(&format!(", Fenster-Prozess {}× abgestürzt (zuletzt {})", p.renderer, p.renderer_at.map_or_else(|| "?".into(), stamp)));
    }
    if p.panics > 0 {
        line.push_str(&format!(", {} Rust-Panics", p.panics));
    }
    (level, line)
}

fn speichern(a: &mut Aktiv) {
    let tmp = a.path.with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(&a.lauf).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &a.path);
    }
    a.geschrieben = a.lauf.puls;
}

/// Beim Start: vorigen Lauf beschreiben (Protokollzeile), neue Marke anlegen
pub fn start_in(dir: &Path, version: &str, now: u64, rechner: Option<u64>) -> (&'static str, String) {
    let path = dir.join(FILE);
    let prev = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Lauf>(&b).ok());
    let out = beschreibe(prev.as_ref(), now, rechner);
    let mut a = Aktiv { path, lauf: Lauf { version: version.into(), start: now, puls: now, ..Lauf::default() }, geschrieben: 0 };
    speichern(&mut a);
    *lock() = Some(a);
    out
}

pub fn start(dir: &Path, version: &str) {
    let now = now_s();
    let (level, line) = start_in(dir, version, now, rechner_seit(now));
    crate::applog::write(level, &line);
}

fn mit(f: impl FnOnce(&mut Lauf), sofort: bool) {
    let mut guard = lock();
    let Some(a) = guard.as_mut() else { return };
    f(&mut a.lauf);
    a.lauf.puls = a.lauf.puls.max(now_s());
    if sofort || a.lauf.puls >= a.geschrieben + PULS_SCHREIBEN_S {
        speichern(a);
    }
}

/// Lebenszeichen der Oberfläche (mit JS-Heap, wenn bekannt)
pub fn puls(heap_mb: Option<u32>) {
    mit(
        |l| {
            if let Some(h) = heap_mb {
                l.heap_mb = Some(h);
                l.heap_max_mb = Some(l.heap_max_mb.unwrap_or(0).max(h));
            }
        },
        false,
    );
}

/// Ende des Laufs (das erste zählt: `update` vor dem Programmende bleibt `update`)
pub fn ende(wie: &str) {
    crate::applog::flush_repeats();
    mit(
        |l| {
            if l.ende.is_none() {
                l.ende = Some(wie.into());
                l.ende_at = Some(now_s());
            }
        },
        true,
    );
}

/// Update doch nicht installiert: der Lauf geht weiter
pub fn ende_zuruecknehmen() {
    mit(
        |l| {
            l.ende = None;
            l.ende_at = None;
        },
        true,
    );
}

pub fn renderer_absturz() {
    mit(
        |l| {
            l.renderer += 1;
            l.renderer_at = Some(now_s());
        },
        true,
    );
}

pub fn panic() {
    // im Panic-Haken: nie selbst blockieren
    if let Ok(mut guard) = AKTIV.try_lock() {
        if let Some(a) = guard.as_mut() {
            a.lauf.panics += 1;
            speichern(a);
        }
    }
}

/// Puls der Oberfläche (alle 30 s)
#[tauri::command]
pub fn app_lauf_puls(heap_mb: Option<u32>) {
    puls(heap_mb);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lauf(ende: Option<&str>) -> Lauf {
        Lauf { version: "0.1.75".into(), start: 1_000_000, puls: 1_000_000 + 6 * 3600, heap_mb: Some(4222), heap_max_mb: Some(4222), ende: ende.map(Into::into), ende_at: None, renderer: 0, renderer_at: None, panics: 0 }
    }

    #[test]
    fn beschreibt_wie_der_letzte_lauf_endete() {
        let now = 1_000_000 + 6 * 3600 + 30;
        let (level, line) = beschreibe(Some(&lauf(None)), now, Some(900_000));
        assert_eq!(level, "warn");
        assert!(line.contains("Prozess weg ohne Ende") && line.contains("letzter Heap 4222 MB") && line.contains("Laufzeit 6 h 0 min") && line.contains("(vor 30 s)"), "{line}");
        let (_, line) = beschreibe(Some(&lauf(None)), now, Some(now - 10));
        assert!(line.contains("Rechner danach neu gestartet"), "{line}");
        let (level, line) = beschreibe(Some(&lauf(Some("sauber"))), now, Some(900_000));
        assert!(level == "info" && line.contains("sauber beendet"), "{line}");
        let (_, line) = beschreibe(Some(&lauf(Some("update"))), now, None);
        assert!(line.contains("für ein Update beendet"), "{line}");
        let mut crashed = lauf(None);
        crashed.renderer = 1;
        crashed.renderer_at = Some(1_000_100);
        assert!(beschreibe(Some(&crashed), now, None).1.contains("Fenster-Prozess 1× abgestürzt"));
        assert!(beschreibe(None, now, None).1.contains("keine Marke"));
    }

    #[test]
    fn marke_haelt_puls_heap_und_ende() {
        let dir = std::env::temp_dir().join(format!("bw-lauf-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (_, first) = start_in(&dir, "0.1.80", now_s(), None);
        assert!(first.contains("keine Marke"), "{first}");
        puls(Some(2600));
        puls(Some(1800));
        renderer_absturz();
        ende("update");
        ende("sauber");
        let saved: Lauf = serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!((saved.heap_mb, saved.heap_max_mb, saved.renderer, saved.ende.as_deref()), (Some(1800), Some(2600), 1, Some("update")));
        let (_, next) = start_in(&dir, "0.1.81", now_s() + 5, None);
        assert!(next.contains("letzter Lauf 0.1.80: für ein Update beendet") && next.contains("letzter Heap 1800 MB (höchster 2600 MB)"), "{next}");
        *lock() = None;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
