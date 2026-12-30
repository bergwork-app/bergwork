//! Vorschau-Dienste für die Seite (src/features/preview): was im WebView zu groß oder zu langsam wäre.
//! - Ausschnitt einer Datei lesen (große Logs: Anfang/Ende, Dateiköpfe) – nie bei „nur online“
//! - DWG → DXF über die eine acadrust-Einbindung in src/dwg.rs (dieselbe wie für die Inhaltssuche)
//! - Punktwolken: Steckbrief + Draufsicht ([`points`])
//! - Windows-Vorschaubild im Hilfsprozess ([`shell`])
//!
//! Anhänge aus Mail/Teams haben keinen Pfad: die Seite legt sie als Zwischendatei ab ([`preview_temp_file`]).
//! - Punktwolken nur online (#366): Platzhalter hydrieren bzw. von der Download-Adresse in den Zwischenspeicher ([`fetch`])

pub mod fetch;
pub mod points;
pub mod shell;

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::ipc::{Channel, Request, Response};
use tauri::State;

use crate::fsops::{self, Roots};
use crate::i18n::tr;

/// Ordner für Zwischendateien der Vorschau (Anhänge); beim ersten Ablegen werden alte Dateien (> 1 Tag) entfernt
pub(crate) fn temp_dir() -> PathBuf {
    std::env::temp_dir().join("bergwork-vorschau")
}

/// Erlaubt: Dateien in den angemeldeten Wurzeln oder eigene Zwischendateien bzw. geladene Punktwolken (#366).
/// `hydrate`: auch „nur online“ (die Seite hat die Datei gerade ausdrücklich holen lassen, [`preview_hydrate`])
fn check(path: &Path, roots: &Roots, hydrate: bool) -> Result<(), String> {
    if let Ok(p) = dunce::canonicalize(path) {
        for own in [temp_dir(), fetch::dir()] {
            if dunce::canonicalize(own).is_ok_and(|t| p.starts_with(t)) {
                return Ok(());
            }
        }
    }
    roots.check(path)?;
    if !hydrate && fsops::is_remote(path) {
        return Err(tr("online: Datei liegt nur in der Cloud.", "online: The file is only in the cloud.").into());
    }
    Ok(())
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn files_read_range(path: PathBuf, offset: u64, length: u64, roots: State<'_, Roots>) -> Result<Response, String> {
    check(&path, &roots, false)?;
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(usize::try_from(length.min(64 * 1024 * 1024)).unwrap_or(0));
    file.take(length.min(64 * 1024 * 1024)).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(Response::new(buf))
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_dwg(path: PathBuf, id: String, max: u64, roots: State<'_, Roots>) -> Result<Response, String> {
    check(&path, &roots, false)?;
    crate::uebergabe::antwort(&id, crate::dwg::to_dxf(&path)?, max).map_err(|e| e.to_string())
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_points(path: PathBuf, size: Option<u32>, hydrate: Option<bool>, roots: State<'_, Roots>) -> Result<points::PointCloudInfo, String> {
    check(&path, &roots, hydrate == Some(true))?;
    std::panic::catch_unwind(|| points::analyze(&path, size.unwrap_or(768))).unwrap_or_else(|_| Err(tr("Punktwolke konnte nicht gelesen werden.", "Could not read the point cloud.").into()))
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_shell_image(path: PathBuf, size: Option<u32>, roots: State<'_, Roots>) -> Result<Response, String> {
    check(&path, &roots, false)?;
    Ok(Response::new(shell::image(&path, size.unwrap_or(1024))?.unwrap_or_default()))
}

/// OneDrive-Platzhalter Stück für Stück holen lassen (#366): liest ab `offset` höchstens `length` Bytes und verwirft
/// sie; 0 = Ende. Nur Dateien der angemeldeten Ablagen; die Seite ruft es nur auf ausdrücklichen Wunsch bzw. bis zur
/// Schwelle beim Auswählen.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_hydrate(path: PathBuf, offset: u64, length: u64, roots: State<'_, Roots>) -> Result<u64, String> {
    roots.check(&path)?;
    fetch::hydrate(&path, offset, length).map_err(|e| e.to_string())
}

/// Geladene Punktwolke im Zwischenspeicher (`path`) bzw. wie weit ein abgebrochener Download kam (`part`)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_cache_status(key: String, name: String) -> fetch::Status {
    fetch::status(&fetch::dir(), &key, &name)
}

/// Fortschritt eines Downloads an die Seite (Tauri-Kanal je Aufruf)
#[derive(Clone, serde::Serialize)]
pub struct FetchProgress {
    done: u64,
    total: u64,
}

/// Ergebnis: `path` fertig, `expired` = Adresse abgelaufen (Seite holt eine neue und ruft erneut), `canceled`
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    path: Option<String>,
    expired: Option<u16>,
    canceled: bool,
}

/// Laufende Downloads (Kennung der Seite → Abbruch-Merker)
static FETCHES: std::sync::Mutex<Option<HashMap<u64, Arc<AtomicBool>>>> = std::sync::Mutex::new(None);

fn fetches<T>(f: impl FnOnce(&mut HashMap<u64, Arc<AtomicBool>>) -> T) -> T {
    let mut guard = FETCHES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    f(guard.get_or_insert_with(HashMap::new))
}

/// Punktwolke von der Download-Adresse (`@microsoft.graph.downloadUrl`, von der Seite über Graph geholt) in den
/// Zwischenspeicher laden (#366b): Range-Stücke, Retry-After, Fortsetzen; ohne Range ein Zug auf die Platte
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_cache_fetch(id: u64, key: String, name: String, url: String, size: u64, on_progress: Channel<FetchProgress>) -> Result<FetchResult, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    fetches(|m| m.insert(id, Arc::clone(&cancel)));
    let dir = fetch::dir();
    let job = fetch::Job { dir: &dir, key: &key, name: &name, url: &url, size };
    let out = fetch::download(&job, fetch::TUNING, &cancel, &mut |done, total| {
        let _ = on_progress.send(FetchProgress { done, total });
    });
    fetches(|m| m.remove(&id));
    Ok(match out? {
        fetch::Outcome::Done(p) => FetchResult { path: Some(p.to_string_lossy().into_owned()), expired: None, canceled: false },
        fetch::Outcome::Expired(s) => FetchResult { path: None, expired: Some(s), canceled: false },
        fetch::Outcome::Canceled => FetchResult { path: None, expired: None, canceled: true },
    })
}

