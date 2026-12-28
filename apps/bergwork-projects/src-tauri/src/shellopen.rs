//! Aufrufe von Windows an berg:work (#248, Rückmeldung 27.11.2026: die App als Standardprogramm für Dateien, Mail und
//! Kalender anbieten): als Standard-App für `mailto:`, `webcal:`, `.ics`, `.vcf` (Installer:
//! installer/hooks.nsh) und aus dem Explorer-Rechtsklick („In berg:work öffnen“, „Im Projekt öffnen“).
//!
//! Die Befehlszeilen tragen ein eigenes Kennzeichen, damit nichts geraten wird:
//! - `--bw-url <url>`      mailto:/webcal:/webcals:
//! - `--bw-file <pfad>`    .ics/.vcf/.eml/.msg (Standard-App bzw. „Öffnen mit“)
//! - `--bw-open <pfad>`    Ordner/Laufwerk/Datei in berg:work zeigen (Dieser PC bzw. Ablage)
//! - `--bw-project <pfad>` dasselbe im Projekt, zu dem der Ordner gehört
//!
//! Läuft berg:work schon, reicht das Einzelstart-Plugin die Befehlszeile weiter ([`accept`]). Die Seite holt die
//! Aufträge ab ([`shell_open_take`]) bzw. wird mit `shell-open` geweckt. Dateiinhalte gibt es nur für Pfade, die so
//! angekommen sind ([`shell_open_read`]). Protokoll ohne Pfade und Adressen.

use serde::Serialize;
use std::collections::HashSet;
use std::sync::Mutex;

/// Höchstens so viele Aufträge warten auf die Seite
const MAX_PENDING: usize = 20;
const MAX_LEN: usize = 32 * 1024;
/// Dateien zum Lesen nicht größer als das (Termin, Kontaktkarte)
const MAX_READ: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ShellOpen {
    /// mailto:, webcal:, webcals:
    Url { url: String },
    /// .ics, .vcf, .eml, .msg
    File { path: String },
    /// Ordner bzw. Datei zeigen
    Open { path: String },
    /// im Projekt zeigen
    Project { path: String },
}

impl ShellOpen {
    /// Art fürs Protokoll (ohne Pfad und Adresse)
    pub fn what(&self) -> String {
        match self {
            Self::Url { url } => url.split(':').next().unwrap_or("url").to_ascii_lowercase(),
            Self::File { path } => std::path::Path::new(path).extension().map_or_else(|| "datei".into(), |e| e.to_string_lossy().to_ascii_lowercase()),
            Self::Open { .. } => "öffnen".into(),
            Self::Project { .. } => "projekt".into(),
        }
    }
}

fn url_ok(u: &str) -> bool {
    let low = u.to_ascii_lowercase();
    u.len() <= MAX_LEN && (low.starts_with("mailto:") || low.starts_with("webcal://") || low.starts_with("webcals://"))
}

fn file_ok(p: &str) -> bool {
    let low = p.to_ascii_lowercase();
    p.len() <= MAX_LEN && [".ics", ".vcf", ".eml", ".msg"].iter().any(|e| low.ends_with(e))
}

/// Befehlszeile → Aufträge. Erkannt werden nur die eigenen Kennzeichen, dazu ein nacktes mailto:/webcal: bzw. eine
/// nackte .ics/.vcf/.eml/.msg-Datei als erstes Argument (ältere „Öffnen mit“-Einträge von Windows)
pub fn parse_args(argv: &[String]) -> Vec<ShellOpen> {
    let mut out = Vec::new();
    let mut i = 1;
    while i < argv.len() {
        let next = argv.get(i + 1).filter(|v| !v.is_empty() && v.len() <= MAX_LEN);
        match argv[i].as_str() {
            "--bw-url" => {
                if let Some(v) = next.filter(|v| url_ok(v)) {
                    out.push(ShellOpen::Url { url: v.clone() });
                }
                i += 2;
            }
            "--bw-file" => {
                if let Some(v) = next.filter(|v| file_ok(v)) {
                    out.push(ShellOpen::File { path: v.clone() });
                }
                i += 2;
            }
            "--bw-open" => {
                if let Some(v) = next {
                    out.push(ShellOpen::Open { path: v.clone() });
                }
                i += 2;
            }
            "--bw-project" => {
                if let Some(v) = next {
                    out.push(ShellOpen::Project { path: v.clone() });
                }
                i += 2;
            }
            a if i == 1 && url_ok(a) => {
                out.push(ShellOpen::Url { url: a.to_string() });
                i += 1;
            }
            a if i == 1 && file_ok(a) && std::path::Path::new(a).is_absolute() => {
                out.push(ShellOpen::File { path: a.to_string() });
                i += 1;
            }
            _ => i += 1,
        }
    }
    out
}

/// „Dieser PC“ bzw. Mail: Ordner der Explorer-Befehle „Im Projekt öffnen“ (`AppliesTo`). Pfad ohne Anführungszeichen
/// in eine AQS-Bedingung „beginnt mit“; mehrere mit OR. Leere Liste → keine Bedingung (Eintrag weg).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn applies_to(roots: &[String]) -> Option<String> {
    let parts: Vec<String> = roots
        .iter()
        .filter(|r| !r.is_empty() && !r.contains('"'))
        .map(|r| {
            let dir = if r.ends_with('\\') { r.clone() } else { format!("{r}\\") };
            // der Ordner selbst und alles darunter
            format!("System.ItemPathDisplay:=\"{}\" OR System.ItemPathDisplay:~<\"{dir}\"", r.trim_end_matches('\\'))
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join(" OR "))
}

