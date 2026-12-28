//! Zugänge der lokalen Schnittstelle: je Client ein zufälliges Token, gespeichert wird nur sein SHA-256-Hash
//! (`api-clients.json` im App-Datenordner). Das Token selbst sieht der Nutzer genau einmal (bzw. bekommt es die
//! stdio-Brücke nach der Freigabe und legt es im Schlüsselbund ab). Widerruf = Eintrag löschen.

use crate::i18n::tr;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const FILE: &str = "api-clients.json";
pub const TOKEN_PREFIX: &str = "bwp_";

/// Lesen bzw. zusätzlich Ändern
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Read,
    Write,
}

/// Welche Aufrufe in der App bestätigt werden müssen
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Confirm {
    /// jede Änderung
    #[default]
    All,
    /// nur Löschen
    Delete,
    /// nie (Skripte)
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub id: String,
    pub name: String,
    pub scopes: Vec<Scope>,
    #[serde(default)]
    pub confirm: Confirm,
    /// SHA-256 des Tokens (hex); nie nach außen gegeben
    #[serde(skip_serializing_if = "String::is_empty", default)]
    pub hash: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
    /// über die Freigabe beim ersten Verbinden entstanden (statt in den Einstellungen angelegt)
    #[serde(default)]
    pub paired: bool,
}

impl Client {
    /// Für die Oberfläche: ohne Hash
    pub fn public(&self) -> Self {
        Self { hash: String::new(), ..self.clone() }
    }
}

pub fn hash(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// 256 Bit Zufall, URL-sicher
pub fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(format!("{TOKEN_PREFIX}{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)))
}

pub fn new_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(format!("c{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

/// Vergleich ohne frühen Abbruch
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub struct ClientStore {
    file: PathBuf,
    pub list: Vec<Client>,
}

impl ClientStore {
    pub fn load(dir: &Path) -> Self {
        let file = dir.join(FILE);
        let list = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        Self { file, list }
    }

    pub fn save(&self) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(&self.list).map_err(|e| e.to_string())?;
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        crate::fsops::replace_file(&self.file, &json).map_err(|e| e.to_string())
    }

    /// Neuer Zugang; liefert ihn und das Token (nur jetzt im Klartext)
    pub fn create(&mut self, name: &str, scopes: Vec<Scope>, confirm: Confirm, paired: bool, now: String) -> Result<(Client, String), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err(tr("Name fehlt.", "Name missing.").into());
        }
        let token = new_token()?;
        let mut scopes = scopes;
        if scopes.contains(&Scope::Write) && !scopes.contains(&Scope::Read) {
            scopes.insert(0, Scope::Read);
        }
        if scopes.is_empty() {
            scopes.push(Scope::Read);
        }
        let client = Client { id: new_id()?, name: name.chars().take(80).collect(), scopes, confirm, hash: hash(&token), created_at: now, last_used_at: None, paired };
        self.list.push(client.clone());
        self.save()?;
        Ok((client, token))
    }

    pub fn find_by_token(&self, token: &str) -> Option<&Client> {
        if !token.starts_with(TOKEN_PREFIX) {
            return None;
        }
        let h = hash(token);
        self.list.iter().find(|c| same(&c.hash, &h))
    }

    pub fn update(&mut self, id: &str, name: Option<String>, scopes: Option<Vec<Scope>>, confirm: Option<Confirm>) -> Result<Client, String> {
        let c = self.list.iter_mut().find(|c| c.id == id).ok_or(tr("Zugang nicht gefunden.", "Connection not found."))?;
        if let Some(name) = name.filter(|n| !n.trim().is_empty()) {
            c.name = name.trim().chars().take(80).collect();
        }
        if let Some(mut scopes) = scopes {
            if !scopes.contains(&Scope::Read) {
                scopes.insert(0, Scope::Read);
            }
            c.scopes = scopes;
        }
        if let Some(confirm) = confirm {
            c.confirm = confirm;
        }
        let out = c.clone();
        self.save()?;
        Ok(out)
    }

    pub fn revoke(&mut self, id: &str) -> Result<(), String> {
        let before = self.list.len();
        self.list.retain(|c| c.id != id);
        if self.list.len() == before {
            return Err(tr("Zugang nicht gefunden.", "Connection not found.").into());
        }
        self.save()
    }

    /// Zuletzt benutzt (nur im Speicher; gespeichert wird beim nächsten Schreiben bzw. höchstens minütlich)
    pub fn touch(&mut self, id: &str, now: &str) -> bool {
        let Some(c) = self.list.iter_mut().find(|c| c.id == id) else { return false };
        let due = c.last_used_at.as_deref().is_none_or(|last| now.get(..16) != last.get(..16));
        c.last_used_at = Some(now.to_string());
        due
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("bergwork-api-clients-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn stores_only_the_hash_and_finds_by_token() {
        let d = dir("hash");
        let mut store = ClientStore::load(&d);
        let (client, token) = store.create("Skript", vec![Scope::Write], Confirm::None, false, "2026-11-11T10:00:00Z".into()).unwrap();
        assert!(token.starts_with(TOKEN_PREFIX));
        assert_eq!(token.len(), TOKEN_PREFIX.len() + 43);
        assert_eq!(client.scopes, vec![Scope::Read, Scope::Write]);
        let raw = std::fs::read_to_string(d.join(FILE)).unwrap();
        assert!(!raw.contains(&token), "Token darf nicht auf der Platte stehen");
        assert!(raw.contains(&hash(&token)));
        let again = ClientStore::load(&d);
        assert_eq!(again.find_by_token(&token).map(|c| c.id.clone()), Some(client.id.clone()));
        assert!(again.find_by_token("bwp_falsch").is_none());
        assert!(again.find_by_token("anderes").is_none());
        assert!(client.public().hash.is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn revoke_and_update() {
        let d = dir("revoke");
        let mut store = ClientStore::load(&d);
        let (a, token) = store.create("Claude", vec![Scope::Read], Confirm::All, true, "2026-11-11T10:00:00Z".into()).unwrap();
        let updated = store.update(&a.id, Some("Claude Code".into()), Some(vec![Scope::Write]), Some(Confirm::Delete)).unwrap();
        assert_eq!(updated.name, "Claude Code");
        assert_eq!(updated.scopes, vec![Scope::Read, Scope::Write]);
        assert_eq!(updated.confirm, Confirm::Delete);
        store.revoke(&a.id).unwrap();
        assert!(store.find_by_token(&token).is_none());
        assert!(store.revoke(&a.id).is_err());
        assert!(store.create("  ", vec![], Confirm::All, false, String::new()).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn touch_is_due_once_per_minute() {
        let d = dir("touch");
        let mut store = ClientStore::load(&d);
        let (a, _) = store.create("x", vec![], Confirm::All, false, String::new()).unwrap();
        assert!(store.touch(&a.id, "2026-11-11T10:00:01Z"));
        assert!(!store.touch(&a.id, "2026-11-11T10:00:40Z"));
        assert!(store.touch(&a.id, "2026-11-11T10:01:00Z"));
        std::fs::remove_dir_all(d).unwrap();
    }
}
