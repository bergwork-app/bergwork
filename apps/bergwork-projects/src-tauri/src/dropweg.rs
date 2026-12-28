//! Hineinziehen aus dem Windows-Explorer über echte Pfade (#305).
//!
//! Bis 0.1.67 las die WebView jede hineingezogene Datei selbst ein (incoming.ts) und gab die Bytes an Rust weiter. Das
//! scheiterte an Pfaden über 260 Zeichen (Chromium: NotFoundError) – ein Unterordner mit zu langem Pfad verlor seinen
//! ganzen Inhalt –, und große Dateien liefen ganz durch den Speicher der App. Jetzt reicht die Seite im `drop`-Ereignis
//! die gezogenen Einträge per `chrome.webview.postMessageWithAdditionalObjects` an WebView2; der Handler hier liest ihre
//! echten Pfade (`ICoreWebView2File.Path`) und merkt sie sich unter der Kennung der Nachricht. Kopiert wird in Rust
//! (`fsops`: Zwischendatei, Bytes werden gezählt, Abbrechen), lange Pfade gehen über die Standardbibliothek (`\\?\`).
//!
//! Die Nachricht ist Text (`bergwork-drop:<id>`, [`drop_id`]): Bei einem Objekt endet wrys Handler mit Fehler, und
//! WebView2 ruft diesen hier danach nicht mehr auf (Windows-Abnahme 04.12.2026). Gelesen wird nur, was der Nutzer selbst hineingezogen hat
//! ([`granted`]) – die Seite kann so keine beliebigen Pfade kopieren lassen.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Je Ablegen die Pfade in der Reihenfolge von `dataTransfer.files`; `None` = Eintrag ohne echten Pfad (Anhang aus
/// Outlook, Datei aus einem ZIP-Fenster, Bild aus dem Browser) – den liest die Seite selbst
static DROPS: LazyLock<Mutex<Drops>> = LazyLock::new(|| Mutex::new(HashMap::new()));
type Drops = HashMap<String, (Instant, Vec<Option<PathBuf>>)>;
/// Freigegeben erst beim Abholen ([`take`]): was nie abgeholt wird, darf die Seite auch nicht kopieren lassen
static GRANTED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
/// Ablegen, auf die die Seite nicht mehr wartet (Zeitablauf): kommen ihre Pfade noch, werden sie verworfen
static GIVEN_UP: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// So lange wartet die Seite höchstens auf die Pfade eines Ablegens (Leitstand 06:42; Seite `PFAD_FRIST_MS` ebenso)
pub const WAIT: Duration = Duration::from_secs(3);
/// Nie abgeholte Pfade fliegen beim nächsten Ablegen raus
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
const STALE: Duration = Duration::from_secs(60);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Echter Pfad eines gezogenen Eintrags? Nur absolute, existierende Pfade (leer bzw. virtuell: `None`)
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
pub fn real_path(raw: &str) -> Option<PathBuf> {
    let p = PathBuf::from(raw);
    (!raw.trim().is_empty() && p.is_absolute() && std::fs::symlink_metadata(&p).is_ok()).then_some(p)
}

/// Vom Handler: Pfade eines Ablegens unter seiner Kennung (je Eintrag, `None` = ohne echten Pfad). Liefert false, wenn
/// die Seite nicht mehr wartet – dann wird nichts vorgemerkt und nichts freigegeben
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
pub fn note_drop(id: String, paths: Vec<Option<PathBuf>>) -> bool {
    note_drop_at(id, paths, Instant::now())
}

#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
fn note_drop_at(id: String, paths: Vec<Option<PathBuf>>, at: Instant) -> bool {
    if lock(&GIVEN_UP).remove(&id) {
        return false;
    }
    let mut drops = lock(&DROPS);
    drops.retain(|_, (t, _)| at.saturating_duration_since(*t) < STALE);
    drops.insert(id, (at, paths));
    true
}

/// Pfade eines Ablegens abholen (einmal) und freigeben
pub fn take(id: &str) -> Option<Vec<Option<PathBuf>>> {
    let (_, paths) = lock(&DROPS).remove(id)?;
    lock(&GRANTED).extend(paths.iter().flatten().cloned());
    Some(paths)
}

