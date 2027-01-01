//! Ablage des Refresh-Tokens: Schlüsselbund des Betriebssystems (Windows-Anmeldeinformationen, macOS/iOS-Schlüsselbund,
//! Linux Secret Service; Android: Keystore über src/mobile.rs). Ohne Schlüsselbund (Tests, Linux ohne Secret Service) nur im Speicher – dann ist
//! nach dem Neustart wieder eine Anmeldung nötig. Niemals unverschlüsselt auf die Platte.
//!
//! Windows-Anmeldeinformationen fassen höchstens 2560 Bytes (UTF-16, also 1280 Zeichen) je Eintrag; Refresh-Tokens
//! von Firmenkonten sind länger. Deshalb legt [`Chunked`] lange Werte in Stücken ab (`key#1`, `key#2`, … und unter
//! `key` nur die Anzahl) – unter Windows und Linux gleich, kurze Werte und alte Einzel-Einträge bleiben wie sie sind.
//! Auf dem Mac immer ein Eintrag, und einer, den auch die nächste Version lesen darf (crates/bergwork-mac/src/keychain.rs):
//! Ohne Apple-Konto ist jede Version für macOS ein anderes Programm, und macOS fragte sonst nach dem Update je Eintrag nach
//! dem Passwort.

use std::collections::HashMap;
use std::sync::Mutex;

pub trait TokenStore: Send + Sync {
    fn get(&self, key: &str) -> Option<String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str);
    /// Überlebt einen Neustart
    fn persistent(&self) -> bool;
}

