//! Punktwolken, die nur online liegen (#366, Notiz interne Notiz punktwolke-online-366). Die Draufsicht liest
//! Rust von der Platte ([`super::points`]); online liest die Seite über Microsoft 365 nur bis 1 MB. Zwei Wege auf die
//! Platte, beide in Stücken, damit die Seite Fortschritt zeigt und abbrechen kann:
//! - OneDrive-Platzhalter (Datei im Sync-Ordner, Inhalt nur online): [`hydrate`] liest ein Stück und verwirft es – das
//!   Lesen lässt den OneDrive-Client die Datei holen. Danach liegt sie wie jede andere im Sync-Ordner; berg:work
//!   schreibt dort nie selbst.
//! - Ablage ohne lokalen Ordner: die Seite holt über Graph die `@microsoft.graph.downloadUrl` (kurzlebig, vorab
//!   berechtigt, kein Token im Kopf) und gibt sie Rust; Rust lädt mit Range Stück für Stück in eine Datei im
//!   Zwischenspeicher der App ([`download`]). In Rust, nicht im WebView (#366b): kein CORS, keine CSP, und auch der
//!   Rückfall ohne Range (Server antwortet 200) strömt auf die Platte statt in den Speicher. Nie im Projektordner.
//!
//! Zwischenspeicher: Dateiname = Prüfsumme aus Datei und Stand (keine Namen auf der Platte), höchstens
//! [`CACHE_MAX`] zusammen und [`CACHE_AGE`] ohne Zugriff; halbe Dateien nach [`PART_AGE`] weg. Aufgeräumt wird bei
//! jedem neuen Download.

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

/// Obergrenze aller geladenen Punktwolken zusammen; älteste Zugriffe gehen zuerst
pub const CACHE_MAX: u64 = 3 * 1024 * 1024 * 1024;
/// So lange ohne Zugriff bleibt eine geladene Punktwolke
pub const CACHE_AGE: Duration = Duration::from_secs(14 * 24 * 3600);
/// Halbe Downloads (abgebrochen; Fortsetzen möglich) so lange
pub const PART_AGE: Duration = Duration::from_secs(24 * 3600);
/// Höchstens so viel je Aufruf (Stück)
pub const STEP_MAX: u64 = 64 * 1024 * 1024;

static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Ordner im Cache der App (beim Start gesetzt, lib.rs); ohne: Temp-Ordner
pub fn set_dir(dir: PathBuf) {
    let _ = DIR.set(dir);
}

pub fn dir() -> PathBuf {
    DIR.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("bergwork-punktwolken"))
}

/// Stabile Prüfsumme (FNV-1a, 64 Bit) – Dateiname ohne Namen der Datei
fn id_of(key: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in key.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// Endung bleibt (Rust erkennt das Format daran); nur Buchstaben/Ziffern
fn ext_of(name: &str) -> String {
    let ext = Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !ext.is_empty() && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric()) { ext } else { "bin".into() }
}

fn done_path(dir: &Path, key: &str, name: &str) -> PathBuf {
    dir.join(format!("{}.{}", id_of(key), ext_of(name)))
}

fn part_path(dir: &Path, key: &str, name: &str) -> PathBuf {
    dir.join(format!("{}.{}.part", id_of(key), ext_of(name)))
}

/// Ein Stück eines Platzhalters lesen und verwerfen (holt den Inhalt auf das Gerät); liefert die gelesenen Bytes
pub fn hydrate(path: &Path, offset: u64, length: u64) -> std::io::Result<u64> {
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    std::io::copy(&mut file.take(length.min(STEP_MAX)), &mut std::io::sink())
}

#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// fertig geladen: Pfad
    pub path: Option<String>,
    /// halb geladen: so viele Bytes (Fortsetzen ab hier)
    pub part: u64,
}

/// Schon geladen (Zugriffszeit wird erneuert) bzw. wie weit ein abgebrochener Download kam
pub fn status(dir: &Path, key: &str, name: &str) -> Status {
    let done = done_path(dir, key, name);
    if done.is_file() {
        touch(&done);
        return Status { path: Some(done.to_string_lossy().into_owned()), part: 0 };
    }
    let part = std::fs::metadata(part_path(dir, key, name)).map(|m| m.len()).unwrap_or(0);
    Status { path: None, part }
}