#[derive(Default)]
pub struct Pending {
    list: Mutex<Vec<ShellOpen>>,
    readable: Mutex<HashSet<String>>,
}

impl Pending {
    fn push(&self, item: ShellOpen) -> bool {
        if let ShellOpen::File { path } = &item {
            self.readable.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_lowercase());
        }
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        if list.contains(&item) {
            return false;
        }
        if list.len() >= MAX_PENDING {
            list.remove(0);
        }
        list.push(item);
        true
    }
    pub fn take(&self) -> Vec<ShellOpen> {
        std::mem::take(&mut *self.list.lock().unwrap_or_else(|e| e.into_inner()))
    }
    /// Nur Dateien, die als Aufruf ankamen
    pub fn read(&self, path: &str) -> Result<String, String> {
        if !self.readable.lock().unwrap_or_else(|e| e.into_inner()).contains(&path.to_lowercase()) {
            return Err("not offered".into());
        }
        let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
        if meta.len() > MAX_READ {
            return Err("too large".into());
        }
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        Ok(crate::extract::decode_text(&bytes).unwrap_or_else(|| String::from_utf8_lossy(&bytes).into_owned()))
    }
}

/// Aufträge aus einer Befehlszeile annehmen (Start bzw. zweiter Start); liefert, ob etwas Neues dabei war
pub fn accept(pending: &Pending, argv: &[String]) -> bool {
    let mut any = false;
    for item in parse_args(argv) {
        crate::applog::write("info", &format!("[shell] Aufruf: {}", item.what()));
        any |= pending.push(item);
    }
    any
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(v: &[&str]) -> Vec<String> {
        std::iter::once("bergwork-projects.exe").chain(v.iter().copied()).map(String::from).collect()
    }

    #[test]
    fn recognizes_own_flags_only() {
        assert_eq!(parse_args(&a(&["--bw-url", "mailto:max@example.com?subject=Plan"])), vec![ShellOpen::Url { url: "mailto:max@example.com?subject=Plan".into() }]);
        assert_eq!(parse_args(&a(&["--bw-url", "WEBCAL://example.com/cal.ics"])).len(), 1);
        assert!(parse_args(&a(&["--bw-url", "https://evil.example"])).is_empty(), "nur mailto/webcal");
        assert_eq!(parse_args(&a(&["--bw-file", r"C:\Users\x\Downloads\Termin.ics"])), vec![ShellOpen::File { path: r"C:\Users\x\Downloads\Termin.ics".into() }]);
        assert!(parse_args(&a(&["--bw-file", r"C:\x\setup.exe"])).is_empty());
        assert_eq!(parse_args(&a(&["--bw-open", r"D:\Projekte\26-014"])), vec![ShellOpen::Open { path: r"D:\Projekte\26-014".into() }]);
        assert_eq!(parse_args(&a(&["--bw-project", r"D:\Projekte\26-014\Pläne"])), vec![ShellOpen::Project { path: r"D:\Projekte\26-014\Pläne".into() }]);
        // nackt als erstes Argument (älteres „Öffnen mit“)
        assert_eq!(parse_args(&a(&["mailto:a@b.de"])).len(), 1);
        // andere Argumente (Autostart, Deep-Link) bleiben liegen
        assert!(parse_args(&a(&["--autostart"])).is_empty());
        assert!(parse_args(&a(&["bergwork://o/task?g=1"])).is_empty());
        assert!(parse_args(&a(&["--bw-open"])).is_empty(), "ohne Pfad");
    }

    #[test]
    fn log_names_the_kind_without_path() {
        assert_eq!(ShellOpen::Url { url: "mailto:a@b.de".into() }.what(), "mailto");
        assert_eq!(ShellOpen::File { path: r"C:\Geheim\Termin.ICS".into() }.what(), "ics");
        assert_eq!(ShellOpen::Project { path: r"C:\Geheim".into() }.what(), "projekt");
    }

    #[test]
    fn only_offered_files_are_readable() {
        let p = Pending::default();
        let dir = std::env::temp_dir().join(format!("bergwork-shellopen-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("Termin.ics");
        std::fs::write(&f, "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n").unwrap();
        let path = f.to_string_lossy().to_string();
        assert!(p.read(&path).is_err(), "nicht angeboten");
        assert!(accept(&p, &a(&["--bw-file", &path])));
        assert!(!accept(&p, &a(&["--bw-file", &path])), "doppelt");
        assert!(p.read(&path).unwrap().starts_with("BEGIN:VCALENDAR"));
        assert!(p.read(&dir.join("andere.ics").to_string_lossy()).is_err());
        assert_eq!(p.take().len(), 1);
        assert!(p.take().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn applies_to_starts_with_each_root() {
        assert_eq!(applies_to(&[]), None);
        assert_eq!(applies_to(&[r"D:\Projekte\26-014".into()]).unwrap(), r#"System.ItemPathDisplay:="D:\Projekte\26-014" OR System.ItemPathDisplay:~<"D:\Projekte\26-014\""#);
        let two = applies_to(&[r"D:\A\".into(), r"E:\B".into()]).unwrap();
        assert_eq!(two.matches(" OR ").count(), 3);
        assert_eq!(applies_to(&["bad\"path".into()]), None);
    }
}
