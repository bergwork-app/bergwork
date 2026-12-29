//! Protokoll-ZIP („Protokoll als ZIP speichern“ im Kontomenü und auf der Fehlerseite): alles, was man zur Fehlersuche
//! braucht, in einer Datei, die der Nutzer per Mail schicken kann – statt `%APPDATA%` von Hand zu packen.
//!
//! Inhalt: `app.log`, `app.1.log`, `auth.log` (schon beim Schreiben ohne Tokens/Mailadressen), `info.txt` (Version,
//! System, Dateien im Datenordner mit Größe), `konto.json` (Mandant, Kontoart, erteilte Berechtigungen – ohne Name,
//! Mailadresse, Benutzer-ID und ohne Tokens; Tokens liegen ohnehin nur im Schlüsselbund), `anmeldung.json`
//! (App-Registrierung: Client-ID, Mandant, Hosts – kein Geheimnis), `zustand.json` (Übersicht aus der Oberfläche: nur
//! Anzahlen, Arten und Fehlerstände, keine Inhalte), `anfragen.json` (Anfragen an Microsoft 365 je Stunde, Bereich und
//! Status samt den letzten Anfragen als Schablonen ohne IDs, Namen und Pfade, graph/anfragen.ts, #329). Nie dabei: `state.json`/`state.journal`, Sicherungen, Schlüsselbund.
//!
//! Geschwärzt beim Packen ([`redact`], das Protokoll im Datenordner bleibt lesbar): Namen in Anführungszeichen (Datei-,
//! Ordner-, Anhangsnamen wie „Bauantrag_Müller.pdf“ → „#3f9a1c.pdf“), Pfade (`C:\Users\…`, `\\server\…`,
//! `/home/…`) und URL-kodierte Mailadressen (`name%40firma.de`). Der Kurz-Hash bleibt je Name gleich, so lassen sich
//! Zeilen zum selben Namen noch zuordnen; die Endung bleibt für die Fehlersuche.
//!
//! Zeiten (#374): Die Protokollzeilen bleiben in UTC („…Z“, maschinenlesbar). Dateiname und „Erstellt“ in `info.txt`
//! stehen in Ortszeit; `info.txt` und die erste Zeile jeder Protokolldatei im ZIP nennen den Versatz zur Ortszeit beim
//! Erstellen. Den Versatz liefert die Oberfläche (`tzOffsetMin`, wie `-new Date().getTimezoneOffset()`).
//!
//! Die Datei landet in „Downloads“ (sonst Desktop, sonst Datenordner) und wird im Explorer markiert.

use std::io::Write;
use std::path::Path;
#[cfg(not(target_os = "android"))]
use std::path::PathBuf;

use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};
use serde_json::Value;
use tauri::AppHandle;
#[cfg(not(target_os = "android"))]
use tauri::Manager;
#[cfg(not(target_os = "android"))]
use tauri_plugin_opener::OpenerExt;

use crate::auth::MSA_TENANT_ID;
use sha2::{Digest, Sha256};

/// Protokolldateien, die geschwärzt hineinkommen (fehlende werden übersprungen): `app.log` … `app.6.log`, `auth.log`
fn logs() -> Vec<String> {
    let mut all = crate::applog::log_files();
    all.push(crate::auth::log::LOG_FILE.into());
    all
}
/// Ältere `app.N.log` nur, solange das ZIP darunter bleibt (Mailanhang; #330)
const ZIP_BUDGET: usize = 8 * 1024 * 1024;
/// Nie hineinpacken, auch nicht als Größe in `info.txt` (könnte Namen tragen): nur diese Einträge werden gelistet
const LISTED_PREFIX: [&str; 10] = ["app", "auth", "state", "backups", "update", "graph", "device-id", "trash-index", "api", "cache"];

/// Minimaler ZIP-Schreiber (Deflate, ohne Zip64 – Protokolle sind klein)
struct Zip {
    out: Vec<u8>,
    central: Vec<u8>,
    count: u16,
}

impl Zip {
    fn new() -> Self {
        Self { out: Vec::new(), central: Vec::new(), count: 0 }
    }

