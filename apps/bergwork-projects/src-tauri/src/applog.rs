//! Protokoll der App `app.log` neben `auth.log` im Datenordner (Windows: `%APPDATA%\app.bergwork.projects\`):
//! Startmesspunkte, Konsolenfehler und -warnungen der Oberfläche, Fehlergrenzen-Treffer, Abgleich je Bereich (Dauer,
//! Anzahl, HTTP-Status), Größe des gespeicherten Zustands, Rust-Panics und – unter Windows – abgestürzte oder hängende
//! WebView2-Renderer (`ProcessFailed`, das Fenster lädt dann neu und zeigt ein Fehlerbild).
//!
//! Nie Tokens, Mail-/Dateiinhalte, Betreffzeilen oder Namen: Die Oberfläche schickt nur technische Angaben, hier werden
//! zusätzlich tokenartige Folgen ([`crate::auth::log::scrub`]) und Mailadressen unkenntlich gemacht. Größe begrenzt:
//! ab [`MAX_BYTES`] rückt die Datei zu `app.1.log` (bis `app.6.log`, [`KEEP`] ältere). Vorher waren es 2 × 2 MB, das
//! reichte im Büro gut 2 Tage (#330, Fehlerkatalog #328 Lücke 9); jetzt 7 × 4 MB für mindestens 7 Tage. Dieselbe Zeile
//! mehrfach hintereinander (binnen [`REPEAT_WINDOW`]) steht einmal da, danach `↑ noch n× bis <Zeit>`.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

pub const LOG_FILE: &str = "app.log";
const MAX_BYTES: u64 = 4 * 1024 * 1024;
/// ältere Dateien `app.1.log` … `app.6.log`
pub const KEEP: usize = 6;
const MAX_LINE: usize = 6000;
/// gleiche Zeilen so lange zusammenfassen
const REPEAT_WINDOW: std::time::Duration = std::time::Duration::from_secs(600);

static DIR: OnceLock<PathBuf> = OnceLock::new();
static WRITE: Mutex<()> = Mutex::new(());
/// zuletzt geschriebene Zeile und wie oft sie seitdem wiederkam
static REPEAT: Mutex<Vec<Repeat>> = Mutex::new(Vec::new());

struct Repeat {
    dir: PathBuf,
    line: String,
    first: std::time::Instant,
    more: u32,
    last_stamp: String,
}

/// Protokolldateien, neueste zuerst: `app.log`, `app.1.log` … `app.6.log`
pub fn log_files() -> Vec<String> {
    std::iter::once(LOG_FILE.to_string()).chain((1..=KEEP).map(|n| format!("app.{n}.log"))).collect()
}
/// Abgestürztes Fenster (WebView2): beim nächsten Laden einmal melden
static CRASH: Mutex<Option<String>> = Mutex::new(None);

/// Datenordner festlegen (beim Start), Panics ins Protokoll
pub fn init(dir: &Path) {
    let _ = DIR.set(dir.to_path_buf());
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write("panic", &format!("{info}\n{}", std::backtrace::Backtrace::force_capture()));
        crate::lauf::panic();
        previous(info);
    }));
}

/// Datenordner (nach [`init`])
pub fn data_dir() -> Option<PathBuf> {
    DIR.get().cloned()
}

/// Mailadressen und tokenartige Folgen aus einem längeren Text entfernen (Zeilen bleiben, keine Längengrenze)
pub fn clean_all(text: &str) -> String {
    scrub_mail(text).lines().map(crate::auth::log::scrub).collect::<Vec<_>>().join("\n")
}

/// Zeile ins Protokoll (ohne Datenordner, z. B. in Tests: nichts)
pub fn write(level: &str, msg: &str) {
    if let Some(dir) = DIR.get() {
        append(dir, level, msg);
    }
}