/// Laufenden Download abbrechen (das geladene Stück bleibt, nächstes Mal geht es dort weiter)
#[tauri::command]
pub fn preview_cache_cancel(id: u64) {
    if let Some(c) = fetches(|m| m.get(&id).cloned()) {
        c.store(true, Ordering::Relaxed);
    }
}

/// Halben Download verwerfen
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_cache_discard(key: String, name: String) {
    fetch::discard(&fetch::dir(), &key, &name);
}

/// Anhang als Zwischendatei ablegen (Name aus `x-bergwork-name`, URI-kodiert); liefert den Pfad
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn preview_temp_file(request: Request<'_>) -> Result<String, String> {
    let encoded = request.headers().get("x-bergwork-name").and_then(|v| v.to_str().ok()).unwrap_or("datei");
    let name = crate::percent_decode(encoded).unwrap_or_else(|_| "datei".into());
    let inhalt = crate::uebergabe::inhalt(&request, tr("Inhalt als Rohdaten erwartet.", "Expected content as raw data."))?;
    let dir = temp_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    clean_old(&dir);
    // nur der Dateiname, ohne Pfadteile; Endung bleibt (Windows wählt den Handler danach)
    let safe: String = Path::new(&name).file_name().map(|n| n.to_string_lossy().chars().map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c }).collect()).unwrap_or_else(|| "datei".into());
    let sub = dir.join(format!("{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    std::fs::create_dir_all(&sub).map_err(|e| e.to_string())?;
    let path = sub.join(safe);
    std::fs::File::create(&path).and_then(|mut file| inhalt.schreiben(&mut file)).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn clean_old(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() > 86_400);
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Beispieldatei aus ACadSharp (MIT): tests/fixtures/preview/sample.dwg
    #[test]
    fn converts_dwg_to_dxf() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/preview/sample.dwg");
        let dxf = crate::dwg::to_dxf(&path).unwrap();
        let text = String::from_utf8_lossy(&dxf);
        assert!(text.contains("SECTION") && text.contains("ENTITIES") && text.contains("EOF"), "DXF ohne Abschnitte");
        // Objektnamen stehen als eigene Zeile nach dem Gruppencode 0 (Zeilenenden je nach Schreiber CRLF)
        let kinds: Vec<&str> = text.lines().map(str::trim).filter(|l| ["LINE", "LWPOLYLINE", "POLYLINE", "CIRCLE", "ARC", "INSERT", "TEXT", "MTEXT"].contains(l)).collect();
        assert!(kinds.len() > 10, "zu wenige Zeichnungsobjekte: {} ({:?})", kinds.len(), &kinds[..kinds.len().min(10)]);
    }

    /// Nur lokal mit echten Plänen (bleiben auf dem Rechner): `BERGWORK_DWG_PROBE=<ordner> cargo test --lib dwg_probe -- --ignored --nocapture`
    /// schreibt je Datei die DXF nach `$TMPDIR/bw-dwg-probe/` und meldet Zeit und Größe.
    #[test]
    #[ignore = "braucht BERGWORK_DWG_PROBE (lokale Pläne)"]
    fn dwg_probe() {
        let Ok(dir) = std::env::var("BERGWORK_DWG_PROBE") else { return };
        let out = std::env::temp_dir().join("bw-dwg-probe");
        std::fs::create_dir_all(&out).unwrap();
        for (i, e) in std::fs::read_dir(dir).unwrap().flatten().enumerate() {
            let path = e.path();
            if path.extension().and_then(|x| x.to_str()).map(str::to_ascii_lowercase).as_deref() != Some("dwg") {
                continue;
            }
            let t = std::time::Instant::now();
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            match crate::dwg::to_dxf(&path) {
                Ok(dxf) => {
                    std::fs::write(out.join(format!("{i:02}.dxf")), &dxf).unwrap();
                    println!("{i:02}\tok\t{} kB DWG\t{} kB DXF\t{} ms", size / 1024, dxf.len() / 1024, t.elapsed().as_millis());
                }
                Err(err) => println!("{i:02}\tFEHLER\t{} kB\t{err}", size / 1024),
            }
        }
    }

    #[test]
    fn broken_dwg_is_an_error_not_a_crash() {
        let path = std::env::temp_dir().join(format!("bergwork-broken-{}.dwg", std::process::id()));
        std::fs::write(&path, b"AC1027\0\0\0\0\0garbage").unwrap();
        assert!(crate::dwg::to_dxf(&path).is_err());
        let _ = std::fs::remove_file(path);
    }
}