    fn add(&mut self, name: &str, data: &[u8]) {
        let mut crc = Crc::new();
        crc.update(data);
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        let _ = enc.write_all(data);
        let packed = enc.finish().unwrap_or_default();
        let offset = u32::try_from(self.out.len()).unwrap_or(u32::MAX);
        let (crc, packed_len, len) = (crc.sum(), u32::try_from(packed.len()).unwrap_or(u32::MAX), u32::try_from(data.len()).unwrap_or(u32::MAX));
        let name_len = u16::try_from(name.len()).unwrap_or(u16::MAX);
        // Bit 11: Dateiname UTF-8; feste DOS-Zeit 2026-01-01 (Inhalt trägt die echte Zeit)
        let (flags, method, time, date) = (0x0800u16, 8u16, 0u16, ((2026 - 1980) << 9 | 1 << 5 | 1) as u16);
        let mut local = Vec::new();
        local.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        for v in [20u16, flags, method, time, date] {
            local.extend_from_slice(&v.to_le_bytes());
        }
        for v in [crc, packed_len, len] {
            local.extend_from_slice(&v.to_le_bytes());
        }
        local.extend_from_slice(&name_len.to_le_bytes());
        local.extend_from_slice(&0u16.to_le_bytes());
        local.extend_from_slice(name.as_bytes());
        self.out.extend_from_slice(&local);
        self.out.extend_from_slice(&packed);

        let c = &mut self.central;
        c.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        for v in [20u16, 20, flags, method, time, date] {
            c.extend_from_slice(&v.to_le_bytes());
        }
        for v in [crc, packed_len, len] {
            c.extend_from_slice(&v.to_le_bytes());
        }
        for v in [name_len, 0, 0, 0, 0] {
            c.extend_from_slice(&v.to_le_bytes());
        }
        c.extend_from_slice(&0u32.to_le_bytes());
        c.extend_from_slice(&offset.to_le_bytes());
        c.extend_from_slice(name.as_bytes());
        self.count += 1;
    }

    fn len(&self) -> usize {
        self.out.len() + self.central.len()
    }

    fn finish(mut self) -> Vec<u8> {
        let start = u32::try_from(self.out.len()).unwrap_or(u32::MAX);
        let size = u32::try_from(self.central.len()).unwrap_or(u32::MAX);
        self.out.append(&mut self.central);
        self.out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        for v in [0u16, 0, self.count, self.count] {
            self.out.extend_from_slice(&v.to_le_bytes());
        }
        self.out.extend_from_slice(&size.to_le_bytes());
        self.out.extend_from_slice(&start.to_le_bytes());
        self.out.extend_from_slice(&0u16.to_le_bytes());
        self.out
    }
}

/// Kurz-Hash eines Namens, Endung (bis 5 Zeichen) bleibt: `Bauantrag_Müller.pdf` → `#3f9a1c.pdf`
fn pseudonym(name: &str) -> String {
    let hash = Sha256::digest(name.trim().as_bytes());
    let short: String = hash.iter().take(3).map(|b| format!("{b:02x}")).collect();
    let ext = name.trim().rsplit_once('.').map(|(_, e)| e).filter(|e| !e.is_empty() && e.len() <= 5 && e.chars().all(char::is_alphanumeric));
    ext.map_or_else(|| format!("#{short}"), |e| format!("#{short}.{e}"))
}

/// Paare von Anführungszeichen, deren Inhalt ein Name sein kann
const QUOTES: [(char, char); 5] = [('„', '“'), ('“', '”'), ('"', '"'), ('»', '«'), ('«', '»')];

/// Ein Pfad beginnt hier: `C:\`, `\\server`, `/home/`, `/Users/`, `/mnt/`, `/media/`, `/run/media/`
fn path_start(rest: &str) -> bool {
    let b = rest.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
        || rest.starts_with("\\\\")
        || ["/home/", "/Users/", "/mnt/", "/media/", "/run/media/", "/root/"].iter().any(|p| rest.starts_with(p))
}

/// Endet ein Pfad an Stelle `i`? Windows-Pfade dürfen Leerzeichen enthalten, enden aber vor `: `, ` (`, `, `, ` – `
fn path_ends(rest: &str, i: usize, ch: char, windows: bool) -> bool {
    if ch == '\n' || "\"'“”„»«)]|".contains(ch) {
        return true;
    }
    if !windows {
        return ch.is_whitespace();
    }
    // „OneDrive - Firma“ (Bindestrich) gehört zum Pfad, der Gedankenstrich der Protokollzeilen nicht
    [": ", " (", ", ", " – "].iter().any(|stop| rest[i..].starts_with(stop))
}

