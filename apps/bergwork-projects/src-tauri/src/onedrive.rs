//! Vom OneDrive-Client synchronisierte Ordner erkennen. Windows: Registry
//! `HKCU\Software\SyncEngines\Providers\OneDrive\*` (Bibliotheks-Adresse `UrlNamespace` → `MountPoint`) und
//! `HKCU\Software\Microsoft\OneDrive\Accounts\*` (persönlicher OneDrive-Ordner), sonst Umgebungsvariablen
//! `OneDriveCommercial`/`OneDrive` und die üblichen Orte unter dem Benutzerordner.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncRoot {
    /// "onedrive" (persönlich) oder "sharepoint" (Bibliothek einer Site)
    pub kind: &'static str,
    pub label: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
}

fn label_of(path: &str) -> String {
    Path::new(path).file_name().map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned())
}

/// Ein Eintrag unter `SyncEngines\Providers\OneDrive`
#[cfg_attr(not(windows), allow(dead_code))]
pub fn from_provider(url: &str, mount: &str, library_type: &str) -> Option<SyncRoot> {
    if mount.trim().is_empty() {
        return None;
    }
    let personal = matches!(library_type.to_lowercase().as_str(), "mysite" | "personal") || url.contains("-my.sharepoint.com/personal/") || url.contains("d.docs.live.net");
    Some(SyncRoot {
        kind: if personal { "onedrive" } else { "sharepoint" },
        label: label_of(mount),
        path: mount.to_string(),
        url: (!url.trim().is_empty()).then(|| url.trim().trim_end_matches('/').to_string()),
        email: None,
        tenant: url.split("://").nth(1).and_then(|h| h.split('.').next()).map(|h| h.trim_end_matches("-my").to_string()),
    })
}

/// Gleiche Ordner nur einmal (Registry geht vor Umgebungsvariablen)
fn dedupe(list: Vec<SyncRoot>) -> Vec<SyncRoot> {
    let mut out: Vec<SyncRoot> = Vec::new();
    for root in list {
        let key = root.path.trim_end_matches(['\\', '/']).to_lowercase();
        if let Some(existing) = out.iter_mut().find(|r| r.path.trim_end_matches(['\\', '/']).to_lowercase() == key) {
            if existing.url.is_none() {
                existing.url = root.url;
            }
            if existing.email.is_none() {
                existing.email = root.email;
            }
        } else {
            out.push(root);
        }
    }
    out
}

fn env_roots() -> Vec<SyncRoot> {
    let mut out = Vec::new();
    for (var, kind) in [("OneDriveCommercial", "onedrive"), ("OneDriveConsumer", "onedrive"), ("OneDrive", "onedrive")] {
        if let Ok(path) = std::env::var(var) {
            if Path::new(&path).is_dir() {
                out.push(SyncRoot { kind, label: label_of(&path), path, url: None, email: None, tenant: None });
            }
        }
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    if let Some(home) = home {
        let mut candidates: Vec<PathBuf> = Vec::new();
        for dir in [home.clone(), home.join("Library").join("CloudStorage")] {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                candidates.extend(entries.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("OneDrive"))));
            }
        }
        for path in candidates {
            let path = path.to_string_lossy().into_owned();
            out.push(SyncRoot { kind: "onedrive", label: label_of(&path), path, url: None, email: None, tenant: None });
        }
    }
    out
}

#[cfg(windows)]
fn registry_roots() -> Vec<SyncRoot> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let mut out = Vec::new();
    if let Ok(providers) = hkcu.open_subkey(r"Software\SyncEngines\Providers\OneDrive") {
        for name in providers.enum_keys().flatten() {
            let Ok(key) = providers.open_subkey(&name) else { continue };
            let get = |v: &str| key.get_value::<String, _>(v).unwrap_or_default();
            if let Some(root) = from_provider(&get("UrlNamespace"), &get("MountPoint"), &get("LibraryType")) {
                out.push(root);
            }
        }
    }
    if let Ok(accounts) = hkcu.open_subkey(r"Software\Microsoft\OneDrive\Accounts") {
        for name in accounts.enum_keys().flatten() {
            let Ok(key) = accounts.open_subkey(&name) else { continue };
            let get = |v: &str| key.get_value::<String, _>(v).unwrap_or_default();
            let folder = get("UserFolder");
            if folder.is_empty() {
                continue;
            }
            let email = get("UserEmail");
            out.push(SyncRoot {
                kind: "onedrive",
                label: label_of(&folder),
                path: folder,
                url: None,
                email: (!email.is_empty()).then_some(email),
                tenant: None,
            });
        }
    }
    out
}