/// Auf die Pfade eines Ablegens warten, höchstens `limit`; sobald sie da sind, sofort zurück. Nach Zeitablauf gilt das
/// Ablegen als aufgegeben ([`note_drop`] verwirft spät kommende Pfade)
pub fn wait(id: &str, limit: Duration) -> Option<Vec<Option<PathBuf>>> {
    let start = Instant::now();
    loop {
        if let Some(paths) = take(id) {
            return Some(paths);
        }
        if start.elapsed() >= limit {
            lock(&GIVEN_UP).insert(id.to_string());
            // kam es genau dazwischen, gilt es trotzdem
            if let Some(paths) = take(id) {
                lock(&GIVEN_UP).remove(id);
                return Some(paths);
            }
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Stammt der Pfad aus einem Ablegen des Nutzers (oder liegt darin)?
pub fn granted(path: &Path) -> bool {
    lock(&GRANTED).iter().any(|g| crate::fsops::inside(path, g))
}

/// Eintrag eines abgelegten Baums; `rel` mit „/“, Ordner enden auf „/“
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DropEntry {
    pub rel: String,
    pub size: u64,
    pub mtime_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Abgelegte Einträge samt Inhalt auflisten (Größen für den Fortschritt, Namen für die Rückfrage bei gleichen Namen)
pub fn list(sources: &[PathBuf]) -> Vec<DropEntry> {
    let mut out = Vec::new();
    for src in sources {
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        walk(src, &name, &mut out);
    }
    out
}

fn walk(path: &Path, rel: &str, out: &mut Vec<DropEntry>) {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) => return out.push(DropEntry { rel: rel.to_string(), size: 0, mtime_ms: 0, error: Some(e.to_string()) }),
    };
    if meta.is_dir() {
        out.push(DropEntry { rel: format!("{rel}/"), size: 0, mtime_ms: crate::fsops::millis(meta.modified()), error: None });
        match std::fs::read_dir(path) {
            Ok(entries) => {
                let mut kids: Vec<_> = entries.flatten().map(|e| e.path()).collect();
                kids.sort();
                for k in kids {
                    let name = k.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    if crate::fsops::is_junk(&name) {
                        continue;
                    }
                    walk(&k, &format!("{rel}/{name}"), out);
                }
            }
            Err(e) => out.last_mut().expect("eben eingetragen").error = Some(e.to_string()),
        }
    } else {
        out.push(DropEntry { rel: rel.to_string(), size: meta.len(), mtime_ms: crate::fsops::millis(meta.modified()), error: None });
    }
}

/// Grund, wenn das Ziel im Quellordner liegt (Wortlaut wie im Explorer)
pub const INTO_ITSELF: &str = "bergwork:into-itself";

/// Umgang mit gleichnamigen Dateien im Ziel (wie die Rückfrage der Seite): Ordner werden immer zusammengeführt
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolution {
    KeepBoth,
    Replace,
    Skip,
}

impl Resolution {
    pub fn parse(s: &str) -> Self {
        match s {
            "replace" => Self::Replace,
            "skip" => Self::Skip,
            _ => Self::KeepBoth,
        }
    }
}

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Oberste angelegte Namen im Ziel (für Auswahl und Zeilen)
    pub tops: Vec<String>,
    pub files: usize,
    pub skipped: usize,
    /// Nicht kopiert, mit Grund (relativer Pfad wie in [`list`])
    pub failed: Vec<(String, String)>,
    pub canceled: bool,
}

/// Abgelegtes nach `dest` kopieren: Ordner zusammenführen, Dateien je `resolution`; nie still überschreiben
pub fn import(sources: &[PathBuf], dest: &Path, resolution: Resolution) -> ImportResult {
    let mut res = ImportResult::default();
    for src in sources {
        let Some(name) = src.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
        // Ziel liegt im Quellordner (A auf A/Unter): wie der Explorer ablehnen – sonst kopierte es sich endlos in sich
        if crate::fsops::inside(dest, src) {
            res.failed.push((name, INTO_ITSELF.into()));
            continue;
        }
        // auf den eigenen Elternordner (A auf den Ordner, in dem A liegt): zweiter Name wie im Explorer („A (2)“),
        // kein Zusammenführen mit sich selbst
        if crate::fsops::inside(&dest.join(&name), src) {
            let target = crate::transfers::unique_in(dest, &name);
            let second = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name.clone());
            if let Some(top) = one(src, dest, &second, &name, Resolution::KeepBoth, &mut res) {
                res.tops.push(top);
            }
            if res.canceled {
                break;
            }
            continue;
        }
        let top = one(src, dest, &name, &name, resolution, &mut res);
        if let Some(top) = top {
            res.tops.push(top);
        }
        if res.canceled {
            break;
        }
    }
    res
}