/// Graph-Pfadadressierung (`…/root:/Projekte/Plan.pdf:/content`, `…/items/<id>:/Name.pdf:/createUploadSession`):
/// Länge des Namens nach `:/` bis `:` bzw. `?`, wenn davor `root`, `approot` oder `items/<id>` steht (#330, A31)
fn graph_name_len(before: &str, rest: &str) -> Option<usize> {
    let after = rest.strip_prefix(":/").filter(|a| !a.starts_with('/'))?;
    let seg_start = before.rfind(['/', ' ']).map_or(0, |i| i + 1);
    let seg = &before[seg_start..];
    // Schablone `items/{item}:{path}:/content` (anfragen.json): `content` ist die Aktion, kein Name
    if seg.contains([':', '{']) {
        return None;
    }
    if !(seg == "root" || seg == "approot" || (!seg.is_empty() && before[..seg_start].ends_with("/items/"))) {
        return None;
    }
    // `"` beendet den Namen (JSON-Zeichenkette; in OneDrive-Namen nicht erlaubt) – sonst verliert anfragen.json sein `",`
    let len = after.find([':', '?', '\n', '"']).unwrap_or(after.len());
    let name = &after[..len];
    (len > 0 && len <= 400 && !name.starts_with('#') && name != "…").then_some(len)
}

/// Namen, Pfade und URL-kodierte Mailadressen in einem Protokolltext schwärzen (Zeilen bleiben)
pub fn redact(text: &str) -> String {
    redact_with(text, true)
}

/// Wie [`redact`]; `ascii_quotes = false` lässt "…" stehen (JSON wie `zustand.json`: dort sind es Schlüssel und Werte)
fn redact_with(text: &str, ascii_quotes: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    'outer: while let Some(c) = rest.chars().next() {
        if let Some(len) = graph_name_len(&out, rest) {
            out.push_str(":/");
            out.push_str(&pseudonym(&rest[2..2 + len]));
            rest = &rest[2 + len..];
            continue;
        }
        // Name in Anführungszeichen (höchstens 300 Zeichen, nicht über das Zeilenende)
        if let Some(&(_, close)) = QUOTES.iter().find(|(open, _)| *open == c && (ascii_quotes || c != '"')) {
            let inner = &rest[c.len_utf8()..];
            let line_end = inner.find('\n').unwrap_or(inner.len());
            if let Some(end) = inner[..line_end].find(close).filter(|&e| e > 0 && e <= 300) {
                let name = &inner[..end];
                // reine Zahlen, HTTP-Codes und kurze Kennungen ohne Buchstaben bleiben
                if name.chars().any(char::is_alphabetic) {
                    out.push(c);
                    out.push_str(&pseudonym(name));
                    out.push(close);
                    rest = &inner[end + close.len_utf8()..];
                    continue 'outer;
                }
            }
        }
        // Pfad: bis Zeilenende, Anführungszeichen oder Klammer zu; bei Unix-Pfaden auch bis Leerraum
        if path_start(rest) {
            let windows = !rest.starts_with('/');
            let end = rest.char_indices().find(|&(i, ch)| i > 0 && path_ends(rest, i, ch, windows)).map_or(rest.len(), |(i, _)| i);
            let path = rest[..end].trim_end_matches(['.', ',', ':', ';', ' ']);
            out.push_str(&format!("[pfad {}]", pseudonym(path)));
            rest = &rest[path.len()..];
            continue;
        }
        // URL-kodierte Mailadresse (`%40`): ganzes Wort ersetzen
        if c.is_alphanumeric() && (out.is_empty() || !out.ends_with(|p: char| p.is_alphanumeric() || "._%+-".contains(p))) {
            let word_end = rest.char_indices().find(|&(_, ch)| !(ch.is_alphanumeric() || "._%+-".contains(ch))).map_or(rest.len(), |(i, _)| i);
            let word = &rest[..word_end];
            if let Some(at) = word.to_ascii_lowercase().find("%40") {
                if at > 0 && word[at + 3..].contains('.') {
                    out.push_str("[mail]");
                    rest = &rest[word_end..];
                    continue;
                }
            }
            out.push_str(word);
            rest = &rest[word_end..];
            continue;
        }
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// Konto ohne Name, Mailadresse und Benutzer-ID: Mandant, Kontoart, Berechtigungen
fn account_summary(text: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(text).ok()?;
    let tenant = v.get("tenantId").and_then(Value::as_str).unwrap_or_default();
    Some(serde_json::json!({
        "tenantId": tenant,
        "kontoart": if tenant == MSA_TENANT_ID { "persönlich" } else { "Arbeitskonto" },
        "berechtigungen": v.get("scopes").cloned().unwrap_or(Value::Null),
    }))
}

fn listing(dir: &Path) -> String {
    let mut lines = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !LISTED_PREFIX.iter().any(|p| name.starts_with(p)) {
                continue;
            }
            let meta = e.metadata().ok();
            let kind = if meta.as_ref().is_some_and(std::fs::Metadata::is_dir) {
                format!("{} Einträge", std::fs::read_dir(e.path()).map(Iterator::count).unwrap_or(0))
            } else {
                format!("{} Bytes", meta.map_or(0, |m| m.len()))
            };
            lines.push(format!("  {name}: {kind}"));
        }
    }
    lines.sort();
    lines.join("\n")
}

