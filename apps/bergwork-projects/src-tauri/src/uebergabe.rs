//! Große Inhalte zwischen Seite und Rust in Stücken (#444). Ein einzelner Aufruf mit 100–200 MB lässt WebView2 hängen
//! oder abstürzen: Die Nachricht liegt mehrfach in verschiedenen Prozessen. Kleine Inhalte gehen weiter direkt mit dem
//! Befehl.
//!
//! Hin (`files_write`, `downloads_save`, `preview_temp_file`, `state_save`, `state_append`): Die Seite schickt den Inhalt
//! mit [`transfer_part`] stückweise in eine Zwischendatei im Cache der App, danach ruft sie den eigentlichen Befehl mit
//! den Kopfzeilen [`KENNUNG`] und [`GROESSE`] und leerem Körper auf ([`inhalt`]). Erst dieser Befehl prüft und ersetzt das
//! Ziel, wie bisher in einem Schritt; bricht die Übergabe ab, bleibt das Ziel unberührt. Die Zwischendatei liegt nie im
//! Zielordner (OneDrive lädt sie nicht mit hoch) und verschwindet mit dem Befehl ([`Abgelegt`]), sonst beim nächsten Start.
//!
//! Zurück (`files_read`): [`lesen`] und [`teil`].

use std::borrow::Cow;
use std::fs::File;
use std::io::{Error, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use tauri::ipc::{Request, Response};

use crate::fsops::Stamp;
use crate::i18n::tr;

/// Kopfzeile: Kennung der Übergabe (die Seite vergibt sie, `crypto.randomUUID`)
const KENNUNG: &str = "x-bergwork-transfer";
/// Kopfzeile: Beginn des Stücks
const BEGINN: &str = "x-bergwork-offset";
/// Kopfzeile: ganze Länge, geprüft vor dem Schreiben des Ziels
const GROESSE: &str = "x-bergwork-size";
/// Höchstens so viel je Stück (die Seite nimmt 1 MiB)
const STUECK_MAX: u64 = 4 * 1024 * 1024;

static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Ordner der Zwischendateien; Reste eines Absturzes gehen beim Start (nur eine Instanz je Datenordner)
pub fn set_dir(dir: PathBuf) {
    let _ = std::fs::remove_dir_all(&dir);
    let _ = DIR.set(dir);
}

fn ordner() -> PathBuf {
    DIR.get().cloned().unwrap_or_else(|| std::env::temp_dir().join(format!("bergwork-uebergabe-{}", std::process::id())))
}

fn pfad(dir: &Path, id: &str) -> std::io::Result<PathBuf> {
    let ok = !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if ok {
        Ok(dir.join(format!("{id}.part")))
    } else {
        Err(Error::other("invalid transfer id"))
    }
}

/// Stück anhängen. Kommt dasselbe Stück noch einmal (Tauri wiederholt einen Aufruf, dessen Antwort verloren ging), landet
/// es an derselben Stelle; jede andere Lücke oder Überlappung ist ein Fehler.
fn ablegen(dir: &Path, id: &str, beginn: u64, bytes: &[u8]) -> std::io::Result<()> {
    let path = pfad(dir, id)?;
    if bytes.is_empty() || bytes.len() as u64 > STUECK_MAX {
        return Err(Error::other("invalid part size"));
    }
    if beginn == 0 {
        std::fs::create_dir_all(dir)?;
    }
    let mut file = std::fs::OpenOptions::new().write(true).create(beginn == 0).truncate(false).open(&path)?;
    let da = file.metadata()?.len();
    if da != beginn && da != beginn + bytes.len() as u64 {
        return Err(Error::other("transfer part out of order"));
    }
    file.seek(SeekFrom::Start(beginn))?;
    file.write_all(bytes)
}

fn kopf<'a>(request: &'a Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|v| v.to_str().ok())
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn transfer_part(request: Request<'_>) -> Result<(), String> {
    let id = kopf(&request, KENNUNG).unwrap_or_default();
    let beginn = kopf(&request, BEGINN).and_then(|v| v.parse().ok()).ok_or("invalid offset")?;
    let bytes = crate::body_bytes(request.body()).ok_or(tr("Inhalt als Rohdaten erwartet.", "Expected content as raw data."))?;
    ablegen(&ordner(), id, beginn, &bytes).map_err(|e| e.to_string())
}

