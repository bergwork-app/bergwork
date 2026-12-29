//! Zustand der App als Datei im App-Datenordner: `state.json`, atomar ersetzt, dazu stündliche Sicherungen in
//! `backups/` (die letzten 24). Ist `state.json` beschädigt, wird die neueste lesbare Sicherung geladen.
//!
//! Inkrementell (docs/PERFORMANCE.md): Zwischen zwei Schnappschüssen hängt das Frontend je Speichern eine JSON-Zeile
//! mit fortlaufender Nummer `seq` an `state.journal` an. Ein Schnappschuss trägt die Nummer des letzten enthaltenen
//! Eintrags; danach bleiben im Journal nur jüngere Zeilen. Stammt der geladene Stand aus einer Sicherung, passt das
//! Journal nicht dazu und wird nicht geliefert.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::de::IgnoredAny;
use serde::Deserialize;

use crate::fsops::replace_file;

const KEEP: usize = 24;
/// Sicherungen vor einem Neubeginn ([`StateFile::keep`])
const KEEP_BEFORE: usize = 5;
const EVERY: Duration = Duration::from_secs(3600);
/// In einer Sicherung vor dem Neubeginn: wem der Stand gehört (Konto-Schlüssel „Mandant:Objekt-ID“, ohne Geheimnis)
const ACCOUNT_TAG: &str = "konto.txt";
/// Wiederherstellen beim nächsten Laden: Name der Sicherung (Prüfung An-/Abmeldung 20.11.2026, Befund 5)
const RESTORE_MARK: &str = "wiederherstellen.txt";

pub struct StateFile {
    dir: PathBuf,
    last_backup: Mutex<Option<SystemTime>>,
    /// Journal und Schnappschuss nacheinander (Anhängen und Kürzen dürfen sich nicht überholen)
    journal: Mutex<()>,
    /// Geladener Stand kam aus einer Sicherung (Journal gehört nicht dazu)
    from_backup: Mutex<bool>,
}

/// Für die Übertragung ans Fenster komprimieren (gzip, schnellste Stufe: 55 MB in ~0,1 s auf 8 MB; das Fenster
/// entpackt mit `DecompressionStream`). Leer bleibt leer.
pub fn gzip(bytes: &[u8]) -> Vec<u8> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut enc = flate2::write::GzEncoder::new(Vec::with_capacity(bytes.len() / 6), flate2::Compression::fast());
    enc.write_all(bytes).expect("gzip in den Speicher");
    enc.finish().expect("gzip in den Speicher")
}

/// Gültiger Zustand? Ein JSON-Objekt oder – Zeilenformat (src/platform/sections.ts) – mehrere Objekte, je Zeile eines:
/// die Hülle, danach große Bereiche. Geprüft ohne den Wertebaum aufzubauen (große Zustände).
fn is_object(bytes: &[u8]) -> bool {
    if bytes.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return false;
    }
    let mut values = serde_json::Deserializer::from_slice(bytes).into_iter::<IgnoredAny>();
    let mut count = 0;
    loop {
        match values.next() {
            None => return count > 0,
            Some(Ok(_)) if bytes[values.byte_offset() - 1] == b'}' => count += 1,
            Some(_) => return false,
        }
    }
}

/// Ordnereintrag auf die Platte: eine neu angelegte bzw. umbenannte Datei ist nach POSIX erst mit einem fsync ihres
/// Ordners auffindbar, auch wenn ihr Inhalt schon mit `sync_data`/`sync_all` geschrieben ist (Linux, Android). Windows:
/// Ordner lassen sich mit der Standardbibliothek nicht so öffnen; NTFS führt Anlegen und Umbenennen in seinem
/// Metadaten-Protokoll. Gebraucht vom Merker „Sendeaufruf abgesetzt“ (src/graph/exec.ts `mail.send`): Das Frontend
/// sendet erst, wenn `append` bzw. `save` zurückkommt.
#[cfg(unix)]
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::File::open(dir)?.sync_all()
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) -> std::io::Result<()> {
    Ok(())
}

fn readable(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    is_object(text.as_bytes()).then_some(text)
}

#[derive(Deserialize)]
struct Seq {
    seq: u64,
}

fn seq_of(line: &str) -> Option<u64> {
    serde_json::from_str::<Seq>(line).ok().map(|s| s.seq)
}