/// Zeitpunkt des Exports: Sekunden seit 1970 (UTC) und Versatz der Ortszeit in Minuten (MEZ = 60, MESZ = 120)
#[derive(Clone, Copy)]
pub struct When {
    secs: u64,
    offset_min: Option<i32>,
}

impl When {
    /// Jetzt; Versatz von der Oberfläche, unplausible Werte (über ±14 h) gelten als unbekannt
    pub fn now(offset_min: Option<i32>) -> Self {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        Self::at(secs, offset_min)
    }

    pub fn at(secs: u64, offset_min: Option<i32>) -> Self {
        Self { secs, offset_min: offset_min.filter(|m| m.abs() <= 14 * 60) }
    }

    /// `2026-12-21 08:20:05Z`
    fn utc(self) -> String {
        crate::auth::log::stamp_at(self.secs)
    }

    /// `2026-12-21 09:20:05` in Ortszeit (ohne `Z`); ohne Versatz `None`
    fn local(self) -> Option<String> {
        let m = self.offset_min?;
        let secs = u64::try_from(i64::try_from(self.secs).ok()? + i64::from(m) * 60).ok()?;
        Some(crate::auth::log::stamp_at(secs).trim_end_matches('Z').to_string())
    }

    /// `UTC+1`, `UTC+5:30`, `UTC-3`, `UTC+0`
    fn offset_label(self) -> Option<String> {
        let m = self.offset_min?;
        let (sign, a) = (if m < 0 { '-' } else { '+' }, m.abs());
        Some(if a % 60 == 0 { format!("UTC{sign}{}", a / 60) } else { format!("UTC{sign}{}:{:02}", a / 60, a % 60) })
    }

    /// Hinweis zu den Protokollzeiten: `Zeiten in UTC (Ortszeit = UTC+1)`
    fn log_note(self) -> String {
        self.offset_label().map_or_else(|| "Zeiten in UTC (Ortszeit unbekannt)".into(), |o| format!("Zeiten in UTC (Ortszeit = {o})"))
    }

    /// `Erstellt:` in `info.txt`: `2026-12-21 09:20:05 Ortszeit (UTC+1), 2026-12-21 08:20:05Z`
    fn created(self) -> String {
        match (self.local(), self.offset_label()) {
            (Some(local), Some(o)) => format!("{local} Ortszeit ({o}), {}", self.utc()),
            _ => format!("{} (Ortszeit unbekannt)", self.utc()),
        }
    }

    /// Für den Dateinamen, in Ortszeit (ohne Versatz UTC): `2026-12-21-0920`
    fn file_stamp(self) -> String {
        let s = self.local().unwrap_or_else(|| self.utc());
        format!("{}-{}{}", &s[..10], &s[11..13], &s[14..16])
    }
}

/// ZIP-Inhalt aus dem Datenordner und der Übersicht der Oberfläche
pub fn build(dir: &Path, version: &str, summary: &str, requests: Option<&str>, when: When) -> Vec<u8> {
    let mut zip = Zip::new();
    let info = format!(
        "berg:work Projects {version}\nSystem: {} {}\nErstellt: {}\n{} – gilt für alle Protokolle (*.log) und alle Zeitpunkte mit „Z“\nDatenordner:\n{}\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        when.created(),
        when.log_note(),
        listing(dir)
    );
    zip.add("info.txt", info.as_bytes());
    // erste Zeile jeder Protokolldatei: der Versatz beim Erstellen (das Protokoll im Datenordner bleibt unverändert)
    let head = format!("# {}, Stand {}\n", when.log_note(), when.created());
    for name in logs() {
        if name.starts_with("app.") && name != crate::applog::LOG_FILE && zip.len() > ZIP_BUDGET {
            continue;
        }
        if let Ok(bytes) = std::fs::read(dir.join(&name)) {
            zip.add(&name, (head.clone() + &redact(&String::from_utf8_lossy(&bytes))).as_bytes());
        }
    }
    for (file, out) in [("graph-account.json", "konto.json"), ("graph-pending.json", "anmeldung-wartet.json")] {
        if let Some(v) = std::fs::read_to_string(dir.join(file)).ok().as_deref().and_then(account_summary) {
            zip.add(out, serde_json::to_string_pretty(&v).unwrap_or_default().as_bytes());
        }
    }
    if let Ok(text) = std::fs::read_to_string(dir.join("graph-auth.json")) {
        zip.add("anmeldung.json", text.as_bytes());
    }
    if let Ok(text) = std::fs::read_to_string(dir.join("update.json")) {
        zip.add("update.json", text.as_bytes());
    }
    // Übersicht aus der Oberfläche: dort schon ohne Inhalte gebaut, hier zur Sicherheit Mailadressen/Tokens weg
    let summary = redact_with(&crate::applog::clean_all(summary), false);
    zip.add("zustand.json", summary.as_bytes());
    // Anfrage-Last (#329): schon ohne IDs/Pfade gebaut, hier zur Sicherheit wie die Übersicht geschwärzt
    if let Some(requests) = requests {
        zip.add("anfragen.json", redact_with(&crate::applog::clean_all(requests), false).as_bytes());
    }
    zip.finish()
}