/// Ein Eintrag; liefert den Namen, unter dem er im Ziel liegt
fn one(src: &Path, dir: &Path, name: &str, rel: &str, resolution: Resolution, res: &mut ImportResult) -> Option<String> {
    if crate::fsops::check_cancel().is_err() {
        res.canceled = true;
        return None;
    }
    let meta = match std::fs::metadata(src) {
        Ok(m) => m,
        Err(e) => {
            res.failed.push((rel.to_string(), e.to_string()));
            return None;
        }
    };
    let mut target = dir.join(name);
    if meta.is_dir() {
        // gleichnamiger Ordner: zusammenführen; gleichnamige Datei: zweiter Name
        if target.exists() && !target.is_dir() {
            target = crate::transfers::unique_in(dir, name);
        }
        if let Err(e) = std::fs::create_dir_all(&target) {
            res.failed.push((format!("{rel}/"), e.to_string()));
            return None;
        }
        let shown = target.file_name().map(|n| n.to_string_lossy().into_owned());
        let kids = match std::fs::read_dir(src) {
            Ok(entries) => entries.flatten().map(|e| e.path()).collect::<Vec<_>>(),
            Err(e) => {
                res.failed.push((format!("{rel}/"), e.to_string()));
                return shown;
            }
        };
        for k in kids {
            let kname = k.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if crate::fsops::is_junk(&kname) {
                continue;
            }
            one(&k, &target, &kname, &format!("{rel}/{kname}"), resolution, res);
            if res.canceled {
                break;
            }
        }
        return shown;
    }
    if target.exists() {
        match resolution {
            Resolution::Skip => {
                res.skipped += 1;
                return None;
            }
            Resolution::KeepBoth => target = crate::transfers::unique_in(dir, name),
            Resolution::Replace if target.is_dir() => target = crate::transfers::unique_in(dir, name),
            Resolution::Replace => {}
        }
    }
    let result = if target.exists() { replace(src, &target) } else { crate::fsops::copy_file_counted(src, &target) };
    match result {
        Ok(()) => {
            res.files += 1;
            target.file_name().map(|n| n.to_string_lossy().into_owned())
        }
        Err(e) if e.to_string() == crate::fsops::CANCELLED => {
            res.canceled = true;
            None
        }
        Err(e) => {
            res.failed.push((rel.to_string(), e.to_string()));
            None
        }
    }
}