fn touch(path: &Path) {
    if let Ok(f) = std::fs::File::options().write(true).open(path) {
        let _ = f.set_modified(SystemTime::now());
    }
}

/// Halbe Datei zum Anhängen öffnen. `offset` 0 beginnt neu (und räumt vorher auf, Platz für `size`); sonst muss die
/// halbe Datei genau so lang sein.
fn open_part(dir: &Path, key: &str, name: &str, offset: u64, size: u64) -> std::io::Result<std::fs::File> {
    let part = part_path(dir, key, name);
    if offset == 0 {
        std::fs::create_dir_all(dir)?;
        cleanup(dir, size, SystemTime::now());
        return std::fs::File::create(&part);
    }
    let f = std::fs::File::options().append(true).open(&part)?;
    if f.metadata()?.len() != offset {
        return Err(std::io::Error::other("offset"));
    }
    Ok(f)
}

/// Stück an die halbe Datei hängen (siehe [`open_part`]); liefert die neue Länge
#[cfg(test)]
pub fn write(dir: &Path, key: &str, name: &str, offset: u64, bytes: &[u8], size: u64) -> std::io::Result<u64> {
    let mut file = open_part(dir, key, name, offset, size)?;
    file.write_all(bytes)?;
    file.flush()?;
    Ok(offset + bytes.len() as u64)
}

/// Halbe Datei vollständig (`size`): unter dem fertigen Namen ablegen, Pfad zurück
pub fn finish(dir: &Path, key: &str, name: &str, size: u64) -> std::io::Result<PathBuf> {
    let part = part_path(dir, key, name);
    let len = std::fs::metadata(&part)?.len();
    if len != size {
        return Err(std::io::Error::other(format!("{len} != {size}")));
    }
    let done = done_path(dir, key, name);
    std::fs::rename(&part, &done)?;
    Ok(done)
}

/// Halbe Datei verwerfen (Fehler, Stand geändert)
pub fn discard(dir: &Path, key: &str, name: &str) {
    let _ = std::fs::remove_file(part_path(dir, key, name));
}

/// Aufräumen: halbe Dateien nach [`PART_AGE`], fertige nach [`CACHE_AGE`] ohne Zugriff; dann älteste zuerst, bis mit
/// `incoming` dazu höchstens [`CACHE_MAX`] belegt ist
pub fn cleanup(dir: &Path, incoming: u64, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut kept: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let at = meta.modified().unwrap_or(now);
        let age = now.duration_since(at).unwrap_or_default();
        let part = e.path().extension().is_some_and(|x| x == "part");
        if age > if part { PART_AGE } else { CACHE_AGE } {
            let _ = std::fs::remove_file(e.path());
            continue;
        }
        kept.push((at, meta.len(), e.path()));
    }
    kept.sort_by_key(|(at, _, _)| *at);
    let mut total: u64 = kept.iter().map(|(_, n, _)| n).sum::<u64>() + incoming;
    for (_, n, path) in kept {
        if total <= CACHE_MAX {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= n;
        }
    }
}

// ---------------------------------------------------------------- Download über die Download-Adresse (#366b)

/// Stückgröße, Versuche je Stück, Grundpause bei Serverfehlern (Tests kleiner)
#[derive(Clone, Copy)]
pub struct Tuning {
    pub step: u64,
    pub tries: u32,
    pub backoff: Duration,
}

pub const TUNING: Tuning = Tuning { step: 16 * 1024 * 1024, tries: 6, backoff: Duration::from_secs(1) };

/// Längste Pause, die ein Retry-After bekommt
const RETRY_AFTER_MAX: Duration = Duration::from_secs(120);

/// Ergebnis eines Downloads
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// fertig: Pfad der Datei im Zwischenspeicher
    Done(PathBuf),
    /// Adresse abgelaufen bzw. nicht mehr berechtigt (401/403/404/410): die Seite holt eine neue, es geht beim
    /// gespeicherten Stück weiter
    Expired(u16),
    Canceled,
}