/// Abgebrochene Übergabe verwerfen
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn transfer_drop(id: String) {
    if let Ok(path) = pfad(&ordner(), &id) {
        let _ = std::fs::remove_file(path);
    }
}

/// Vollständig übergebene Zwischendatei; verschwindet beim Verwerfen
pub struct Abgelegt(PathBuf);

#[cfg(target_os = "android")]
impl Abgelegt {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Abgelegt {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Inhalt eines schreibenden Befehls: direkt im Aufruf oder vorher in Stücken übergeben
pub enum Inhalt<'a> {
    Direkt(Cow<'a, [u8]>),
    Abgelegt(Abgelegt),
}

impl<'a> Inhalt<'a> {
    fn abgelegt(dir: &Path, id: &str, size: Option<u64>) -> std::io::Result<Self> {
        let datei = Abgelegt(pfad(dir, id)?);
        if Some(std::fs::metadata(&datei.0)?.len()) != size {
            return Err(Error::other("transfer incomplete"));
        }
        Ok(Self::Abgelegt(datei))
    }

    /// In eine offene Datei schreiben, ohne alles in den Speicher zu holen
    pub fn schreiben(&self, ziel: &mut File) -> std::io::Result<()> {
        match self {
            Self::Direkt(bytes) => ziel.write_all(bytes),
            Self::Abgelegt(datei) => std::io::copy(&mut File::open(&datei.0)?, ziel).map(|_| ()),
        }
    }

    /// Android übergibt Kotlin nur den privaten Dateipfad. Große Downloads liegen bereits vollständig dort.
    #[cfg(target_os = "android")]
    pub fn fuer_download(self) -> std::io::Result<Abgelegt> {
        match self {
            Self::Abgelegt(datei) => Ok(datei),
            Self::Direkt(bytes) => {
                let mut id = [0; 16];
                getrandom::fill(&mut id).map_err(|e| Error::other(e.to_string()))?;
                let dir = ordner();
                std::fs::create_dir_all(&dir)?;
                let path = pfad(&dir, &format!("download-{:032x}", u128::from_le_bytes(id)))?;
                let mut file = File::create_new(&path)?;
                let guard = Abgelegt(path);
                file.write_all(&bytes)?;
                Ok(guard)
            }
        }
    }