#[cfg(not(target_os = "android"))]
fn target_dir(app: &AppHandle, data: &Path) -> PathBuf {
    let p = app.path();
    #[cfg(desktop)]
    let dirs = [p.download_dir(), p.desktop_dir()];
    // Handy: kein Schreibtisch; Download-Ordner, sonst Datenordner der App
    #[cfg(mobile)]
    let dirs = [p.download_dir()];
    dirs.into_iter().flatten().find(|d| d.is_dir()).unwrap_or_else(|| data.to_path_buf())
}

/// Protokoll-ZIP speichern und im Explorer zeigen; gibt den Pfad zurück. `tz_offset_min`: Versatz der Ortszeit in
/// Minuten östlich von UTC (Oberfläche: `-new Date().getTimezoneOffset()`); fehlt er, steht alles in UTC
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn app_log_bundle(app: AppHandle, summary: String, requests: Option<String>, tz_offset_min: Option<i32>) -> Result<String, String> {
    let dir = crate::applog::data_dir().ok_or("kein Datenordner")?;
    let when = When::now(tz_offset_min);
    let bytes = build(&dir, &app.package_info().version.to_string(), &summary, requests.as_deref(), when);
    let name = format!("bergwork-protokoll-{}.zip", when.file_stamp());
    #[cfg(target_os = "android")]
    return crate::mobile::save_download(&app, &name, crate::uebergabe::Inhalt::Direkt(bytes.into()));
    #[cfg(not(target_os = "android"))]
    {
        let path = target_dir(&app, &dir).join(name);
        std::fs::write(&path, &bytes).map_err(|e| format!("{}: {e}", path.display()))?;
        crate::applog::write("info", &format!("[protokoll] ZIP gespeichert ({} Bytes)", bytes.len()));
        let _ = app.opener().reveal_item_in_dir(&path);
        Ok(path.to_string_lossy().to_string())
    }
}

/// Für „Fehlerbericht erstellen“ (Schnittstelle `bug_report`, features/api/ops/diagnose.ts): die Übersicht der Oberfläche
/// und die letzten `lines` Zeilen aus `app.log`, geschwärzt genau wie im Protokoll-ZIP. Nichts wird gespeichert oder
/// gesendet; die Oberfläche macht daraus Issue-Text und Link.
pub fn report_parts(dir: &Path, summary: &str, lines: usize) -> (String, Vec<String>) {
    let summary = redact_with(&crate::applog::clean_all(summary), false);
    let log = std::fs::read(dir.join(crate::applog::LOG_FILE)).map(|b| String::from_utf8_lossy(&b).to_string()).unwrap_or_default();
    let all: Vec<&str> = log.lines().collect();
    let tail = all[all.len().saturating_sub(lines.min(200))..].join("\n");
    (summary, redact(&tail).lines().map(str::to_string).collect())
}