/// Nur die Hosts der Download-Adressen von Microsoft 365 (wie `connect-src` der App) und die lokale Attrappe
pub fn allowed_url(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once("://") else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = authority.rsplit_once(':').filter(|(_, p)| p.chars().all(|c| c.is_ascii_digit())).map_or(authority, |(h, _)| h).to_ascii_lowercase();
    match scheme.to_ascii_lowercase().as_str() {
        "https" => [".sharepoint.com", ".sharepoint.de", ".1drv.com"].iter().any(|d| host.ends_with(d)),
        "http" => host == "127.0.0.1" || host == "localhost",
        _ => false,
    }
}

/// Schlafen, bis die Zeit um ist oder abgebrochen wird; true = abgebrochen
fn nap(d: Duration, cancel: &AtomicBool) -> bool {
    let until = std::time::Instant::now() + d;
    while std::time::Instant::now() < until {
        if cancel.load(Ordering::Relaxed) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50).min(until.saturating_duration_since(std::time::Instant::now())));
    }
    cancel.load(Ordering::Relaxed)
}

enum Piece {
    /// Stück angehängt
    Got,
    Retry(Duration),
    Expired(u16),
    Canceled,
}

/// Körper in Stücken an die halbe Datei hängen, höchstens `max` Bytes; zwischen den Stücken Abbrechen und Fortschritt
fn pump(mut body: impl Read, file: &mut std::fs::File, at: u64, max: u64, size: u64, cancel: &AtomicBool, progress: &mut dyn FnMut(u64, u64)) -> std::io::Result<Option<u64>> {
    let mut buf = vec![0u8; 256 * 1024];
    let mut got = 0u64;
    let mut last = std::time::Instant::now();
    while got < max {
        if cancel.load(Ordering::Relaxed) {
            file.flush()?;
            return Ok(None);
        }
        let want = usize::try_from((max - got).min(buf.len() as u64)).unwrap_or(buf.len());
        let n = body.read(&mut buf[..want])?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])?;
        got += n as u64;
        if last.elapsed() > Duration::from_millis(150) {
            last = std::time::Instant::now();
            progress(at + got, size);
        }
    }
    file.flush()?;
    Ok(Some(got))
}

/// Ein Stück ab `at` holen (Range); antwortet der Server ohne Range (200), strömt die ganze Datei neu auf die Platte
fn piece(agent: &ureq::Agent, job: &Job<'_>, at: u64, step: u64, cancel: &AtomicBool, progress: &mut dyn FnMut(u64, u64)) -> Result<Piece, String> {
    let Job { dir, key, name, url, size } = *job;
    let end = (at + step).min(size) - 1;
    let res = match agent.get(url).header("Range", format!("bytes={at}-{end}")).call() {
        Ok(r) => r,
        // Netz weg, Zeitgrenze: wie ein Serverfehler wiederholen
        Err(_) => return Ok(Piece::Retry(Duration::ZERO)),
    };
    let status = res.status().as_u16();
    match status {
        206 => {
            // der Server muss das verlangte Stück liefern, nicht irgendeins
            let start = res.headers().get("content-range").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("bytes ")).and_then(|v| v.split('-').next()).and_then(|v| v.parse::<u64>().ok());
            if start.is_some_and(|s| s != at) {
                return Err(format!("Content-Range {start:?} != {at}"));
            }
            let mut file = open_part(dir, key, name, at, size).map_err(|e| e.to_string())?;
            // abgerissen (Netz): was ankam, bleibt; der nächste Versuch macht dort weiter
            match pump(res.into_body().into_reader(), &mut file, at, end + 1 - at, size, cancel, progress) {
                Ok(None) => Ok(Piece::Canceled),
                Ok(Some(n)) if n > 0 => Ok(Piece::Got),
                _ => Ok(Piece::Retry(Duration::ZERO)),
            }
        }
        200 => {
            // Range nicht beachtet: ganze Datei in einem Zug, von vorn, auf die Platte (nie in den Speicher)
            let mut file = open_part(dir, key, name, 0, size).map_err(|e| e.to_string())?;
            match pump(res.into_body().into_reader(), &mut file, 0, size, size, cancel, progress) {
                Ok(None) => Ok(Piece::Canceled),
                Ok(Some(n)) if n == size => Ok(Piece::Got),
                // abgerissen: beim nächsten Versuch weiter ab dem, was da ist
                _ => Ok(Piece::Retry(Duration::ZERO)),
            }
        }
        429 | 503 => {
            let after = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
            Ok(Piece::Retry(after.map_or(Duration::ZERO, |s| Duration::from_secs(s).min(RETRY_AFTER_MAX))))
        }
        401 | 403 | 404 | 410 => Ok(Piece::Expired(status)),
        s if s >= 500 => Ok(Piece::Retry(Duration::ZERO)),
        s => Err(format!("HTTP {s}")),
    }
}