/// Kern der ersten Zeile: Hülle `{format, mode, state: {version, …}}` (src/platform/persist.ts) oder – alt – der Zustand
#[derive(Deserialize)]
struct Head {
    version: Option<u32>,
    state: Option<Core>,
}

#[derive(Deserialize)]
struct Core {
    version: Option<u32>,
}

/// Datenstand (`version`) eines gespeicherten Zustands
fn version_of(text: &str) -> Option<u32> {
    let head = serde_json::Deserializer::from_str(text).into_iter::<Head>().next()?.ok()?;
    head.state.and_then(|s| s.version).or(head.version)
}

/// Datenstand des Zustands im Datenordner `dir` – der Stand, den [`StateFile::load`] liefern würde (`state.json`, sonst die
/// neueste lesbare Sicherung), ohne etwas wiederherzustellen. Für den Rückweg (update.rs): liest die ältere Version ihn?
pub fn version_in(dir: &Path) -> Option<u32> {
    let store = StateFile::new(dir.to_path_buf());
    let text = readable(&store.file()).or_else(|| store.backup_files().iter().rev().find_map(|p| readable(p)))?;
    version_of(&text)
}

impl StateFile {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, last_backup: Mutex::new(None), journal: Mutex::new(()), from_backup: Mutex::new(false) }
    }

    fn file(&self) -> PathBuf {
        self.dir.join("state.json")
    }

    fn journal_file(&self) -> PathBuf {
        self.dir.join("state.journal")
    }

    fn backups(&self) -> PathBuf {
        self.dir.join("backups")
    }

    fn backup_files(&self) -> Vec<PathBuf> {
        let mut list: Vec<PathBuf> = std::fs::read_dir(self.backups())
            .map(|entries| entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect())
            .unwrap_or_default();
        list.sort();
        list
    }

    pub fn load(&self) -> Option<String> {
        self.apply_restore();
        if let Some(text) = readable(&self.file()) {
            *self.from_backup.lock().expect("state poisoned") = false;
            return Some(text);
        }
        let text = self.backup_files().iter().rev().find_map(|p| readable(p));
        *self.from_backup.lock().expect("state poisoned") = text.is_some();
        text
    }

    /// Journalzeilen nach dem Schnappschuss (leer, wenn der Stand aus einer Sicherung kam)
    pub fn journal(&self) -> String {
        let _guard = self.journal.lock().expect("journal poisoned");
        if *self.from_backup.lock().expect("state poisoned") {
            return String::new();
        }
        std::fs::read_to_string(self.journal_file()).unwrap_or_default()
    }

    /// Zeilen anhängen (jede Zeile ein JSON-Objekt mit `seq`)
    pub fn append(&self, bytes: &[u8]) -> std::io::Result<()> {
        let text = std::str::from_utf8(bytes).map_err(std::io::Error::other)?;
        if text.lines().filter(|l| !l.trim().is_empty()).any(|l| seq_of(l).is_none()) {
            return Err(std::io::Error::other("journal line without seq"));
        }
        let _guard = self.journal.lock().expect("journal poisoned");
        if self.restore_pending() {
            return Ok(());
        }
        std::fs::create_dir_all(&self.dir)?;
        let fresh = !self.journal_file().is_file();
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(self.journal_file())?;
        file.write_all(text.trim_end().as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_data()?;
        // neu angelegt (nach einem Schnappschuss): auch der Eintrag im Ordner
        if fresh {
            sync_dir(&self.dir)?;
        }
        Ok(())
    }

    /// Schnappschuss schreiben; mit `seq` danach im Journal nur jüngere Einträge behalten
    pub fn save(&self, bytes: &[u8], seq: Option<u64>) -> std::io::Result<()> {
        if !is_object(bytes) {
            return Err(std::io::Error::other("state is not a JSON object"));
        }
        let _guard = self.journal.lock().expect("journal poisoned");
        // Wiederherstellen ist angefordert: bis zum Neuladen nichts mehr überschreiben
        if self.restore_pending() {
            return Ok(());
        }
        std::fs::create_dir_all(&self.dir)?;
        self.backup_if_due()?;
        replace_file(&self.file(), bytes)?;
        // umbenannt: erst auf der Platte, dann das Journal kürzen (sonst fehlten nach einem Stromausfall Einträge)
        sync_dir(&self.dir)?;
        crate::applog::write("info", &format!("[speichern] Schnappschuss {} kB", bytes.len() / 1024));
        *self.from_backup.lock().expect("state poisoned") = false;
        match seq {
            Some(seq) => {
                let Ok(text) = std::fs::read_to_string(self.journal_file()) else { return Ok(()) };
                let rest: String = text.lines().filter(|l| seq_of(l).is_some_and(|n| n > seq)).map(|l| format!("{l}\n")).collect();
                if rest.is_empty() {
                    let _ = std::fs::remove_file(self.journal_file());
                    Ok(())
                } else {
                    replace_file(&self.journal_file(), rest.as_bytes())
                }
            }
            // ganzer Stand ohne Journal (ältere Oberfläche): Journal gilt nicht mehr
            None => match std::fs::remove_file(self.journal_file()) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            },
        }
    }

    /// Stand vor einem Neubeginn sichern (anderes Konto, aus dem lokalen Modus/Demo, unpassender Zustand):
    /// `backups/vorher-<Zeit>-<Anlass>/` mit `state.json` und `state.journal`; offene Sitzungen und die letzten [`KEEP_BEFORE`] übrigen bleiben.
    /// Liegt neben den stündlichen Sicherungen (wird beim Laden nicht als Rückfall genommen).
    /// `account`: Konto, dem der Stand gehört – dann kann er ihm später wieder angeboten werden ([`Self::kept_for`]).
    pub fn keep(&self, reason: &str, account: Option<&str>) -> std::io::Result<Option<PathBuf>> {
        let _guard = self.journal.lock().expect("journal poisoned");
        if !self.file().is_file() && !self.journal_file().is_file() {
            return Ok(None);
        }
        let reason: String = reason.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect();
        let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
        let dir = self.backups().join(format!("vorher-{}-{:09}-{reason}", stamp.as_secs(), stamp.subsec_nanos()));
        std::fs::create_dir_all(self.backups())?;
        std::fs::create_dir(&dir)?;
        let result = (|| -> std::io::Result<()> {
            for name in ["state.json", "state.journal"] {
                let from = self.dir.join(name);
                if name == "state.json" || from.try_exists()? {
                    let to = dir.join(name);
                    std::fs::copy(&from, &to)?;
                    std::fs::OpenOptions::new().write(true).open(to)?.sync_all()?;
                }
            }
            if let Some(a) = account.filter(|a| !a.is_empty()) {
                replace_file(&dir.join(ACCOUNT_TAG), a.as_bytes())?;
            }
            sync_dir(&dir)?;
            sync_dir(&self.backups())
        })();
        if let Err(e) = result {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e);
        }
        // Auch Sicherungen aus 0.1.105/106 schützen. Erst nach erfolgreicher Übernahme
        // oder ausdrücklichem Verwerfen darf die normale Rotation sie entfernen.
        let kept: Vec<_> = self.kept_dirs().into_iter().filter(|d| {
            let name = d.file_name().unwrap_or_default().to_string_lossy();
            !d.join(ACCOUNT_TAG).exists() || d.join("erledigt").exists() || !["-abmelden", "-anderes-konto", "-anderer-mandant"].iter().any(|suffix| name.ends_with(suffix))
        }).collect();
        for old in kept.iter().take(kept.len().saturating_sub(KEEP_BEFORE)) {
            let _ = std::fs::remove_dir_all(old);
        }
        Ok(Some(dir))
    }

    /// Sicherungen vor einem Neubeginn, älteste zuerst
    fn kept_dirs(&self) -> Vec<PathBuf> {
        let mut kept: Vec<PathBuf> = std::fs::read_dir(self.backups())
            .map(|entries| entries.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("vorher-"))).collect())
            .unwrap_or_default();
        kept.sort();
        kept
    }

    fn kept_of(&self, account: &str) -> Vec<PathBuf> {
        self.kept_dirs().into_iter().filter(|d| std::fs::read_to_string(d.join(ACCOUNT_TAG)).is_ok_and(|a| a.trim().eq_ignore_ascii_case(account.trim())) && d.join("state.json").is_file()).collect()
    }

    pub fn session_names(&self, account: &str) -> Vec<String> {
        self.kept_of(account).into_iter().filter(|d| !d.join("erledigt").exists()).filter_map(|d| Some(d.file_name()?.to_str()?.to_owned())).collect()
    }

    // Niemals einen vom Fenster gelieferten Pfad öffnen.
    fn session_dir(&self, account: &str, name: &str) -> std::io::Result<PathBuf> {
        self.kept_of(account).into_iter().find(|d| d.file_name().is_some_and(|n| n == name)).ok_or_else(|| std::io::ErrorKind::NotFound.into())
    }

    pub fn read_session(&self, account: &str, name: &str) -> std::io::Result<(String, String)> {
        let _guard = self.journal.lock().expect("journal poisoned");
        let dir = self.session_dir(account, name)?;
        let journal = dir.join("state.journal");
        Ok((std::fs::read_to_string(dir.join("state.json"))?, if journal.try_exists()? { std::fs::read_to_string(journal)? } else { String::new() }))
    }

    pub fn release_session(&self, account: &str, name: &str) -> std::io::Result<()> {
        let _guard = self.journal.lock().expect("journal poisoned");
        std::fs::write(self.session_dir(account, name)?.join("erledigt"), [])
    }

    /// Neueste Sicherung dieses Kontos: (Ordnername, Sekunden seit 1970)
    pub fn kept_for(&self, account: &str) -> Option<(String, u64)> {
        let dir = self.kept_of(account).pop()?;
        let name = dir.file_name()?.to_string_lossy().into_owned();
        let secs = name.strip_prefix("vorher-")?.split('-').next()?.parse().ok()?;
        Some((name, secs))
    }

    /// Neueste Sicherung dieses Kontos beim nächsten Laden zurückholen (die Oberfläche lädt danach neu; bis dahin
    /// überschreibt Speichern nichts mehr). `false` = keine da.
    pub fn restore_on_next_load(&self, account: &str) -> std::io::Result<bool> {
        let _guard = self.journal.lock().expect("journal poisoned");
        let Some((name, _)) = self.kept_for(account) else { return Ok(false) };
        std::fs::create_dir_all(&self.dir)?;
        std::fs::write(self.dir.join(RESTORE_MARK), name)?;
        Ok(true)
    }

    fn restore_pending(&self) -> bool {
        self.dir.join(RESTORE_MARK).is_file()
    }

    fn apply_restore(&self) {
        let _guard = self.journal.lock().expect("journal poisoned");
        let mark = self.dir.join(RESTORE_MARK);
        let Ok(name) = std::fs::read_to_string(&mark) else { return };
        let src = self.backups().join(name.trim());
        if let Some(text) = readable(&src.join("state.json")) {
            let ok = replace_file(&self.file(), text.as_bytes()).is_ok()
                && match std::fs::read(src.join("state.journal")) {
                    Ok(j) => replace_file(&self.journal_file(), &j).is_ok(),
                    Err(_) => std::fs::remove_file(self.journal_file()).is_ok() || !self.journal_file().exists(),
                };
            crate::applog::write("info", &format!("[zustand] Sicherung {} wiederhergestellt: {}", name.trim(), if ok { "ok" } else { "gescheitert" }));
        }
        let _ = std::fs::remove_file(mark);
    }

    /// Abmelden mit „Daten löschen“: Sicherungen dieses Kontos und die stündlichen Sicherungen (sie enthalten den Stand
    /// dieses Geräts) entfernen; Anzahl der gelöschten Einträge
    pub fn forget(&self, account: &str) -> usize {
        let _guard = self.journal.lock().expect("journal poisoned");
        let mut n = 0;
        for d in self.kept_of(account) {
            n += usize::from(std::fs::remove_dir_all(d).is_ok());
        }
        for f in self.backup_files() {
            n += usize::from(std::fs::remove_file(f).is_ok());
        }
        n
    }

    /// Vor dem Überschreiben: höchstens stündlich den bisherigen Stand sichern
    fn backup_if_due(&self) -> std::io::Result<()> {
        let mut last = self.last_backup.lock().expect("backup poisoned");
        let now = SystemTime::now();
        if last.is_some_and(|t| now.duration_since(t).unwrap_or_default() < EVERY) || !self.file().is_file() {
            return Ok(());
        }
        std::fs::create_dir_all(self.backups())?;
        let stamp = now.duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_secs();
        std::fs::copy(self.file(), self.backups().join(format!("state-{stamp}.json")))?;
        *last = Some(now);
        let files = self.backup_files();
        for old in files.iter().take(files.len().saturating_sub(KEEP)) {
            let _ = std::fs::remove_file(old);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-projects-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn reads_the_state_version_of_envelope_legacy_and_backup() {
        let dir = temp("version");
        assert_eq!(version_in(&dir), None);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(version_in(&dir), None);
        // Zeilenformat: Hülle mit dem Kern, danach Bereiche
        std::fs::write(dir.join("state.json"), "{\"format\":1,\"mode\":\"real\",\"state\":{\"me\":\"p1\",\"version\":3,\"projects\":[]},\"seq\":4}\n{\"k\":\"mails\",\"v\":[{\"version\":9}]}").unwrap();
        assert_eq!(version_in(&dir), Some(3));
        // altes Format: der Zustand selbst
        std::fs::write(dir.join("state.json"), "{\"version\":2,\"projects\":[]}").unwrap();
        assert_eq!(version_in(&dir), Some(2));
        // beschädigt: die neueste lesbare Sicherung zählt (wie `load`)
        std::fs::create_dir_all(dir.join("backups")).unwrap();
        std::fs::write(dir.join("backups").join("state-1.json"), "{\"format\":1,\"state\":{\"version\":2}}").unwrap();
        std::fs::write(dir.join("backups").join("state-2.json"), "{\"format\":1,\"state\":{\"version\":3}}").unwrap();
        std::fs::write(dir.join("state.json"), "{\"format\":1,\"sta").unwrap();
        assert_eq!(version_in(&dir), Some(3));
        assert!(!dir.join(RESTORE_MARK).exists());
    }

    #[test]
    fn separate_kept_sessions_443() {
        let dir = temp("sessions");
        let store = StateFile::new(dir.clone());
        for i in 0..7 {
            store.save(format!(r#"{{"seq":{i}}}"#).as_bytes(), Some(i)).unwrap();
            store.keep("abmelden", Some("t:a")).unwrap();
        }
        assert_eq!(store.kept_of("t:a").len(), 7);
        assert!(store.kept_of("t:b").is_empty());
        let names = store.session_names("t:a");
        assert_eq!(store.read_session("t:a", &names[0]).unwrap().0, r#"{"seq":0}"#);
        assert!(store.read_session("t:b", &names[0]).is_err());
        assert!(store.release_session("t:b", &names[0]).is_err());
        assert!(store.read_session("t:a", "../state.json").is_err());
        store.release_session("t:a", &names[0]).unwrap();
        assert_eq!(store.session_names("t:a"), names[1..]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keeps_state_before_a_fresh_start() {
        let dir = temp("keep");
        let store = StateFile::new(dir.clone());
        assert!(store.keep("konto", None).unwrap().is_none());
        store.save(b"{\"a\":1}", None).unwrap();
        store.append(b"{\"seq\":1}\n").unwrap();
        for _ in 0..7 {
            store.keep("konto-wechsel", None).unwrap();
            std::thread::sleep(Duration::from_millis(5));
        }
        let kept = store.keep("x/../y", None).unwrap().unwrap();
        assert!(kept.file_name().unwrap().to_string_lossy().ends_with("-xy"));
        assert_eq!(std::fs::read_to_string(kept.join("state.json")).unwrap(), "{\"a\":1}");
        assert!(kept.join("state.journal").is_file());
        let dirs = std::fs::read_dir(dir.join("backups")).unwrap().flatten().filter(|e| e.path().is_dir()).count();
        assert!(dirs <= KEEP_BEFORE, "{dirs}");
        // laden nimmt weiter state.json, nicht die Sicherung
        assert_eq!(store.load().unwrap(), "{\"a\":1}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn kept_state_of_an_account_comes_back_on_the_next_load_and_can_be_forgotten() {
        // Prüfung An-/Abmeldung 20.11.2026, Befund 5: Abmelden/Kontowechsel legte Stand und Ausstehendes beiseite,
        // gelesen wurde es nie wieder
        let dir = temp("restore");
        let store = StateFile::new(dir.clone());
        store.save(br#"{"wer":"alex"}"#, Some(0)).unwrap();
        store.append(br#"{"seq":1}"#).unwrap();
        store.keep("abmelden", Some("t-1:oid-alex")).unwrap().unwrap();
        std::thread::sleep(Duration::from_millis(1100));
        // danach arbeitet ein anderes Konto
        store.save(br#"{"wer":"it"}"#, Some(1)).unwrap();
        store.keep("anderes-konto", Some("t-1:oid-it")).unwrap().unwrap();
        assert!(store.kept_for("t-1:oid-alex").is_some());
        assert!(store.kept_for("t-1:oid-niemand").is_none());
        assert!(!store.restore_on_next_load("t-1:oid-niemand").unwrap());
        assert!(store.restore_on_next_load("T-1:OID-ALEX").unwrap());
        // bis zum Neuladen überschreibt nichts den Stand
        store.save(br#"{"wer":"leer"}"#, None).unwrap();
        store.append(br#"{"seq":9}"#).unwrap();
        assert_eq!(store.load().as_deref(), Some(r#"{"wer":"alex"}"#));
        assert_eq!(store.journal(), "{\"seq\":1}\n");
        assert!(!dir.join(RESTORE_MARK).exists());
        // Speichern geht wieder
        store.save(br#"{"wer":"alex2"}"#, None).unwrap();
        assert_eq!(store.load().as_deref(), Some(r#"{"wer":"alex2"}"#));
        // Daten löschen: Sicherungen dieses Kontos und stündliche weg, die des anderen bleiben
        assert!(store.forget("t-1:oid-alex") >= 1);
        assert!(store.kept_for("t-1:oid-alex").is_none());
        assert!(store.kept_for("t-1:oid-it").is_some());
        assert!(store.backup_files().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn gzip_roundtrip_for_the_window() {
        use std::io::Read;
        let json = format!("{{\"state\":[{}]}}", (0..5000).map(|i| format!("{{\"id\":\"m{i}\",\"body\":\"Grüße {i}\"}}")).collect::<Vec<_>>().join(","));
        let packed = gzip(json.as_bytes());
        assert!(packed.len() < json.len() / 4);
        let mut out = String::new();
        flate2::read::GzDecoder::new(&packed[..]).read_to_string(&mut out).unwrap();
        assert_eq!(out, json);
        assert!(gzip(b"").is_empty());
    }

    #[test]
    fn saves_atomically_with_backup_and_falls_back_when_broken() {
        let dir = temp("state");
        let store = StateFile::new(dir.clone());
        assert!(store.load().is_none());
        store.save(br#"{"n":1}"#, None).unwrap();
        store.save(br#"{"n":2}"#, None).unwrap();
        assert_eq!(store.load().as_deref(), Some(r#"{"n":2}"#));
        assert_eq!(store.backup_files().len(), 1, "erster Stand gesichert, danach erst nach einer Stunde wieder");
        assert!(store.save(b"kaputt", None).is_err(), "kein ungültiges JSON speichern");
        assert!(store.save(b"[1]", None).is_err(), "nur ein Objekt");
        // Zeilenformat: Hülle und Bereiche je Zeile ein Objekt
        store.save(b"{\"n\":3}\n{\"k\":\"mails\",\"v\":[]}", None).unwrap();
        assert_eq!(store.load().as_deref(), Some("{\"n\":3}\n{\"k\":\"mails\",\"v\":[]}"));
        assert!(store.save(b"{\"n\":3}\n[1]", None).is_err(), "jede Zeile ein Objekt");
        assert!(store.save(b"{\"n\":3}\n{\"k\":", None).is_err(), "abgeschnittene Zeile");
        store.save(br#"{"n":2}"#, None).unwrap();
        std::fs::write(dir.join("state.json"), "{abgeschnitten").unwrap();
        assert_eq!(store.load().as_deref(), Some(r#"{"n":1}"#));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn append_creates_the_journal_and_returns_after_sync() {
        let dir = temp("append-fresh");
        let store = StateFile::new(dir.clone());
        // ohne Ordner und ohne Journal: legt beides an, kehrt nach sync_data (und dem Ordner-fsync) zurück
        store.append(br#"{"seq":1,"patches":[{"sendAbgesetzt":"2026-11-27T18:00:00.000Z"}]}"#).unwrap();
        assert!(std::fs::read_to_string(dir.join("state.journal")).unwrap().contains("sendAbgesetzt"));
        store.append(br#"{"seq":2}"#).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("state.journal")).unwrap().lines().count(), 2);
        sync_dir(&dir).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Dauer von `append` (schreiben + `sync_data`), auf die `mail.send` vor `POST …/send` wartet (Wache 27.11.2026).
    /// Von Hand: `BERGWORK_MESS_DIR=<Ordner auf der echten Platte> cargo test --lib messe_append_dauer -- --ignored --nocapture`
    #[test]
    #[ignore = "Messung von Hand"]
    fn messe_append_dauer() {
        let base = std::env::var_os("BERGWORK_MESS_DIR").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = base.join(format!("bergwork-append-dauer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = StateFile::new(dir.clone());
        store.save(br#"{"seq":0}"#, Some(0)).unwrap();
        // Journal mit Inhalt wie zwischen zwei Schnappschüssen (100 Einträge, ~1 MB)
        let body = "x".repeat(10_000);
        let mut seq = 0u64;
        for _ in 0..100 {
            seq += 1;
            store.append(format!(r#"{{"seq":{seq},"patches":[{{"op":"replace","path":["mails",1,"body"],"value":"{body}"}}]}}"#).as_bytes()).unwrap();
        }
        let marker = |seq: u64| format!(r#"{{"seq":{seq},"patches":[{{"op":"replace","path":["mails",42,"sendAbgesetzt"],"value":"2026-11-27T19:00:00.000Z"}}]}}"#);
        let quantile = |v: &mut Vec<f64>, p: f64| {
            v.sort_by(f64::total_cmp);
            v[((v.len() - 1) as f64 * p).round() as usize]
        };
        let mut ms = Vec::new();
        for _ in 0..50 {
            std::thread::sleep(Duration::from_millis(20));
            seq += 1;
            let line = marker(seq);
            let t = std::time::Instant::now();
            store.append(line.as_bytes()).unwrap();
            ms.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        // neues Journal direkt nach einem Schnappschuss: Anlegen samt Ordner-fsync
        let mut fresh = Vec::new();
        for _ in 0..10 {
            store.save(format!(r#"{{"seq":{seq}}}"#).as_bytes(), Some(seq)).unwrap();
            seq += 1;
            let line = marker(seq);
            let t = std::time::Instant::now();
            store.append(line.as_bytes()).unwrap();
            fresh.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        let (m50, p95, max) = (quantile(&mut ms, 0.5), quantile(&mut ms, 0.95), quantile(&mut ms, 1.0));
        println!("append Merker, Journal ~1 MB, 50x: Median {m50:.2} ms, p95 {p95:.2} ms, max {max:.2} ms");
        let (f50, fmax) = (quantile(&mut fresh, 0.5), quantile(&mut fresh, 1.0));
        println!("append Merker, neues Journal, 10x: Median {f50:.2} ms, max {fmax:.2} ms");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn journal_follows_snapshots_and_is_dropped_for_backups() {
        let dir = temp("journal");
        let store = StateFile::new(dir.clone());
        store.save(br#"{"seq":0}"#, Some(0)).unwrap();
        store.append(b"{\"seq\":1,\"patches\":[]}\n{\"seq\":2}").unwrap();
        store.append(br#"{"seq":3}"#).unwrap();
        assert!(store.append(b"{\"kein\":1}").is_err(), "jede Zeile mit seq");
        assert_eq!(store.load().as_deref(), Some(r#"{"seq":0}"#));
        assert_eq!(store.journal().lines().count(), 3);
        // Schnappschuss bis 2: nur Eintrag 3 bleibt
        store.save(br#"{"seq":2}"#, Some(2)).unwrap();
        assert_eq!(store.journal(), "{\"seq\":3}\n");
        store.save(br#"{"seq":3}"#, Some(3)).unwrap();
        assert!(!dir.join("state.journal").exists());
        // Stand aus einer Sicherung: Journal gehört nicht dazu
        store.append(br#"{"seq":4}"#).unwrap();
        std::fs::write(dir.join("state.json"), "{kaputt").unwrap();
        assert!(store.load().is_some());
        assert_eq!(store.journal(), "");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