/// „Ersetzen“ gewählt: vollständig neben das Ziel kopieren, dann in einem Schritt darüber umbenennen
fn replace(src: &Path, target: &Path) -> std::io::Result<()> {
    let tmp = target.with_file_name(format!(".{}.bergwork-neu", target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    let _ = std::fs::remove_file(&tmp);
    crate::fsops::copy_file_counted(src, &tmp)?;
    std::fs::rename(&tmp, target).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Kennung aus der Nachricht `postMessageWithAdditionalObjects("bergwork-drop:<id>", files)` (`WebMessageAsJson`).
/// Text, kein Objekt: wrys Handler liest jede Nachricht per `TryGetWebMessageAsString` und endet bei einem Objekt mit
/// Fehler – danach ruft WebView2 die später angemeldeten Handler (diesen hier) nicht mehr auf. Tauri beantwortet den
/// Text, der kein Aufruf ist, nur mit einer Konsolenzeile.
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (install) und in Tests aufgerufen
pub fn drop_id(json: &str) -> Option<String> {
    let text = serde_json::from_str::<serde_json::Value>(json).ok()?;
    let text = text.as_str()?;
    // die Seite schickt eine JSON-Zeichenkette (Tauris Antwort nennt so die Kennung, applog.ts filtert genau sie)
    let inner = serde_json::from_str::<String>(text).ok();
    let id = inner.as_deref().unwrap_or(text).strip_prefix("bergwork-drop:")?;
    (!id.is_empty()).then(|| id.to_string())
}

/// WebView2: Handler für `postMessageWithAdditionalObjects("bergwork-drop:<id>", files)` am Fenster einhängen
#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    let result = window.with_webview(|wv| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
        use webview2_com::WebMessageReceivedEventHandler;
        use windows_core_061::Interface;
        // SAFETY: COM-Aufrufe auf dem UI-Thread der WebView (`with_webview`), Zeiger auf lokale Werte
        unsafe {
            let Ok(core) = wv.controller().CoreWebView2() else {
                crate::applog::write("warn", "[drop] CoreWebView2 nicht erreichbar, Pfade aus dem Explorer nicht verfügbar");
                return;
            };
            let handler = WebMessageReceivedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut json = Default::default();
                if let Err(e) = args.WebMessageAsJson(&mut json) {
                    crate::applog::write("warn", &format!("[drop] Nachricht ohne JSON: {e}"));
                    return Ok(());
                }
                let json = webview2_com::take_pwstr(json);
                let Some(id) = drop_id(&json) else { return Ok(()) };
                crate::applog::write("info", &format!("[drop] rust: Nachricht {id} angekommen"));
                let mut paths = Vec::new();
                match args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
                    Err(e) => crate::applog::write("warn", &format!("[drop] rust: keine AdditionalObjects-Schnittstelle: {e}")),
                    Ok(args2) => match args2.AdditionalObjects() {
                        Err(e) => crate::applog::write("warn", &format!("[drop] rust: AdditionalObjects: {e}")),
                        Ok(objects) => {
                            let mut count = 0u32;
                            if let Err(e) = objects.Count(&mut count) {
                                crate::applog::write("warn", &format!("[drop] rust: Count: {e}"));
                            }
                            for i in 0..count {
                                let Ok(file) = objects.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()) else {
                                    crate::applog::write("info", &format!("[drop] rust: Eintrag {} kein ICoreWebView2File", i + 1));
                                    paths.push(None);
                                    continue;
                                };
                                let mut p = Default::default();
                                // je Eintrag: nur ein existierender absoluter Pfad geht den Rust-Weg, sonst liest die Seite
                                let path = if file.Path(&mut p).is_ok() { real_path(&webview2_com::take_pwstr(p)) } else { None };
                                if path.is_none() {
                                    crate::applog::write("info", &format!("[drop] rust: Eintrag {} ohne existierenden Pfad", i + 1));
                                }
                                paths.push(path);
                            }
                        }
                    },
                }
                crate::applog::write("info", &format!("[drop] rust: {} Einträge, {} mit Pfad", paths.len(), paths.iter().flatten().count()));
                if !note_drop(id.clone(), paths) {
                    crate::applog::write("warn", &format!("[drop] rust: Pfade zu {id} kamen nach dem Zeitablauf, verworfen"));
                }
                Ok(())
            }));
            let mut token = 0i64;
            match core.add_WebMessageReceived(&handler, &mut token) {
                Err(e) => crate::applog::write("warn", &format!("[drop] Handler nicht angemeldet: {e}")),
                Ok(()) => crate::applog::write("info", "[drop] Handler angemeldet"),
            }
        }
    });
    if let Err(e) = result {
        crate::applog::write("warn", &format!("[drop] with_webview: {e}"));
    }
}