/// Eine Datei laden: Ziel im Zwischenspeicher (`dir`, Schlüssel aus Datei und Stand, Name nur für die Endung), Adresse
/// und Größe laut Graph
#[derive(Clone, Copy)]
pub struct Job<'a> {
    pub dir: &'a Path,
    pub key: &'a str,
    pub name: &'a str,
    pub url: &'a str,
    pub size: u64,
}

/// Datei von der Download-Adresse in den Zwischenspeicher laden, ab dem gespeicherten Stück. Wiederholt gedrosselte
/// (429/503 mit Retry-After) und gestörte Stücke; abgelaufene Adresse → [`Outcome::Expired`].
pub fn download(job: &Job<'_>, tuning: Tuning, cancel: &AtomicBool, progress: &mut dyn FnMut(u64, u64)) -> Result<Outcome, String> {
    let Job { dir, key, name, url, size } = *job;
    if !allowed_url(url) {
        return Err("Adresse nicht erlaubt".into()); // i18n-ignore (Protokoll)
    }
    if size == 0 {
        return Err("size".into());
    }
    if let Some(path) = status(dir, key, name).path {
        return Ok(Outcome::Done(PathBuf::from(path)));
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(3)
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .build()
        .into();
    let mut at = status(dir, key, name).part;
    if at >= size {
        // halbe Datei passt nicht (größer als die Datei): neu
        at = 0;
    }
    let mut tries = 0u32;
    progress(at, size);
    while at < size {
        if cancel.load(Ordering::Relaxed) {
            return Ok(Outcome::Canceled);
        }
        match piece(&agent, job, at, tuning.step, cancel, progress) {
            Ok(Piece::Got) => {
                tries = 0;
                at = status(dir, key, name).part;
                progress(at, size);
            }
            Ok(Piece::Canceled) => return Ok(Outcome::Canceled),
            Ok(Piece::Expired(s)) => return Ok(Outcome::Expired(s)),
            Ok(Piece::Retry(after)) => {
                tries += 1;
                if tries >= tuning.tries {
                    return Err("Download gestört".into()); // i18n-ignore (Protokoll)
                }
                let wait = if after.is_zero() { tuning.backoff * 2u32.pow(tries.min(6)) } else { after };
                if nap(wait.min(RETRY_AFTER_MAX), cancel) {
                    return Ok(Outcome::Canceled);
                }
                at = status(dir, key, name).part.min(size);
            }
            Err(e) => {
                // halbe Datei passt nicht mehr (Stand, Platte): verwerfen, der nächste Versuch beginnt neu
                discard(dir, key, name);
                return Err(e);
            }
        }
    }
    finish(dir, key, name, size).map(Outcome::Done).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TmpDir(PathBuf);
    impl Drop for TmpDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn tmp(name: &str) -> TmpDir {
        let dir = std::env::temp_dir().join(format!("bergwork-fetch-366-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        TmpDir(dir)
    }

    #[test]
    fn hydrate_reads_in_steps_and_stops_at_the_end() {
        let d = tmp("hydrate");
        let path = d.0.join("wolke.laz");
        std::fs::write(&path, vec![7u8; 1000]).unwrap();
        assert_eq!(hydrate(&path, 0, 400).unwrap(), 400);
        assert_eq!(hydrate(&path, 800, 400).unwrap(), 200);
        assert_eq!(hydrate(&path, 1000, 400).unwrap(), 0);
    }

    #[test]
    fn download_in_pieces_resume_and_finish() {
        let d = tmp("pieces");
        let (key, name) = ("https://x.sharepoint.com/Projekt/Scan Nord.laz@etag1", "Scan Nord.laz");
        assert_eq!(status(&d.0, key, name), Status { path: None, part: 0 });
        assert_eq!(write(&d.0, key, name, 0, b"LASF", 10).unwrap(), 4);
        // abgebrochen: weiter ab 4; falscher Versatz wird abgelehnt
        assert_eq!(status(&d.0, key, name).part, 4);
        assert!(write(&d.0, key, name, 3, b"xx", 10).is_err());
        assert_eq!(write(&d.0, key, name, 4, b"123456", 10).unwrap(), 10);
        assert!(finish(&d.0, key, name, 11).is_err(), "unvollständig");
        let path = finish(&d.0, key, name, 10).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"LASF123456");
        // Endung bleibt, kein Name auf der Platte
        let file = path.file_name().unwrap().to_string_lossy().into_owned();
        assert!(file.ends_with(".laz") && !file.contains("Scan"), "{file}");
        assert_eq!(status(&d.0, key, name).path.as_deref(), Some(path.to_string_lossy().as_ref()));
        // anderer Stand = andere Datei
        assert_eq!(status(&d.0, "https://x.sharepoint.com/Projekt/Scan Nord.laz@etag2", name).path, None);
    }

    #[test]
    fn cleanup_by_age_and_size() {
        let d = tmp("cleanup");
        let now = SystemTime::now();
        let make = |name: &str, len: u64, age: Duration| {
            let p = d.0.join(name);
            let f = std::fs::File::create(&p).unwrap();
            f.set_len(len).unwrap();
            f.set_modified(now - age).unwrap();
            p
        };
        let old = make("a.laz", 10, CACHE_AGE + Duration::from_secs(60));
        let old_part = make("b.laz.part", 10, PART_AGE + Duration::from_secs(60));
        let fresh_part = make("c.laz.part", 10, Duration::from_secs(60));
        let oldest = make("d.laz", CACHE_MAX / 2, Duration::from_secs(3600));
        let newer = make("e.laz", CACHE_MAX / 2, Duration::from_secs(60));
        cleanup(&d.0, 1024, now);
        assert!(!old.exists() && !old_part.exists(), "zu alt");
        assert!(fresh_part.exists() && newer.exists(), "frisch bleibt");
        assert!(!oldest.exists(), "Platz für den neuen Download: älteste zuerst");
    }

    #[test]
    fn unsafe_extension_becomes_bin() {
        assert_eq!(ext_of("a.LAZ"), "laz");
        assert_eq!(ext_of("a.l/z"), "bin");
        assert_eq!(ext_of("ohne"), "bin");
    }

    // ------------------------------------------------------------ Download (#366b) gegen einen lokalen HTTP-Server

    /// Antwort: Status, Kopfzeilen, Ausschnitt der Datei
    type Reply = (u16, Vec<(&'static str, String)>, Option<(u64, u64)>);
    type Script = dyn Fn(usize, Option<(u64, u64)>, &str) -> Reply + Send + Sync;
    type Log = std::sync::Arc<std::sync::Mutex<Vec<(String, Option<String>)>>>;

    /// Server mit Drehbuch: je Anfrage (Nummer, Range, Pfad) → Status, Kopfzeilen, Ausschnitt der Datei (None = leer).
    /// Liefert die Adresse und das Protokoll der Anfragen (Pfad, Range).
    fn server(file: Vec<u8>, script: Box<Script>) -> (String, Log) {
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = srv.server_addr().to_ip().unwrap().port();
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = std::sync::Arc::clone(&log);
        std::thread::spawn(move || {
            for (n, rq) in srv.incoming_requests().enumerate() {
                let range = rq.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str().to_owned());
                seen.lock().unwrap().push((rq.url().to_owned(), range.clone()));
                let parsed = range.as_deref().and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-')).map(|(a, b)| (a.parse().unwrap(), b.parse().unwrap()));
                let (status, headers, part) = script(n, parsed, rq.url());
                let body = part.map(|(a, b)| file[a as usize..=b as usize].to_vec()).unwrap_or_default();
                let mut res = tiny_http::Response::from_data(body).with_status_code(status);
                for (k, v) in headers {
                    res.add_header(tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap());
                }
                let _ = rq.respond(res);
            }
        });
        (format!("http://127.0.0.1:{port}"), log)
    }

    /// wie SharePoint: Range → 206 mit Content-Range
    fn ranged(len: u64) -> impl Fn(Option<(u64, u64)>) -> Reply {
        move |r| match r {
            Some((a, b)) => (206, vec![("Content-Range", format!("bytes {a}-{}/{len}", b.min(len - 1)))], Some((a, b.min(len - 1)))),
            None => (200, vec![], Some((0, len - 1))),
        }
    }

    const T: Tuning = Tuning { step: 128 * 1024, tries: 4, backoff: Duration::from_millis(10) };

    fn data() -> Vec<u8> {
        (0..300 * 1024u32).map(|i| (i.wrapping_mul(31) % 251) as u8).collect()
    }

    fn job<'a>(dir: &'a Path, url: &'a str, size: u64) -> Job<'a> {
        Job { dir, key: "f1@etag-1", name: "Scan Nord.laz", url, size }
    }

    #[test]
    fn download_range_206_in_pieces() {
        let d = tmp("dl-206");
        let file = data();
        let len = file.len() as u64;
        let (base, log) = server(file.clone(), Box::new(move |_, r, _| ranged(len)(r)));
        let url = format!("{base}/download.aspx?tempauth=x");
        let mut seen = Vec::new();
        let out = download(&job(&d.0, &url, len), T, &AtomicBool::new(false), &mut |a, _| seen.push(a)).unwrap();
        let Outcome::Done(path) = out else { panic!("{out:?}") };
        assert_eq!(std::fs::read(&path).unwrap(), file);
        let ranges: Vec<_> = log.lock().unwrap().iter().map(|(_, r)| r.clone().unwrap()).collect();
        assert_eq!(ranges, ["bytes=0-131071", "bytes=131072-262143", "bytes=262144-307199"]);
        assert_eq!(seen.last(), Some(&len));
        // zweites Mal: aus dem Zwischenspeicher, ohne Netz
        assert_eq!(download(&job(&d.0, &url, len), T, &AtomicBool::new(false), &mut |_, _| ()).unwrap(), Outcome::Done(path));
        assert_eq!(log.lock().unwrap().len(), 3);
    }

    #[test]
    fn download_without_range_200_streams_the_whole_file_once() {
        let d = tmp("dl-200");
        let file = data();
        let len = file.len() as u64;
        let (base, log) = server(file.clone(), Box::new(move |_, _, _| (200, vec![], Some((0, len - 1)))));
        let url = format!("{base}/x");
        let out = download(&job(&d.0, &url, len), T, &AtomicBool::new(false), &mut |_, _| ()).unwrap();
        let Outcome::Done(path) = out else { panic!("{out:?}") };
        assert_eq!(std::fs::read(&path).unwrap(), file);
        assert_eq!(log.lock().unwrap().len(), 1, "ein Zug, keine Stücke");
    }

    #[test]
    fn download_429_waits_retry_after_then_goes_on() {
        let d = tmp("dl-429");
        let file = data();
        let len = file.len() as u64;
        let (base, log) = server(file.clone(), Box::new(move |n, r, _| if n == 1 { (429, vec![("Retry-After", "1".into())], None) } else { ranged(len)(r) }));
        let url = format!("{base}/x");
        let t0 = std::time::Instant::now();
        let out = download(&job(&d.0, &url, len), T, &AtomicBool::new(false), &mut |_, _| ()).unwrap();
        assert!(matches!(out, Outcome::Done(_)), "{out:?}");
        assert!(t0.elapsed() >= Duration::from_millis(950), "Retry-After abgewartet: {:?}", t0.elapsed());
        let ranges: Vec<_> = log.lock().unwrap().iter().map(|(_, r)| r.clone().unwrap()).collect();
        assert_eq!(ranges, ["bytes=0-131071", "bytes=131072-262143", "bytes=131072-262143", "bytes=262144-307199"]);
    }

    #[test]
    fn download_403_asks_for_a_new_address_and_resumes_there() {
        let d = tmp("dl-403");
        let file = data();
        let len = file.len() as u64;
        // alte Adresse gilt nur fürs erste Stück, die neue (`/neu`) für alles
        let (base, log) = server(file.clone(), Box::new(move |_, r, path| if path.starts_with("/alt") && r.is_some_and(|(a, _)| a > 0) { (403, vec![], None) } else { ranged(len)(r) }));
        let alt = format!("{base}/alt");
        assert_eq!(download(&job(&d.0, &alt, len), T, &AtomicBool::new(false), &mut |_, _| ()).unwrap(), Outcome::Expired(403));
        assert_eq!(status(&d.0, "f1@etag-1", "Scan Nord.laz").part, 128 * 1024, "Stück bleibt");
        let neu = format!("{base}/neu");
        let out = download(&job(&d.0, &neu, len), T, &AtomicBool::new(false), &mut |_, _| ()).unwrap();
        let Outcome::Done(path) = out else { panic!("{out:?}") };
        assert_eq!(std::fs::read(&path).unwrap(), file);
        let calls = log.lock().unwrap().clone();
        assert_eq!(calls.iter().filter(|(p, _)| p == "/neu").map(|(_, r)| r.clone().unwrap()).collect::<Vec<_>>(), ["bytes=131072-262143", "bytes=262144-307199"]);
    }

    #[test]
    fn download_cancel_stops_and_keeps_the_part() {
        let d = tmp("dl-cancel");
        let file = data();
        let len = file.len() as u64;
        let (base, log) = server(file, Box::new(move |_, r, _| ranged(len)(r)));
        let url = format!("{base}/x");
        let cancel = AtomicBool::new(false);
        let out = download(&job(&d.0, &url, len), T, &cancel, &mut |a, _| {
            if a >= 128 * 1024 {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap();
        assert_eq!(out, Outcome::Canceled);
        assert_eq!(log.lock().unwrap().len(), 1);
        assert_eq!(status(&d.0, "f1@etag-1", "Scan Nord.laz"), Status { path: None, part: 128 * 1024 });
    }

    #[test]
    fn download_gives_up_after_lasting_server_errors() {
        let d = tmp("dl-500");
        let (base, log) = server(data(), Box::new(|_, _, _| (500, vec![], None)));
        let url = format!("{base}/x");
        assert!(download(&job(&d.0, &url, 1000), T, &AtomicBool::new(false), &mut |_, _| ()).is_err());
        assert_eq!(log.lock().unwrap().len(), 4);
    }

    #[test]
    fn only_download_hosts_of_microsoft_365() {
        assert!(allowed_url("https://contoso.sharepoint.com/sites/P/_layouts/15/download.aspx?UniqueId=1&tempauth=x"));
        assert!(allowed_url("https://contoso-my.sharepoint.com/personal/x/_layouts/15/download.aspx?x"));
        assert!(allowed_url("https://public.dm.files.1drv.com/y4m?x"));
        assert!(allowed_url("http://127.0.0.1:4545/mock-download/d/i?tempauth=x"));
        assert!(!allowed_url("https://evil.example/x"));
        assert!(!allowed_url("https://sharepoint.com.evil.example/x"));
        assert!(!allowed_url("http://contoso.sharepoint.com/x"));
        assert!(!allowed_url("https://user@contoso.sharepoint.com/x"));
        assert!(!allowed_url("file:///etc/passwd"));
    }
}
