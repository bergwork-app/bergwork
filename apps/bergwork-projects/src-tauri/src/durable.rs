//! Dauerhafte Kopie des `localStorage` der Webview (Android). Die Android-Webview verliert dort Schreibvorgänge, wenn
//! das System die App beendet: In ihrem LevelDB-Log lag eine Nullstrecke, beim Wiederherstellen verwirft LevelDB den
//! Rest des 32-KB-Blocks – Einträge danach (z. B. eine eben eingereihte Änderung) fehlen nach dem Neustart
//! (interne Notiz android-webview-localstorage-lost-on-kill). Die Seite spiegelt deshalb jeden Schreibvorgang
//! hierher (`src/platform/durable.ts`): je Schlüssel eine Datei, atomar und mit `sync_all` wie der Zustand.

use std::collections::HashMap;
use std::path::PathBuf;
use tauri::State;

/// Ordner der Kopie (`<App-Daten>/webstorage`)
pub struct Durable(pub PathBuf);

/// Dateiname eines Schlüssels: Hex der UTF-8-Bytes (Schlüssel enthalten `@`, `:` und `/`)
fn file_name(key: &str) -> String {
    key.bytes().map(|b| format!("{b:02x}")).collect::<String>() + ".v"
}

fn key_of(name: &str) -> Option<String> {
    let hex = name.strip_suffix(".v")?;
    if hex.len() % 2 != 0 {
        return None;
    }
    let bytes = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok()).collect::<Option<Vec<u8>>>()?;
    String::from_utf8(bytes).ok()
}

/// Alle gespeicherten Einträge (leer, solange noch nichts gespiegelt wurde)
pub fn read_all(dir: &std::path::Path) -> HashMap<String, String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return HashMap::new() };
    entries
        .flatten()
        .filter_map(|e| {
            let key = key_of(&e.file_name().to_string_lossy())?;
            Some((key, std::fs::read_to_string(e.path()).ok()?))
        })
        .collect()
}

/// Eintrag schreiben (`None` = löschen)
pub fn put(dir: &std::path::Path, key: &str, value: Option<&str>) -> std::io::Result<()> {
    let path = dir.join(file_name(key));
    match value {
        Some(v) => crate::fsops::replace_file(&path, v.as_bytes()),
        None => match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }
}

#[tauri::command]
pub async fn durable_all(store: State<'_, Durable>) -> Result<HashMap<String, String>, String> {
    let dir = store.0.clone();
    tauri::async_runtime::spawn_blocking(move || read_all(&dir)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn durable_put(store: State<'_, Durable>, key: String, value: Option<String>, absender: crate::seite::Absender) -> Result<(), String> {
    let dir = store.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // zweite Prüfung kurz vor dem Schreiben (#400): eine inzwischen abgelöste Seite überschreibt nichts mehr
        absender.noch_aktuell()?;
        put(&dir, &key, value.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_round_trip_and_values_persist() {
        let dir = std::env::temp_dir().join(format!("bergwork-durable-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read_all(&dir).is_empty());
        put(&dir, "bergwork-graph:delta:a.b@firma.example", Some("{\"x\":1}")).unwrap();
        put(&dir, "bergwork-graph:queue", Some("[]")).unwrap();
        put(&dir, "ä/ö:ü", Some("umlaut")).unwrap();
        put(&dir, "bergwork-graph:queue", Some("[{\"id\":\"op-1\"}]")).unwrap();
        let all = read_all(&dir);
        assert_eq!(all.len(), 3);
        assert_eq!(all["bergwork-graph:queue"], "[{\"id\":\"op-1\"}]");
        assert_eq!(all["ä/ö:ü"], "umlaut");
        put(&dir, "ä/ö:ü", None).unwrap();
        put(&dir, "gibt-es-nicht", None).unwrap();
        assert_eq!(read_all(&dir).len(), 2);
        // halbe Schreibvorgänge (Temp-Dateien) zählen nicht
        std::fs::write(dir.join(".7a.v.bergwork-part"), "x").unwrap();
        assert_eq!(read_all(&dir).len(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
