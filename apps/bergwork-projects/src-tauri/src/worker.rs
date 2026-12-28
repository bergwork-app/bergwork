//! PDFs in einem eigenen, kurzlebigen Leseprozess öffnen (wie die Filter-Hosts der Windows-Suche).
//!
//! Gemessen am 21.11.2026: pdfium gibt nach 1 000 PDFs rund 760 MB nicht an das System zurück. Im Hauptprozess der App
//! bliebe das liegen; ein kaputtes PDF könnte die App mitreißen. Deshalb startet die App sich selbst mit
//! [`ARG`] als Leseprozess (Hintergrund-Priorität, ohne Fenster), schickt je Zeile einen Auftrag (JSON) und bekommt je
//! Zeile die Antwort. Nach [`RECYCLE`] Aufträgen, bei Absturz oder Zeitüberschreitung wird der Prozess ersetzt.
//! In Tests (oder wenn der Start scheitert) liest der eigene Prozess.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::extract::{Extracted, Page, Unit};

/// Startargument des Leseprozesses (main.rs, vor allem anderen)
pub const ARG: &str = "--bergwork-reader";
/// So viele Aufträge, dann frischer Prozess (Speicher von pdfium zurück ans System)
const RECYCLE: usize = 40;
const TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Pdf { path: PathBuf },
    OcrPdf { path: PathBuf, page: u32 },
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Response {
    #[serde(default)]
    pages: Vec<(Option<u32>, String)>,
    #[serde(default)]
    ocr: Vec<u32>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    err: Option<String>,
}

fn handle(req: Request) -> Response {
    match req {
        Request::Pdf { path } => match crate::pdf::extract(&path) {
            Ok(e) => Response { pages: e.pages.into_iter().map(|p| (p.no, p.text)).collect(), ocr: e.ocr_pages, ..Response::default() },
            Err(err) => Response { err: Some(err), ..Response::default() },
        },
        Request::OcrPdf { path, page } => match crate::pdf::render(&path, page, crate::ocr::MAX_PX).and_then(|b| crate::ocr::bitmap(&b)) {
            Ok(text) => Response { text: Some(text), ..Response::default() },
            Err(err) => Response { err: Some(err), ..Response::default() },
        },
    }
}

/// Leseprozess: Aufträge von stdin, Antworten auf stdout, bis stdin zugeht
pub fn serve() -> i32 {
    crate::load::background_thread();
    crate::ocr::init_thread();
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let resp = match serde_json::from_str::<Request>(&line) {
            Ok(req) => handle(req),
            Err(e) => Response { err: Some(e.to_string()), ..Response::default() },
        };
        let Ok(json) = serde_json::to_string(&resp) else { break };
        if writeln!(out, "{json}").and_then(|()| out.flush()).is_err() {
            break;
        }
    }
    0
}

struct Running {
    child: Child,
    stdin: ChildStdin,
    rx: mpsc::Receiver<String>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Verbindung zu einem Leseprozess (je lesendem Thread eine)
#[derive(Default)]
pub struct Reader {
    running: Option<Running>,
    served: usize,
    /// Start gescheitert: im eigenen Prozess lesen
    in_process: bool,
}

impl Reader {
    fn start() -> Option<Running> {
        if cfg!(test) {
            return None;
        }
        let exe = std::env::current_exe().ok()?;
        let mut cmd = Command::new(exe);
        cmd.arg(ARG).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        if let Some(dir) = crate::pdf::dir() {
            cmd.env("BERGWORK_PDFIUM", dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
            cmd.creation_flags(0x0800_0000 | 0x0000_4000);
        }
        let mut child = cmd.spawn().ok()?;
        let stdin = child.stdin.take()?;
        let stdout = child.stdout.take()?;
        let (tx, rx) = mpsc::channel();
        let _ = std::thread::Builder::new().name("bergwork-reader-out".into()).spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Some(Running { child, stdin, rx })
    }

    fn call(&mut self, req: &Request) -> Option<Result<Response, String>> {
        if self.in_process {
            return None;
        }
        if self.served >= RECYCLE {
            self.running = None;
            self.served = 0;
        }
        if self.running.is_none() {
            self.running = Self::start();
            if self.running.is_none() {
                self.in_process = true;
                return None;
            }
        }
        let run = self.running.as_mut()?;
        self.served += 1;
        let line = serde_json::to_string(req).ok()?;
        if writeln!(run.stdin, "{line}").and_then(|()| run.stdin.flush()).is_err() {
            self.running = None;
            return Some(Err("Leseprozess beendet".into())); // i18n-ignore (Protokoll)
        }
        match run.rx.recv_timeout(TIMEOUT) {
            Ok(answer) => Some(serde_json::from_str(&answer).map_err(|e| e.to_string())),
            Err(_) => {
                // abgestürzt oder hängt: ersetzen, diese Datei gilt als nicht lesbar
                self.running = None;
                Some(Err("Leseprozess abgebrochen".into())) // i18n-ignore (Protokoll)
            }
        }
    }

    /// PDF: Text je Seite und Seiten für die Texterkennung
    pub fn pdf(&mut self, path: &Path) -> Result<Extracted, String> {
        match self.call(&Request::Pdf { path: path.to_path_buf() }) {
            None => crate::pdf::extract(path),
            Some(Err(e)) => Err(e),
            Some(Ok(r)) => match r.err {
                Some(e) => Err(e),
                None => Ok(Extracted { pages: r.pages.into_iter().map(|(no, text)| Page { no, text }).collect(), unit: Some(Unit::Page), ocr_pages: r.ocr, ..Extracted::default() }),
            },
        }
    }

    /// PDF-Seite rendern und erkennen
    pub fn ocr_pdf(&mut self, path: &Path, page: u32) -> Result<String, String> {
        match self.call(&Request::OcrPdf { path: path.to_path_buf(), page }) {
            None => crate::pdf::render(path, page, crate::ocr::MAX_PX).and_then(|b| crate::ocr::bitmap(&b)),
            Some(Err(e)) => Err(e),
            Some(Ok(r)) => r.err.map_or_else(|| Ok(r.text.unwrap_or_default()), Err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_round_trip() {
        let req = serde_json::to_string(&Request::OcrPdf { path: "a.pdf".into(), page: 3 }).unwrap();
        assert_eq!(req, r#"{"op":"ocrPdf","path":"a.pdf","page":3}"#);
        let resp = handle(serde_json::from_str(r#"{"op":"pdf","path":"/gibt/es/nicht.pdf"}"#).unwrap());
        assert!(resp.err.is_some());
        // im Test liest der eigene Prozess (kein Leseprozess)
        let mut r = Reader::default();
        assert!(r.pdf(Path::new("/gibt/es/nicht.pdf")).is_err());
    }
}