/// Mailadressen durch `[mail]` ersetzen (grob: zusammenhängende Folge mit `@` und Punkt danach)
fn scrub_mail(msg: &str) -> String {
    let word = |c: char| c.is_alphanumeric() || "._%+-@".contains(c);
    let mut out = String::with_capacity(msg.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        match run.find('@') {
            Some(at) if at > 0 && run[at + 1..].contains('.') => out.push_str("[mail]"),
            _ => out.push_str(run),
        }
        run.clear();
    };
    for c in msg.chars() {
        if word(c) {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    out
}

/// Text fürs Protokoll: Mailadressen und Tokens weg, Zeilen eingerückt, Länge begrenzt
fn clean(msg: &str) -> String {
    let lines: Vec<String> = scrub_mail(msg).lines().map(crate::auth::log::scrub).collect();
    let mut text = lines.join("\n    ");
    if text.len() > MAX_LINE {
        let mut cut = MAX_LINE;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str(" …");
    }
    text
}

/// `app.log` → `app.1.log` → … → `app.6.log` (die älteste fällt weg)
fn rotate(dir: &Path) {
    let files = log_files();
    let _ = std::fs::remove_file(dir.join(&files[KEEP]));
    for n in (0..KEEP).rev() {
        let _ = std::fs::rename(dir.join(&files[n]), dir.join(&files[n + 1]));
    }
}

fn write_line(dir: &Path, text: &str) {
    let path = dir.join(LOG_FILE);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
        rotate(dir);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{text}");
    }
}

/// Zusammengefasste Wiederholung dieses Ordners ausschreiben (vor einer anderen Zeile bzw. am Ende des Laufs)
fn flush_repeat(all: &mut Vec<Repeat>, dir: &Path) {
    let Some(i) = all.iter().position(|r| r.dir == dir) else { return };
    let prev = all.swap_remove(i);
    if prev.more > 0 {
        write_line(&prev.dir, &format!("{} info  ↑ noch {}× bis {}", prev.last_stamp, prev.more, prev.last_stamp));
    }
}

/// Am Ende des Laufs: offene Wiederholung ausschreiben
pub fn flush_repeats() {
    if let Some(dir) = DIR.get() {
        let _guard = WRITE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        flush_repeat(&mut REPEAT.lock().unwrap_or_else(std::sync::PoisonError::into_inner), dir);
    }
}

pub fn append(dir: &Path, level: &str, msg: &str) {
    let _guard = WRITE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let _ = std::fs::create_dir_all(dir);
    let stamp = crate::auth::log::stamp();
    let line = format!("{level:<5} {}", clean(msg));
    let mut repeat = REPEAT.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(r) = repeat.iter_mut().find(|r| r.dir == dir && r.line == line && r.first.elapsed() < REPEAT_WINDOW) {
        r.more += 1;
        r.last_stamp = stamp;
        return;
    }
    flush_repeat(&mut repeat, dir);
    write_line(dir, &format!("{stamp} {line}"));
    repeat.push(Repeat { dir: dir.to_path_buf(), line, first: std::time::Instant::now(), more: 0, last_stamp: stamp });
}

#[derive(Deserialize)]
pub struct LogLine {
    level: String,
    msg: String,
}

/// Zeilen aus der Oberfläche (gebündelt)
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn app_log(lines: Vec<LogLine>) {
    for line in &lines {
        let level = match line.level.as_str() {
            "error" => "error",
            "warn" => "warn",
            _ => "info",
        };
        write(level, &line.msg);
    }
}

/// Protokoll-Ordner im Explorer/Dateimanager öffnen
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn app_log_open_dir(app: AppHandle) -> Result<(), String> {
    let dir = DIR.get().cloned().ok_or("kein Datenordner")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Ist das Fenster seit dem letzten Laden abgestürzt? (einmalig)
#[tauri::command]
pub fn app_crash_take() -> Option<String> {
    CRASH.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
}

/// Prüfauslöser für das Fehlerbild (nur mit Umgebungsvariable `BERGWORK_TEST_FAULT=1`, für Nutzer nicht erreichbar)
#[tauri::command]
pub fn app_test_fault() -> bool {
    std::env::var_os("BERGWORK_TEST_FAULT").is_some_and(|v| v == "1")
}

/// Versteckte Entwicklerwerkzeuge (Strg+Umschalt+Alt+I in der Oberfläche) – zur Fehlersuche beim Kunden
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn app_open_devtools(window: tauri::WebviewWindow) {
    write("info", &format!("[devtools] geöffnet ({})", window.label()));
    window.open_devtools();
}

#[cfg_attr(not(windows), allow(dead_code))]
fn crashed(text: &str) {
    write("error", &format!("[webview] {text}"));
    crate::lauf::renderer_absturz();
    *CRASH.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(text.to_string());
}

/// Windows: abgestürzten/hängenden WebView2-Renderer melden und das Fenster neu laden (zeigt dann das Fehlerbild)
#[cfg(windows)]
pub fn watch_webview(window: &tauri::WebviewWindow) {
    let result = window.with_webview(|wv| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        };
        use webview2_com::ProcessFailedEventHandler;
        // SAFETY: COM-Aufrufe auf dem UI-Thread der WebView (`with_webview` ruft hier auf), Zeiger auf lokale Werte
        unsafe {
            let Ok(core) = wv.controller().CoreWebView2() else {
                write("warn", "[webview] CoreWebView2 nicht erreichbar, kein Absturz-Wächter");
                return;
            };
            let handler = ProcessFailedEventHandler::create(Box::new(|sender, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = &args {
                    let _ = args.ProcessFailedKind(&mut kind);
                }
                let (text, reload) = match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => ("Fenster-Prozess (Renderer) beendet", true),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => ("Fenster-Prozess (Renderer) antwortet nicht", true),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => ("WebView2 beendet", false),
                    _ => ("WebView2-Hilfsprozess beendet", false),
                };
                crashed(&format!("{text} (ProcessFailed {})", kind.0));
                if reload {
                    if let Some(sender) = sender {
                        let _ = sender.Reload();
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(e) = core.add_ProcessFailed(&handler, &mut token) {
                write("warn", &format!("[webview] Absturz-Wächter nicht angemeldet: {e}"));
            }
        }
    });
    if let Err(e) = result {
        write("warn", &format!("[webview] with_webview: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_mail_and_tokens() {
        let s = clean(&format!("[abgleich] calendar:chef@firma.de: HTTP 403 token=eyJ{} ok", "x".repeat(80)));
        assert!(!s.contains("chef@firma.de"), "{s}");
        assert!(s.contains("[mail]"));
        assert!(s.contains("HTTP 403"));
        assert!(!s.contains("xxxxxxxxxx"));
        assert_eq!(scrub_mail("a @ b und x@y"), "a @ b und x@y");
    }

    #[test]
    fn rotates_at_max_size() {
        let dir = std::env::temp_dir().join(format!("bw-applog-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(LOG_FILE), vec![b'x'; usize::try_from(MAX_BYTES).unwrap() + 10]).unwrap();
        append(&dir, "info", "neu\nzweite Zeile");
        let text = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
        assert!(text.contains("info  neu\n    zweite Zeile"), "{text}");
        assert!(dir.join("app.1.log").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_six_older_files_and_collapses_repeats() {
        let dir = std::env::temp_dir().join(format!("bw-applog-kette-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let big = vec![b'x'; usize::try_from(MAX_BYTES).unwrap() + 10];
        for n in 0..8 {
            std::fs::write(dir.join(LOG_FILE), &big).unwrap();
            append(&dir, "info", &format!("Runde {n}"));
        }
        let files = log_files();
        assert_eq!(files.len(), 7);
        for f in &files {
            assert!(dir.join(f).is_file(), "{f} fehlt");
        }
        assert!(!dir.join("app.7.log").exists());
        // mindestens 7 Tage bei ~2 MB je Tag im Büro (Fehlerkatalog #328: 2 × 2 MB reichten 2 Tage)
        assert!(MAX_BYTES * (KEEP as u64 + 1) >= 7 * 2 * 1024 * 1024);
        std::fs::write(dir.join(LOG_FILE), "").unwrap();
        for _ in 0..5 {
            append(&dir, "warn", "[kalender] calendar:x 403");
        }
        append(&dir, "info", "anders");
        let text = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
        assert_eq!(text.matches("[kalender] calendar:x 403").count(), 1, "{text}");
        assert!(text.contains("↑ noch 4× bis "), "{text}");
        assert!(text.trim_end().ends_with("info  anders"), "{text}");
        REPEAT.lock().unwrap().retain(|r| r.dir != dir);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