#[cfg(not(windows))]
fn registry_roots() -> Vec<SyncRoot> {
    Vec::new()
}

pub fn sync_roots() -> Vec<SyncRoot> {
    let mut list = registry_roots();
    list.extend(env_roots());
    dedupe(list)
}

/// Welche dieser Ordner gibt es, und steht etwas darin? Je Pfad 0 = fehlt, 1 = leerer Ordner, 2 = Ordner mit Inhalt
/// (bzw. nur online, noch nicht befüllt). Nur Pfade in einem Sync-Ordner des OneDrive-Clients (sonst 0), nur Metadaten
/// und höchstens der erste Eintrag – nichts wird heruntergeladen. Damit bestimmt die Oberfläche, welchen Ordner der
/// Bibliothek ein Sync-Eintrag abbildet (Unterordner-Sync, Verknüpfung in „Eigene Dateien“; src/domain/sync-scope.ts);
/// leere Ordner zählen schwächer, weil bis 0.1.20 falsch zugeordnete Projektordner leer angelegt wurden.
pub fn dir_states(paths: &[String], roots: &[SyncRoot]) -> Vec<u8> {
    use crate::fsops::{attr, attributes, inside, is_junk};
    paths
        .iter()
        .map(|p| {
            let path = Path::new(p);
            if !roots.iter().any(|r| inside(path, Path::new(&r.path))) {
                return 0;
            }
            match std::fs::metadata(path) {
                Ok(meta) if meta.is_dir() => {
                    if attributes(&meta) & attr::RECALL_ON_OPEN != 0 {
                        return 2;
                    }
                    let filled = std::fs::read_dir(path).is_ok_and(|mut it| it.any(|e| e.is_ok_and(|e| !is_junk(&e.file_name().to_string_lossy()))));
                    if filled { 2 } else { 1 }
                }
                _ => 0,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_provider_entries() {
        let lib = from_provider("https://kerbler.sharepoint.com/sites/Projekte/Shared Documents/", r"C:\Users\a\Kerbler & Partner\Projekte - Dokumente", "teamsite").unwrap();
        assert_eq!(lib.kind, "sharepoint");
        assert_eq!(lib.url.as_deref(), Some("https://kerbler.sharepoint.com/sites/Projekte/Shared Documents"));
        assert_eq!(lib.tenant.as_deref(), Some("kerbler"));
        let own = from_provider("https://kerbler-my.sharepoint.com/personal/a_kerbler_de/Documents/", r"C:\Users\a\OneDrive - Kerbler", "mysite").unwrap();
        assert_eq!(own.kind, "onedrive");
        assert_eq!(own.tenant.as_deref(), Some("kerbler"));
        assert!(from_provider("https://x", "  ", "teamsite").is_none());
    }

    #[test]
    fn merges_duplicates() {
        let a = SyncRoot { kind: "onedrive", label: "x".into(), path: r"C:\OneDrive - K".into(), url: Some("u".into()), email: None, tenant: None };
        let b = SyncRoot { email: Some("a@k.de".into()), url: None, path: r"c:\onedrive - k\".into(), ..a.clone() };
        let merged = dedupe(vec![a, b]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].email.as_deref(), Some("a@k.de"));
        assert_eq!(merged[0].url.as_deref(), Some("u"));
    }

    #[test]
    fn dir_states_only_inside_sync_roots() {
        let tmp = std::env::temp_dir().join(format!("bw-dirs-exist-{}", std::process::id()));
        let sync = tmp.join("KVG");
        std::fs::create_dir_all(sync.join("26-001 Neubau")).unwrap();
        std::fs::create_dir_all(tmp.join("Anderswo")).unwrap();
        let root = SyncRoot { kind: "sharepoint", label: "KVG".into(), path: sync.to_string_lossy().into_owned(), url: Some("https://t.sharepoint.com/sites/A/Shared Documents".into()), email: None, tenant: None };
        let probe = |p: &std::path::Path| p.to_string_lossy().into_owned();
        std::fs::write(sync.join("26-001 Neubau").join("plan.pdf"), b"x").unwrap();
        std::fs::create_dir_all(sync.join("Leer")).unwrap();
        std::fs::write(sync.join("Leer").join("desktop.ini"), b"x").unwrap();
        let got = dir_states(&[probe(&sync.join("26-001 Neubau")), probe(&sync.join("Leer")), probe(&sync.join("Extern").join("Projekte")), probe(&tmp.join("Anderswo")), probe(&sync.join("..").join("Anderswo"))], &[root]);
        assert_eq!(got, vec![2, 1, 0, 0, 0]);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