#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl TokenStore for MemoryStore {
    fn get(&self, key: &str) -> Option<String> {
        self.0.lock().ok()?.get(key).cloned()
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.0.lock().map_err(|e| e.to_string())?.insert(key.into(), value.into());
        Ok(())
    }
    fn delete(&self, key: &str) {
        if let Ok(mut m) = self.0.lock() {
            m.remove(key);
        }
    }
    fn persistent(&self) -> bool {
        false
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub struct KeyringStore {
    service: String,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
impl KeyringStore {
    /// Nur, wenn der Schlüsselbund wirklich schreib- und lesbar ist
    pub fn probe(service: &str) -> Option<Self> {
        let store = Self { service: service.to_string() };
        let key = "probe";
        store.set(key, "1").ok()?;
        let ok = store.get(key).as_deref() == Some("1");
        store.delete(key);
        ok.then_some(store)
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, key).map_err(|e| e.to_string())
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
impl TokenStore for KeyringStore {
    fn get(&self, key: &str) -> Option<String> {
        self.entry(key).ok()?.get_password().ok()
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        if bergwork_mac::keychain::add(&self.service, key, value)? {
            return Ok(());
        }
        self.entry(key)?.set_password(value).map_err(|e| e.to_string())
    }
    fn delete(&self, key: &str) {
        if let Ok(e) = self.entry(key) {
            let _ = e.delete_credential();
        }
    }
    fn persistent(&self) -> bool {
        true
    }
}

/// Höchstens so viele UTF-16-Einheiten je Eintrag (Windows: 1280, mit Luft; Mac: keine Grenze, siehe Moduldoku)
pub const CHUNK_UNITS: usize = if cfg!(target_os = "macos") { usize::MAX } else { 1000 };
/// Kopf unter `key`, wenn der Wert in Stücken liegt (kommt in Tokens nicht vor: `#` und Leerzeichen)
const CHUNK_HEAD: &str = "#chunks ";

/// Teilt lange Werte auf mehrere Einträge des inneren Speichers auf (Windows-Grenze, siehe Moduldoku). Lesen und
/// Schreiben laufen nacheinander (Sperre): zwei gleichzeitige Erneuerungen mischten sonst Stücke zweier Tokens.
pub struct Chunked<S: TokenStore>(pub S, Mutex<()>);

impl<S: TokenStore> Chunked<S> {
    pub fn new(inner: S) -> Self {
        Self(inner, Mutex::new(()))
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.1.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn part(key: &str, i: usize) -> String {
        format!("{key}#{i}")
    }

    fn count(&self, key: &str) -> usize {
        self.0.get(key).and_then(|v| v.strip_prefix(CHUNK_HEAD).and_then(|n| n.parse().ok())).unwrap_or(0)
    }

    /// Stücke ab `from` löschen (auch verwaiste, falls die Anzahl einmal nicht mehr stimmt)
    fn delete_parts(&self, key: &str, from: usize, known: usize) {
        let mut i = from;
        while i <= known || self.0.get(&Self::part(key, i)).is_some() {
            self.0.delete(&Self::part(key, i));
            i += 1;
        }
    }
}

/// Höchstens `units` UTF-16-Einheiten je Stück, nur an Zeichengrenzen
fn split_units(value: &str, units: usize) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut start, mut n) = (0, 0);
    for (i, c) in value.char_indices() {
        if n + c.len_utf16() > units {
            parts.push(&value[start..i]);
            (start, n) = (i, 0);
        }
        n += c.len_utf16();
    }
    parts.push(&value[start..]);
    parts
}

impl<S: TokenStore> TokenStore for Chunked<S> {
    fn get(&self, key: &str) -> Option<String> {
        let _g = self.guard();
        let head = self.0.get(key)?;
        let Some(n) = head.strip_prefix(CHUNK_HEAD) else { return Some(head) };
        let n: usize = n.parse().ok()?;
        (1..=n).map(|i| self.0.get(&Self::part(key, i))).collect()
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        let _g = self.guard();
        let before = self.count(key);
        if value.encode_utf16().count() <= CHUNK_UNITS {
            self.0.set(key, value)?;
            self.delete_parts(key, 1, before);
            return Ok(());
        }
        let parts = split_units(value, CHUNK_UNITS);
        for (i, p) in parts.iter().enumerate() {
            self.0.set(&Self::part(key, i + 1), p)?;
        }
        self.0.set(key, &format!("{CHUNK_HEAD}{}", parts.len()))?;
        self.delete_parts(key, parts.len() + 1, before);
        Ok(())
    }
    fn delete(&self, key: &str) {
        let _g = self.guard();
        let n = self.count(key);
        self.0.delete(key);
        self.delete_parts(key, 1, n);
    }
    fn persistent(&self) -> bool {
        self.0.persistent()
    }
}

/// Bester verfügbarer Speicher dieses Geräts
pub fn best(service: &str) -> Box<dyn TokenStore> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if std::env::var_os("BERGWORK_AUTH_MEMORY_ONLY").is_none() {
        if let Some(k) = KeyringStore::probe(service) {
            return Box::new(Chunked::new(k));
        }
    }
    let _ = service;
    Box::new(MemoryStore::default())
}

/// Wie die Windows-Anmeldeinformationen: höchstens 2560 Bytes UTF-16 je Eintrag (keyring 3.6 `TooLong`, windows.rs)
#[cfg(test)]
#[derive(Default)]
pub(crate) struct WindowsLike(pub(crate) MemoryStore);

#[cfg(test)]
impl TokenStore for WindowsLike {
    fn get(&self, key: &str) -> Option<String> {
        self.0.get(key)
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        if value.encode_utf16().count() * 2 > 2560 {
            return Err("Attribute 'password' is longer than platform limit of 2560 chars".into());
        }
        self.0.set(key, value)
    }
    fn delete(&self, key: &str) {
        self.0.delete(key)
    }
    fn persistent(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_roundtrip() {
        let s = MemoryStore::default();
        assert!(s.get("a").is_none());
        s.set("a", "1").unwrap();
        assert_eq!(s.get("a").as_deref(), Some("1"));
        s.delete("a");
        assert!(s.get("a").is_none());
        assert!(!s.persistent());
    }

    fn entries(s: &Chunked<WindowsLike>) -> usize {
        (s.0).0 .0.lock().unwrap().len()
    }

    fn token(len: usize) -> String {
        "0.AXwA-abcDEF_123.".chars().cycle().take(len).collect()
    }

    #[test]
    fn windows_limit_without_chunks_fails() {
        // so scheiterte 0.1.5 unter Windows nach Stufe 1 (still)
        assert!(WindowsLike::default().set("refresh:x", &token(4000)).is_err());
    }

    #[test]
    fn long_token_roundtrip_in_chunks() {
        let s = Chunked::new(WindowsLike::default());
        let t = token(4000);
        s.set("refresh:x", &t).unwrap();
        assert_eq!(s.get("refresh:x").as_deref(), Some(t.as_str()));
        assert_eq!(entries(&s), 1 + 4, "Kopf plus 4 Stücke à ≤ 1000");
        assert!(s.persistent());
        // kürzer überschreiben: übrige Stücke weg
        let t2 = token(1500);
        s.set("refresh:x", &t2).unwrap();
        assert_eq!(s.get("refresh:x").as_deref(), Some(t2.as_str()));
        assert_eq!(entries(&s), 1 + 2);
        // kurz überschreiben: wieder ein einzelner Eintrag
        s.set("refresh:x", "kurz").unwrap();
        assert_eq!(s.get("refresh:x").as_deref(), Some("kurz"));
        assert_eq!(entries(&s), 1);
        // löschen räumt alle Stücke
        s.set("refresh:x", &t).unwrap();
        s.delete("refresh:x");
        assert!(s.get("refresh:x").is_none());
        assert_eq!(entries(&s), 0);
    }

    #[test]
    fn old_single_entries_stay_readable_and_probe_value_unchanged() {
        let s = Chunked::new(WindowsLike::default());
        (s.0).set("refresh:alt", "altes-token").unwrap();
        assert_eq!(s.get("refresh:alt").as_deref(), Some("altes-token"));
        // probe schreibt „1“: bleibt ein einzelner Eintrag
        s.set("probe", "1").unwrap();
        assert_eq!((s.0).get("probe").as_deref(), Some("1"));
        s.delete("probe");
        assert_eq!(entries(&s), 1);
    }

    #[test]
    fn concurrent_writes_never_mix_chunks() {
        // Befund 11 (20.11.2026): zwei Erneuerungen gleichzeitig – gelesen wird immer ein ganzes Token
        let s = std::sync::Arc::new(Chunked::new(WindowsLike::default()));
        let a: String = "A".repeat(3500);
        let b: String = "B".repeat(2600);
        std::thread::scope(|scope| {
            for v in [&a, &b] {
                let s = s.clone();
                scope.spawn(move || {
                    for _ in 0..200 {
                        s.set("k", v).unwrap();
                    }
                });
            }
            let s = s.clone();
            let (a, b) = (a.clone(), b.clone());
            scope.spawn(move || {
                for _ in 0..400 {
                    if let Some(v) = s.get("k") {
                        assert!(v == a || v == b, "gemischt: {} Zeichen", v.len());
                    }
                }
            });
        });
    }

    #[test]
    fn missing_chunk_reads_as_none_and_non_ascii_splits_safely() {
        let s = Chunked::new(WindowsLike::default());
        let t: String = "ä😀x".chars().cycle().take(3000).collect();
        s.set("k", &t).unwrap();
        assert_eq!(s.get("k").as_deref(), Some(t.as_str()));
        (s.0).delete("k#2");
        assert!(s.get("k").is_none(), "unvollständig = kein Token (neu anmelden), nie ein halbes");
    }
}