    /// Als Bytes (Zustand der App: Rust prüft ihn vor dem Schreiben)
    pub fn bytes(self) -> std::io::Result<Cow<'a, [u8]>> {
        match self {
            Self::Direkt(bytes) => Ok(bytes),
            Self::Abgelegt(datei) => std::fs::read(&datei.0).map(Cow::Owned),
        }
    }
}

/// Inhalt zu einem Aufruf; `fehlt` = Meldung, wenn der Körper keine Rohdaten trägt
pub fn inhalt<'a>(request: &'a Request<'_>, fehlt: &str) -> Result<Inhalt<'a>, String> {
    if let Some(id) = kopf(request, KENNUNG) {
        return Inhalt::abgelegt(&ordner(), id, kopf(request, GROESSE).and_then(|v| v.parse().ok())).map_err(|e| e.to_string());
    }
    crate::body_bytes(request.body()).map(Inhalt::Direkt).ok_or_else(|| fehlt.into())
}

fn stand(file: &File) -> std::io::Result<Stamp> {
    let meta = file.metadata()?;
    Ok(Stamp { size: meta.len(), mtime_ms: crate::fsops::millis(meta.modified()) })
}

/// Datei bis `max` ganz (Rohdaten), sonst nur Größe und Änderungszeit (JSON): die Seite holt sie dann mit [`teil`]
pub fn lesen(path: &Path, max: Option<u64>) -> std::io::Result<Response> {
    if let Some(max) = max {
        let stand = stand(&File::open(path)?)?;
        if stand.size > max {
            return Ok(Response::new(serde_json::to_string(&stand)?));
        }
    }
    std::fs::read(path).map(Response::new)
}

/// Stück einer großen Datei; hat sie sich seit [`lesen`] geändert, `changed` statt gemischter Inhalte
pub fn teil(path: &Path, beginn: u64, laenge: u64, erwartet: Stamp) -> std::io::Result<Vec<u8>> {
    if laenge > STUECK_MAX || laenge > erwartet.size.saturating_sub(beginn) {
        return Err(Error::other("invalid range"));
    }
    let mut file = File::open(path)?;
    if stand(&file)? != erwartet {
        return Err(Error::other("changed"));
    }
    file.seek(SeekFrom::Start(beginn))?;
    let mut bytes = Vec::with_capacity(usize::try_from(laenge).unwrap_or(0));
    if (&mut file).take(laenge).read_to_end(&mut bytes)? as u64 != laenge || stand(&file)? != erwartet {
        return Err(Error::other("changed"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-uebergabe-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parts_arrive_in_order_and_a_repeated_part_changes_nothing() {
        let dir = temp("teile");
        ablegen(&dir, "a-1", 0, b"abc").unwrap();
        ablegen(&dir, "a-1", 0, b"abc").unwrap();
        ablegen(&dir, "a-1", 3, b"de").unwrap();
        ablegen(&dir, "a-1", 3, b"de").unwrap();
        assert!(ablegen(&dir, "a-1", 9, b"x").is_err(), "Lücke");
        assert!(ablegen(&dir, "a-1", 1, b"x").is_err(), "mitten hinein");
        assert!(ablegen(&dir, "b", 3, b"x").is_err(), "ohne Anfang");
        assert!(ablegen(&dir, "../b", 0, b"x").is_err(), "Kennung ist kein Pfad");
        assert!(ablegen(&dir, "", 0, b"x").is_err());
        let ziel = dir.join("ziel.bin");
        let inhalt = Inhalt::abgelegt(&dir, "a-1", Some(5)).unwrap();
        crate::fsops::replace_file_with(&ziel, None, |f| inhalt.schreiben(f)).unwrap();
        drop(inhalt);
        assert_eq!(std::fs::read(&ziel).unwrap(), b"abcde");
        assert!(!dir.join("a-1.part").exists(), "Zwischendatei weg");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn incomplete_transfer_leaves_the_target_untouched() {
        let dir = temp("halb");
        let ziel = dir.join("Plan.dwg");
        std::fs::write(&ziel, b"alt").unwrap();
        ablegen(&dir, "c", 0, b"neu").unwrap();
        assert!(Inhalt::abgelegt(&dir, "c", Some(4)).is_err());
        assert!(Inhalt::abgelegt(&dir, "c", None).is_err());
        assert!(!dir.join("c.part").exists(), "halbe Übergabe verworfen");
        // Übergabe schon verbraucht: Schreiben scheitert, das Ziel bleibt
        let weg = Inhalt::Abgelegt(Abgelegt(dir.join("c.part")));
        assert!(crate::fsops::replace_file_with(&ziel, None, |f| weg.schreiben(f)).is_err());
        assert_eq!(std::fs::read(&ziel).unwrap(), b"alt");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "keine Zwischendatei daneben");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn large_files_are_read_in_parts_and_a_change_is_noticed() {
        let dir = temp("lesen");
        let path = dir.join("Punkte.las");
        std::fs::write(&path, b"0123456789").unwrap();
        let s = stand(&File::open(&path).unwrap()).unwrap();
        assert_eq!(teil(&path, 0, 4, s).unwrap(), b"0123");
        assert_eq!(teil(&path, 8, 2, s).unwrap(), b"89");
        assert!(teil(&path, 8, 3, s).is_err(), "über das Ende");
        std::fs::write(&path, b"0123456789+").unwrap();
        assert_eq!(teil(&path, 0, 4, s).unwrap_err().to_string(), "changed");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
