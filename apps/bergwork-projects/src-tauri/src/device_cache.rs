//! Zwischenkopien von Dateien auf tragbaren Geräten (#263, Rückmeldung 27.11.2026: Dateien eines angesteckten
//! Messgeräts am Rechner ansehen): Vorschau und Öffnen lesen eine Kopie auf der Platte, weil
//! ein Gerät ohne Laufwerksbuchstaben (MTP/WPD, Shell-Namensraum) keinen Pfad hat.
//!
//! - Ort: `<Temp>/bergwork-vorschau/geraete/<Gerät>/<Datei+Stand>/<Name>` – unter dem Vorschau-Ordner, den die
//!   Vorschau ohnehin lesen darf ([`crate::preview`]); Gerät und Datei als Hash, keine Namen im Pfad außer dem
//!   Dateinamen selbst (Programme zeigen ihn an).
//! - Stand = Änderungszeit + Größe aus der Geräteliste: eine neue Fassung auf dem Gerät gibt einen neuen Platz.
//! - Fertig ist eine Kopie erst nach dem Umbenennen des `.part`-Ordners (abgebrochenes Kopieren zählt nie als Treffer).
//! - Aufräumen: je Gerät beim Abziehen ([`Cache::keep_only`]), alles beim Start und beim Ende der App ([`Cache::clear`]).

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

pub struct Cache {
    root: PathBuf,
}