#[derive(serde::Serialize)]
pub struct ReportParts {
    version: String,
    os: String,
    arch: String,
    summary: String,
    logs: Vec<String>,
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn app_report_parts(app: AppHandle, summary: String, lines: Option<usize>) -> Result<ReportParts, String> {
    let dir = crate::applog::data_dir().ok_or("kein Datenordner")?;
    let (summary, logs) = report_parts(&dir, &summary, lines.unwrap_or(60));
    Ok(ReportParts { version: app.package_info().version.to_string(), os: std::env::consts::OS.into(), arch: std::env::consts::ARCH.into(), summary, logs })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::DeflateDecoder;

    #[test]
    fn report_parts_are_redacted_like_the_zip() {
        let dir = std::env::temp_dir().join(format!("bw-report-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let log: String = (0..80).map(|i| format!("2026-12-21 info [x] Zeile {i}\n")).collect::<String>()
            + "2026-12-21 warn  [anhang] „Bauantrag_Müller.pdf“ nicht ladbar (HTTP 404)\n\
               2026-12-21 error [fs] Zugriff verweigert: C:\\Users\\Florian\\Kunde Huber\\Plan.dwg (os error 5)\n";
        std::fs::write(dir.join(crate::applog::LOG_FILE), log).unwrap();
        let (summary, lines) = report_parts(&dir, r#"{"fehler":"max.muster@firma.de /home/usr/Huber/a.txt"}"#, 10);
        let all = format!("{summary}\n{}", lines.join("\n"));
        for secret in ["Bauantrag", "Müller", "Florian", "Huber", "max.muster", "/home/usr"] {
            assert!(!all.contains(secret), "{secret} in {all}");
        }
        assert_eq!(lines.len(), 10);
        assert!(lines.last().unwrap().contains("(os error 5)"));
        std::fs::remove_dir_all(&dir).ok();
    }
    use std::io::Read;

    /// ZIP über das zentrale Verzeichnis lesen (wie ein Entpacker), CRC prüfen
    fn read_zip(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
        let u16_at = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]) as usize;
        let u32_at = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
        let end = bytes.len() - 22;
        assert_eq!(u32_at(end), 0x0605_4b50);
        let (count, mut at) = (u16_at(end + 10), u32_at(end + 16));
        let mut out = Vec::new();
        for _ in 0..count {
            assert_eq!(u32_at(at), 0x0201_4b50);
            let (crc, packed, len, name_len, extra, comment, offset) = (u32_at(at + 16), u32_at(at + 20), u32_at(at + 24), u16_at(at + 28), u16_at(at + 30), u16_at(at + 32), u32_at(at + 42));
            let name = String::from_utf8(bytes[at + 46..at + 46 + name_len].to_vec()).unwrap();
            assert_eq!(u32_at(offset), 0x0403_4b50);
            let data_at = offset + 30 + u16_at(offset + 26) + u16_at(offset + 28);
            let mut data = Vec::new();
            DeflateDecoder::new(&bytes[data_at..data_at + packed]).read_to_end(&mut data).unwrap();
            assert_eq!(data.len(), len);
            let mut c = Crc::new();
            c.update(&data);
            assert_eq!(c.sum() as usize, crc, "{name}");
            out.push((name, data));
            at += 46 + name_len + extra + comment;
        }
        out
    }

    #[test]
    fn bundles_logs_without_identity_or_state() {
        let dir = std::env::temp_dir().join(format!("bw-diagzip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("backups")).unwrap();
        std::fs::write(dir.join("app.log"), "2026-11-20 info  [start] ok\n2026-11-20 warn  [anhang] „Bauantrag_Müller.pdf“ nicht ladbar\n").unwrap();
        std::fs::write(dir.join("auth.log"), "2026-11-20 [login] Stufe 1 ok\n").unwrap();
        std::fs::write(dir.join("state.json"), r#"{"geheim":"Kundenmail Inhalt"}"#).unwrap();
        std::fs::write(
            dir.join("graph-account.json"),
            r#"{"name":"Florian Fischer","email":"florian@firma.de","tenantId":"t-1","userId":"u-1","scopes":["Mail.ReadWrite","Files.ReadWrite.All"]}"#,
        )
        .unwrap();
        let bytes = build(&dir, "0.1.11", r#"{"anzahl":{"mails":3},"hinweis":"chef@firma.de"}"#, None, When::at(1_797_841_205, Some(60)));
        let files = read_zip(&bytes);
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["info.txt", "app.log", "auth.log", "konto.json", "zustand.json"]);
        let text = |n: &str| String::from_utf8(files.iter().find(|(x, _)| x == n).unwrap().1.clone()).unwrap();
        let konto = text("konto.json");
        assert!(konto.contains("Files.ReadWrite.All") && konto.contains("t-1") && konto.contains("Arbeitskonto"), "{konto}");
        assert!(!konto.contains("Florian") && !konto.contains("florian@") && !konto.contains("u-1"), "{konto}");
        let all: String = files.iter().map(|(_, d)| String::from_utf8_lossy(d).to_string()).collect();
        assert!(!all.contains("Kundenmail") && !all.contains("chef@firma.de") && !all.contains("Bauantrag"), "{all}");
        assert!(text("app.log").contains("[start] ok") && text("app.log").contains(".pdf“ nicht ladbar"));
        let info = text("info.txt");
        assert!(info.contains("0.1.11") && info.contains("state.json:") && info.contains("backups: 0 Einträge"), "{info}");
        // #374: Erstellzeit in Ortszeit und UTC, Hinweis auf UTC in den Protokollen – in info.txt und oben in jedem Log
        assert!(info.contains("Erstellt: 2026-12-21 09:20:05 Ortszeit (UTC+1), 2026-12-21 08:20:05Z\n"), "{info}");
        assert!(info.contains("Zeiten in UTC (Ortszeit = UTC+1)"), "{info}");
        for log in ["app.log", "auth.log"] {
            assert!(text(log).starts_with("# Zeiten in UTC (Ortszeit = UTC+1), Stand 2026-12-21 09:20:05 Ortszeit"), "{}", text(log));
        }
        assert!(text("app.log").lines().nth(1).is_some_and(|l| l.starts_with("2026-11-20 info  [start] ok")), "{}", text("app.log"));
        assert!(text("zustand.json").contains("\"mails\":3"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn redacts_names_paths_and_encoded_mail_but_keeps_the_rest() {
        let log = "2026-11-21 warn  [anhang] Anhang ohne Inhalt „Bauantrag_Müller.pdf“: kein Anhang dieses Namens – nicht geschrieben\n\
                   2026-11-21 warn  [anhang] „Bauantrag_Müller.pdf“ nicht ladbar (HTTP 404)\n\
                   2026-11-21 error [fs] Zugriff verweigert: C:\\Users\\Florian\\OneDrive - Firma\\2024-017 Müller\\Plan.dwg (os error 5)\n\
                   2026-11-21 error [fs] \\\\nas\\projekte\\Kunde Huber\\a.pdf: nicht gefunden\n\
                   2026-11-21 info  [abgleich] /users/max.muster%40firma.de/messages: HTTP 200 in 120 ms\n\
                   2026-11-21 info  [watch] /home/usr/Projekte/Huber/x.txt geändert, Code \"429\"\n";
        let out = redact(log);
        for secret in ["Bauantrag", "Müller", "Florian", "Huber", "max.muster", "firma.de", "/home/usr"] {
            assert!(!out.contains(secret), "{secret} in {out}");
        }
        let tag = pseudonym("Bauantrag_Müller.pdf");
        assert!(tag.ends_with(".pdf") && tag.starts_with('#') && tag.len() == 11, "{tag}");
        // derselbe Name hat in beiden Zeilen dasselbe Kürzel
        assert_eq!(out.matches(&format!("„{tag}“")).count(), 2, "{out}");
        // Technisches bleibt: Zeitstempel, Stufen, HTTP-Codes, Fehlernummern, reine Zahlen in Anführungszeichen
        for kept in ["2026-11-21 warn  [anhang]", "(HTTP 404)", "(os error 5)", "HTTP 200 in 120 ms", "Code \"429\"", "[pfad #", "/messages", "[mail]"] {
            assert!(out.contains(kept), "{kept} fehlt in {out}");
        }
        assert_eq!(out.lines().count(), log.lines().count());
    }

    #[test]
    fn redacts_names_in_graph_path_addressing() {
        let log = "2026-12-17 warn  [hinweis] chat/x: POST /drives/b!abc/items/01XYZ:/Bauantrag Müller 2026.pdf:/createUploadSession: 400 invalidRequest\n\
                   2026-12-17 info  [graph] GET /me/drive/root:/Projekte/Huber Haus?$select=id: 404\n\
                   2026-12-17 info  [graph] GET users/…/drive/root:…:/children 200; https://graph.microsoft.com/v1.0/me 200\n";
        let out = redact(log);
        for secret in ["Bauantrag", "Müller", "Projekte", "Huber"] {
            assert!(!out.contains(secret), "{secret} in {out}");
        }
        assert!(out.contains(":/#") && out.contains(".pdf:/createUploadSession: 400 invalidRequest"), "{out}");
        assert!(out.contains("?$select=id: 404") && out.contains("root:…:/children") && out.contains("https://graph.microsoft.com/v1.0/me"), "{out}");
    }

    #[test]
    fn bundles_a_week_of_rotated_logs() {
        let dir = std::env::temp_dir().join(format!("bw-diagzip-woche-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // 7 Dateien zu 4 MB typischer Zeilen (ein Tag ≈ 2 MB): alle hinein, ZIP deutlich unter 10 MB
        let mut day = String::new();
        let mut n = 0u32;
        while day.len() < 4 * 1024 * 1024 {
            n += 1;
            day.push_str(&format!("2026-12-1{} 10:{:02}:{:02}Z info  [abgleich] drive: {} Projektordner per Delta, {} ms, JS-Heap {} MB\n", n % 7, n / 60 % 60, n % 60, n % 300, n % 9000, 800 + n % 500));
        }
        for f in crate::applog::log_files() {
            std::fs::write(dir.join(&f), &day).unwrap();
        }
        let bytes = build(&dir, "0.1.80", "{}", None, When::now(Some(60)));
        let names: Vec<String> = read_zip(&bytes).into_iter().map(|(n, _)| n).collect();
        for f in crate::applog::log_files() {
            assert!(names.contains(&f), "{f} fehlt in {names:?}");
        }
        assert!(bytes.len() < 10 * 1024 * 1024, "{} Bytes", bytes.len());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn requests_file_keeps_templates_and_redacts_leaks() {
        let dir = std::env::temp_dir().join(format!("bw-diagzip-req-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let requests = r#"{"jeBereich24h":{"projectsDrive":{"ok":12,"429":3}},"letzte":[{"m":"GET","tpl":"/drives/{drive}/items/{item}/children","area":"projectsDrive","key":"d:3kq9zx","s":429,"thr":true,"ra":30},{"tpl":"/home/usr/Projekte/Huber/x.txt","s":0,"hinweis":"chef@firma.de"}]}"#;
        let files = read_zip(&build(&dir, "0.1.80", "{}", Some(requests), When::now(None)));
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["info.txt", "zustand.json", "anfragen.json"]);
        let text = String::from_utf8(files.iter().find(|(n, _)| n == "anfragen.json").unwrap().1.clone()).unwrap();
        for kept in ["/drives/{drive}/items/{item}/children", "\"projectsDrive\"", "d:3kq9zx", "\"ra\":30", "\"429\":3"] {
            assert!(text.contains(kept), "{kept} fehlt in {text}");
        }
        for secret in ["Huber", "/home/usr", "chef@firma.de"] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn requests_file_stays_valid_json_with_path_addressing() {
        // Abnahme 0.1.81: `…/items/{item}:{path}:/content",` verlor `",` (Name lief bis Zeilenende) → kein JSON mehr
        let dir = std::env::temp_dir().join(format!("bw-diagzip-json-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let requests = "{\"letzte\":[\n {\"m\":\"PUT\",\"tpl\":\"/drives/{drive}/items/{item}:{path}:/content\",\"s\":201},\n {\"m\":\"POST\",\"tpl\":\"/drives/{drive}/items/{item}:{path}:/createUploadSession\",\"auto\":\"6yn52w\"},\n {\"tpl\":\"/drives/b!x/items/01AB:/Plan Huber.pdf\",\"s\":404},\n {\"tpl\":\"/me/drive/root:/Projekte/Huber Haus\",\"s\":404}\n]}";
        let files = read_zip(&build(&dir, "0.1.81", "{}", Some(requests), When::now(Some(120))));
        let text = String::from_utf8(files.iter().find(|(n, _)| n == "anfragen.json").unwrap().1.clone()).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("kein JSON: {e}\n{text}"));
        assert_eq!(v["letzte"].as_array().map(|a| a.len()), Some(4), "{text}");
        for kept in ["{item}:{path}:/content", "{item}:{path}:/createUploadSession", "6yn52w"] {
            assert!(text.contains(kept), "{kept} fehlt in {text}");
        }
        assert!(!text.contains("Huber"), "{text}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stamp_for_file_name() {
        let s = When::now(Some(60)).file_stamp();
        assert_eq!(s.len(), 15, "{s}");
        assert!(!s.contains(':') && !s.contains(' '));
        // #374: Dateiname in Ortszeit – 08:20Z ist in MEZ 09:20, in MESZ 10:20; ohne Versatz bleibt UTC
        assert_eq!(When::at(1_797_841_205, Some(60)).file_stamp(), "2026-12-21-0920");
        assert_eq!(When::at(1_797_841_205, Some(120)).file_stamp(), "2026-12-21-1020");
        assert_eq!(When::at(1_797_841_205, None).file_stamp(), "2026-12-21-0820");
        // Datumsgrenze: Silvester 23:30Z ist in MEZ schon Neujahr
        assert_eq!(When::at(1_798_759_800, Some(60)).file_stamp(), "2027-01-01-0030");
        assert_eq!(When::at(1_798_759_800, Some(-300)).file_stamp(), "2026-12-31-1830");
        // Unplausibler Versatz gilt als unbekannt
        assert_eq!(When::at(1_797_841_205, Some(24 * 60)).file_stamp(), "2026-12-21-0820");
    }

    #[test]
    fn offset_labels_and_notes() {
        let at = |m| When::at(1_797_841_205, m);
        assert_eq!(at(Some(60)).created(), "2026-12-21 09:20:05 Ortszeit (UTC+1), 2026-12-21 08:20:05Z");
        assert_eq!(at(Some(330)).offset_label().as_deref(), Some("UTC+5:30"));
        assert_eq!(at(Some(-180)).offset_label().as_deref(), Some("UTC-3"));
        assert_eq!(at(Some(0)).log_note(), "Zeiten in UTC (Ortszeit = UTC+0)");
        assert_eq!(at(None).log_note(), "Zeiten in UTC (Ortszeit unbekannt)");
        assert_eq!(at(None).created(), "2026-12-21 08:20:05Z (Ortszeit unbekannt)");
    }
}