#[cfg(not(windows))]
pub fn install(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-dropweg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn tree(root: &Path) -> Vec<String> {
        let mut out = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(&d).unwrap().flatten() {
                let rel = e.path().strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                if e.path().is_dir() {
                    out.push(format!("{rel}/"));
                    stack.push(e.path());
                } else {
                    out.push(format!("{rel}={}", std::fs::read_to_string(e.path()).unwrap()));
                }
            }
        }
        out.sort();
        out
    }

    /// Ordnerbaum mit leerem Ordner, Umlauten und einem Pfad über 260 Zeichen (Windows) kommt ganz an; Rechte nur für
    /// Abgelegtes
    #[test]
    fn imports_deep_trees_and_only_granted_sources() {
        let dir = temp("tief");
        let long = (1..=8).map(|i| format!("{i:02} Unterordner mit einem langen Namen äöü")).collect::<Vec<_>>().join("/");
        let src = dir.join("quelle/Tief");
        std::fs::create_dir_all(src.join(&long)).unwrap();
        std::fs::create_dir_all(src.join("Leer")).unwrap();
        std::fs::write(src.join("kurz.dxf"), "k").unwrap();
        std::fs::write(src.join(&long).join("Datei mit langem Pfad.dxf"), "l").unwrap();
        std::fs::write(src.join("desktop.ini"), "x").unwrap();
        assert!(!granted(&src));
        note_drop("t1".into(), vec![Some(src.clone()), None]);
        // freigegeben erst beim Abholen (Leitstand 06:12)
        assert!(!granted(&src.join("kurz.dxf")));
        assert_eq!(take("t1"), Some(vec![Some(src.clone()), None]));
        assert!(granted(&src.join("kurz.dxf")) && !granted(&dir.join("quelle")));
        assert_eq!(take("t1"), None);
        let listed = list(std::slice::from_ref(&src));
        assert!(listed.iter().any(|e| e.rel == "Tief/Leer/"));
        assert!(listed.iter().any(|e| e.rel.ends_with("Datei mit langem Pfad.dxf") && e.size == 1 && e.error.is_none()));
        assert!(!listed.iter().any(|e| e.rel.contains("desktop.ini")));
        let dest = dir.join("ziel");
        std::fs::create_dir_all(&dest).unwrap();
        let res = import(std::slice::from_ref(&src), &dest, Resolution::KeepBoth);
        assert_eq!(res.tops, vec!["Tief".to_string()]);
        assert_eq!((res.files, res.failed.len(), res.canceled), (2, 0, false));
        let mut want = tree(&dir.join("quelle"));
        want.retain(|x| !x.contains("desktop.ini"));
        assert_eq!(tree(&dest), want);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Gleiche Namen: Ordner werden zusammengeführt; Dateien je Rückfrage (beide behalten, ersetzen, auslassen)
    #[test]
    fn merges_folders_and_resolves_file_clashes() {
        for (resolution, want) in [
            (Resolution::KeepBoth, vec!["Pläne/", "Pläne/a (2).pdf=neu", "Pläne/a.pdf=alt", "Pläne/b.pdf=b"]),
            (Resolution::Replace, vec!["Pläne/", "Pläne/a.pdf=neu", "Pläne/b.pdf=b"]),
            (Resolution::Skip, vec!["Pläne/", "Pläne/a.pdf=alt", "Pläne/b.pdf=b"]),
        ] {
            let dir = temp(&format!("gleich-{resolution:?}"));
            std::fs::create_dir_all(dir.join("quelle/Pläne")).unwrap();
            std::fs::write(dir.join("quelle/Pläne/a.pdf"), "neu").unwrap();
            std::fs::write(dir.join("quelle/Pläne/b.pdf"), "b").unwrap();
            std::fs::create_dir_all(dir.join("ziel/Pläne")).unwrap();
            std::fs::write(dir.join("ziel/Pläne/a.pdf"), "alt").unwrap();
            let res = import(&[dir.join("quelle/Pläne")], &dir.join("ziel"), resolution);
            assert_eq!(tree(&dir.join("ziel")), want, "{resolution:?}");
            assert_eq!(res.skipped, usize::from(resolution == Resolution::Skip));
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    /// Nicht lesbares hält den Rest nicht auf und steht beim Namen in `failed`
    #[test]
    fn unreadable_entries_are_named_and_the_rest_arrives() {
        let dir = temp("weg");
        std::fs::create_dir_all(dir.join("quelle/Ordner")).unwrap();
        std::fs::write(dir.join("quelle/Ordner/da.txt"), "d").unwrap();
        std::fs::create_dir_all(dir.join("ziel")).unwrap();
        let res = import(&[dir.join("quelle/Ordner"), dir.join("quelle/gibts-nicht.txt")], &dir.join("ziel"), Resolution::KeepBoth);
        assert_eq!(tree(&dir.join("ziel")), vec!["Ordner/", "Ordner/da.txt=d"]);
        assert_eq!(res.failed.iter().map(|(r, _)| r.as_str()).collect::<Vec<_>>(), vec!["gibts-nicht.txt"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Ziel im Quellordner (A auf A/Unter): abgelehnt, nichts kopiert (sonst A/Unter/A/Unter/… bis zum Abbruch)
    #[test]
    fn refuses_to_copy_a_folder_into_itself() {
        let dir = temp("insich");
        std::fs::create_dir_all(dir.join("A/Unter")).unwrap();
        std::fs::write(dir.join("A/a.txt"), "a").unwrap();
        let res = import(&[dir.join("A")], &dir.join("A/Unter"), Resolution::KeepBoth);
        assert_eq!(res.failed, vec![("A".to_string(), INTO_ITSELF.to_string())]);
        assert_eq!(tree(&dir.join("A")), vec!["Unter/", "a.txt=a"]);
        assert!(res.tops.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Ordner bzw. Datei auf den eigenen Elternordner: zweiter Name wie im Explorer, nichts zusammengeführt
    #[test]
    fn onto_own_parent_makes_a_second_copy() {
        let dir = temp("eltern");
        std::fs::create_dir_all(dir.join("A/Unter")).unwrap();
        std::fs::write(dir.join("A/a.txt"), "a").unwrap();
        std::fs::write(dir.join("p.pdf"), "p").unwrap();
        let res = import(&[dir.join("A"), dir.join("p.pdf")], &dir, Resolution::Replace);
        assert_eq!(res.tops, vec!["A (2)".to_string(), "p (2).pdf".to_string()]);
        assert_eq!(tree(&dir), vec!["A (2)/", "A (2)/Unter/", "A (2)/a.txt=a", "A/", "A/Unter/", "A/a.txt=a", "p (2).pdf=p", "p.pdf=p"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Nur existierende absolute Pfade gehen den Rust-Weg
    #[test]
    fn real_paths_only() {
        let dir = temp("echt");
        std::fs::write(dir.join("x.txt"), "x").unwrap();
        assert_eq!(real_path(&dir.join("x.txt").to_string_lossy()), Some(dir.join("x.txt")));
        assert_eq!(real_path(""), None);
        assert_eq!(real_path("x.txt"), None);
        assert_eq!(real_path(&dir.join("gibts-nicht").to_string_lossy()), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn late_paths_are_dropped_and_never_granted() {
        let dir = temp("spaet");
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        // Zeitablauf: die Seite liest selbst, verspätete Pfade werden verworfen und nicht freigegeben
        assert_eq!(wait("spaet-1", Duration::from_millis(30)), None);
        assert!(!note_drop("spaet-1".into(), vec![Some(dir.join("a.txt"))]));
        assert_eq!(take("spaet-1"), None);
        assert!(!granted(&dir.join("a.txt")));
        // rechtzeitig: sofort zurück, erst dann freigegeben
        assert!(note_drop("spaet-2".into(), vec![Some(dir.join("a.txt")), None]));
        assert!(!granted(&dir.join("a.txt")));
        let t = Instant::now();
        assert_eq!(wait("spaet-2", WAIT), Some(vec![Some(dir.join("a.txt")), None]));
        assert!(t.elapsed() < Duration::from_secs(1));
        assert!(granted(&dir.join("a.txt")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn never_taken_paths_are_cleared_on_the_next_drop() {
        let dir = temp("liegen");
        let alt = Instant::now();
        assert!(note_drop_at("liegen-1".into(), vec![Some(dir.clone())], alt));
        assert!(note_drop_at("liegen-2".into(), vec![None], alt + STALE + Duration::from_secs(1)));
        assert_eq!(take("liegen-1"), None);
        assert!(!granted(&dir));
        assert_eq!(take("liegen-2"), Some(vec![None]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn drop_id_only_from_our_text_message() {
        // Text, nicht Objekt: wrys Handler (TryGetWebMessageAsString) bricht bei Objekten mit Fehler ab, danach ruft
        // WebView2 unseren Handler nicht mehr auf (Windows-Abnahme 04.12. 06:02, [drop]-Zeilen)
        assert_eq!(drop_id(r#""bergwork-drop:drop-abc-1""#), Some("drop-abc-1".to_string()));
        assert_eq!(drop_id(r#""\"bergwork-drop:drop-abc-2\"""#), Some("drop-abc-2".to_string()));
        assert_eq!(drop_id(r#"{"cmd":"files_list","callback":1}"#), None);
        assert_eq!(drop_id(r#""{\"cmd\":\"x\"}""#), None);
        assert_eq!(drop_id(r#""bergwork-drop:""#), None);
        assert_eq!(drop_id("kein json"), None);
    }
}