/// Kurzer Hash (16 Hex-Zeichen) für Ordnernamen
fn short(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

impl Cache {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// Der Ordner der App (unter dem Vorschau-Ordner)
    pub fn standard() -> Self {
        Self::new(crate::preview::temp_dir().join("geraete"))
    }

    fn device_dir(&self, device: &str) -> PathBuf {
        // Groß-/Kleinschreibung der Shell-Pfade wechselt je nach Aufruf; dasselbe Gerät = derselbe Ordner
        self.root.join(short(&device.to_lowercase()))
    }

    /// Platz einer Datei: Gerät + relativer Pfad + Stand (Änderungszeit, Größe)
    pub fn slot(&self, device: &str, path: &[String], modified: Option<u64>, size: Option<u64>) -> PathBuf {
        let key = format!("{}\u{1f}{}\u{1f}{}", path.join("\u{1f}"), modified.unwrap_or(0), size.unwrap_or(0));
        self.device_dir(device).join(short(&key))
    }

    /// Fertige Kopie in `slot` (genau eine Datei), sonst None
    pub fn cached(slot: &Path) -> Option<PathBuf> {
        let mut files = std::fs::read_dir(slot).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_file());
        let first = files.next()?;
        files.next().is_none().then_some(first)
    }

    /// Kopie anlegen: `copy` schreibt in einen frischen Ordner und liefert die Namen dort; danach wird er zu `slot`.
    /// Lief ein zweiter Aufruf schneller, gilt dessen Kopie.
    pub fn store<E>(slot: &Path, copy: impl FnOnce(&Path) -> Result<Vec<String>, E>) -> Result<PathBuf, StoreError<E>> {
        if let Some(hit) = Self::cached(slot) {
            return Ok(hit);
        }
        let parent = slot.parent().ok_or(StoreError::Io("no parent".into()))?;
        std::fs::create_dir_all(parent).map_err(|e| StoreError::Io(e.to_string()))?;
        let part = parent.join(format!("{}.part-{}-{}", slot.file_name().and_then(|n| n.to_str()).unwrap_or("x"), std::process::id(), nanos()));
        std::fs::create_dir_all(&part).map_err(|e| StoreError::Io(e.to_string()))?;
        let names = match copy(&part) {
            Ok(n) => n,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&part);
                return Err(StoreError::Copy(e));
            }
        };
        if names.len() != 1 || !part.join(&names[0]).is_file() {
            let _ = std::fs::remove_dir_all(&part);
            return Err(StoreError::Io("no file".into()));
        }
        if std::fs::rename(&part, slot).is_err() {
            // schon da (paralleler Aufruf): dessen Kopie nehmen
            let _ = std::fs::remove_dir_all(&part);
        }
        Self::cached(slot).ok_or(StoreError::Io("missing".into()))
    }

    /// Nur die Kopien steckender Geräte behalten (Abziehen räumt auf)
    pub fn keep_only(&self, devices: &[String]) {
        let keep: std::collections::HashSet<String> = devices.iter().map(|d| short(&d.to_lowercase())).collect();
        for e in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            if !keep.contains(&e.file_name().to_string_lossy().into_owned()) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }

    /// Alles weg (Start, Ende der App)
    pub fn clear(&self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[derive(Debug)]
pub enum StoreError<E> {
    Copy(E),
    Io(String),
}

fn nanos() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cache(tag: &str) -> Cache {
        let root = std::env::temp_dir().join(format!("bw-geraete-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        Cache::new(root)
    }

    fn put(name: &'static str, text: &'static str) -> impl FnOnce(&Path) -> Result<Vec<String>, String> {
        move |dir: &Path| {
            std::fs::write(dir.join(name), text).map_err(|e| e.to_string())?;
            Ok(vec![name.to_string()])
        }
    }

    #[test]
    fn slot_haengt_an_geraet_pfad_und_stand() {
        let c = cache("slot");
        let p = vec!["SID-{10001,,1}".to_string(), "Aufnahme.csv".to_string()];
        let a = c.slot("::{20D04FE0}\\\\?\\USB#A", &p, Some(1), Some(10));
        assert_eq!(a, c.slot("::{20d04fe0}\\\\?\\usb#a", &p, Some(1), Some(10)), "Groß-/Kleinschreibung des Geräts egal");
        assert_ne!(a, c.slot("::{20D04FE0}\\\\?\\USB#A", &p, Some(2), Some(10)), "neue Fassung = neuer Platz");
        assert_ne!(a, c.slot("::{20D04FE0}\\\\?\\USB#A", &p, Some(1), Some(11)));
        assert_ne!(a, c.slot("::{20D04FE0}\\\\?\\USB#B", &p, Some(1), Some(10)));
        assert!(!a.to_string_lossy().contains("Aufnahme"), "keine Namen im Ordnerpfad");
    }

    #[test]
    fn kopie_einmal_dann_treffer() {
        let c = cache("store");
        let slot = c.slot("dev", &["a.txt".into()], Some(1), Some(3));
        let first = Cache::store(&slot, put("a.txt", "abc")).unwrap();
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "abc");
        // zweiter Aufruf kopiert nicht noch einmal
        let again = Cache::store(&slot, |_: &Path| -> Result<Vec<String>, String> { panic!("nicht erneut kopieren") }).unwrap();
        assert_eq!(first, again);
        c.clear();
    }

    #[test]
    fn abgebrochene_kopie_zaehlt_nicht() {
        let c = cache("part");
        let slot = c.slot("dev", &["b.txt".into()], None, None);
        let err = Cache::store(&slot, |dir: &Path| -> Result<Vec<String>, String> {
            std::fs::write(dir.join("b.txt"), "halb").unwrap();
            Err("Gerät abgezogen".into())
        });
        assert!(matches!(err, Err(StoreError::Copy(_))));
        assert!(Cache::cached(&slot).is_none());
        // kein .part-Ordner bleibt liegen
        let left: Vec<_> = std::fs::read_dir(slot.parent().unwrap()).unwrap().flatten().collect();
        assert!(left.is_empty(), "{left:?}");
        c.clear();
    }

    #[test]
    fn abziehen_raeumt_nur_dieses_geraet() {
        let c = cache("keep");
        let a = c.slot("A", &["x".into()], None, None);
        let b = c.slot("B", &["y".into()], None, None);
        Cache::store(&a, put("x", "1")).unwrap();
        Cache::store(&b, put("y", "2")).unwrap();
        c.keep_only(&["a".to_string()]);
        assert!(Cache::cached(&a).is_some(), "steckendes Gerät bleibt");
        assert!(Cache::cached(&b).is_none(), "abgezogenes Gerät weg");
        c.clear();
        assert!(!c.root.exists());
    }

    /// Auf Windows mit dem ZIP-Ersatz (#263, wie #233): ein ZIP-Ordner ist für die Shell ein Ordner ohne Pfad – Datei
    /// daraus über denselben Kopierweg wie vom Gerät in die Zwischenkopie, zweiter Aufruf ist ein Treffer, Abziehen
    /// räumt auf. `cargo test -- --ignored win_zip_zwischenkopie` (Pfad zum ZIP in `Q263_ZIP`)
    #[cfg(windows)]
    #[test]
    #[ignore = "nur auf Windows mit ZIP (Q263_ZIP)"]
    fn win_zip_zwischenkopie() {
        let zip = std::env::var("Q263_ZIP").expect("Q263_ZIP");
        let c = cache("zip");
        let path = vec!["Messprotokoll.txt".to_string()];
        let slot = c.slot(&zip, &path, Some(1), Some(14));
        let t = std::time::Instant::now();
        // derselbe Kopierweg wie copy_out, ohne die Prüfung „steckt in der Geräteliste“ (ein ZIP ist kein Gerät)
        let copy = |dir: &Path| {
            let (zip, path, dir) = (zip.clone(), path.clone(), dir.to_path_buf());
            crate::devices::win::sta(move || crate::devices::win::root(&zip).and_then(|root| crate::devices::win::copy_out_at(&root, &[path], &dir)))
        };
        let file = Cache::store(&slot, copy).map_err(|e| format!("{e:?}")).unwrap();
        println!("Zwischenkopie in {} ms: {}", t.elapsed().as_millis(), file.display());
        assert_eq!(std::fs::read_to_string(&file).unwrap().trim(), "Messprotokoll");
        let again = Cache::store(&slot, |_: &Path| -> Result<Vec<String>, crate::devices::Fail> { panic!("nicht erneut kopieren") }).unwrap();
        assert_eq!(file, again);
        c.keep_only(&[]);
        assert!(Cache::cached(&slot).is_none(), "abgezogen = weg");
        c.clear();
    }
}
