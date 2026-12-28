//! DWG-Zeichnungen – die eine Einbindung von `acadrust` (MPL-2.0, unverändert als Abhängigkeit, Rückmeldung 20.11.2026
//! freigegeben; THIRD_PARTY_NOTICES.md). Nur diese Datei kennt die Bibliothek: ein Tausch (z. B. gegen eine MIT/Apache-
//! Bibliothek) ändert nur hier etwas. Zwei Nutzer:
//! - Inhaltssuche ([`texts`], src/extract.rs): Texte, Mehrzeilentexte, Attribute (Name=Wert), Blocknamen, Layer
//! - Vorschau ([`to_dxf`], src/preview): DWG als DXF schreiben, die Seite zeichnet es wie eine DXF-Datei

use std::path::Path;

use acadrust::entities::EntityType;
use acadrust::{CadDocument, DwgReader, DxfWriter};

use crate::i18n::tr;

/// Zeichnung lesen. Die Bibliothek ist jung: eine Panik bei kaputten oder exotischen Dateien darf weder den Leser der
/// Suche noch die App beenden
fn read(path: &Path) -> Result<CadDocument, String> {
    let path = path.to_path_buf();
    std::panic::catch_unwind(move || DwgReader::from_file(&path).and_then(|mut r| r.read()))
        .map_err(|_| tr("DWG konnte nicht gelesen werden.", "Could not read the DWG.").to_string())?
        .map_err(|e| e.to_string())
}

/// DWG als DXF (Text) – für die Vorschau; die Darstellung ist dieselbe wie für DXF
pub fn to_dxf(path: &Path) -> Result<Vec<u8>, String> {
    let doc = read(path)?;
    std::panic::catch_unwind(|| DxfWriter::new(&doc).write_to_vec())
        .map_err(|_| tr("DWG konnte nicht gelesen werden.", "Could not read the DWG.").to_string())?
        .map_err(|e| e.to_string())
}

/// Suchtext einer Zeichnung, eine Angabe je Zeile
pub fn texts(path: &Path) -> Result<String, String> {
    let doc = read(path)?;
    let mut out = String::new();
    let mut push = |s: &str| {
        let s = s.trim();
        if !s.is_empty() {
            out.push_str(s);
            out.push('\n');
        }
    };
    for e in doc.entities() {
        match e {
            EntityType::Text(x) => push(&x.value),
            EntityType::MText(x) => push(&mtext_plain(&x.value)),
            EntityType::AttributeEntity(x) => push(&format!("{}={}", x.tag, x.value)),
            EntityType::Insert(x) => {
                for a in &x.attributes {
                    push(&format!("{}={}", a.tag, a.value));
                }
            }
            _ => {}
        }
    }
    for b in doc.block_records.iter() {
        if !b.name.starts_with('*') {
            push(&b.name);
        }
    }
    for l in doc.layers.iter() {
        push(&l.name);
    }
    Ok(out)
}

/// MTEXT-Formatcodes entfernen: `\P` Absatz, `\~` Leerzeichen, `{\fArial|b0;…}`, `\H2.5x;`, `\S1^2;` …
pub fn mtext_plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' | '}' => {}
            '\\' => match chars.next() {
                Some('P') | Some('X') => out.push('\n'),
                Some('~') => out.push(' '),
                Some(c @ ('\\' | '{' | '}')) => out.push(c),
                // Schalter ohne Wert
                Some('L' | 'l' | 'O' | 'o' | 'K' | 'k') => {}
                // Stapelbruch: \S1^2; → 1/2
                Some('S') => {
                    for c in chars.by_ref() {
                        match c {
                            ';' => break,
                            '^' | '#' => out.push('/'),
                            c => out.push(c),
                        }
                    }
                }
                // Codes mit Wert bis ';': \f \F \H \C \c \T \Q \W \A \p
                Some(_) => {
                    for c in chars.by_ref() {
                        if c == ';' {
                            break;
                        }
                    }
                }
                None => {}
            },
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mtext_codes_are_removed() {
        assert_eq!(mtext_plain(r"{\fArial|b1|i0|c0|p34;Grenzstein}\PNr. 17\~a{\H2.5x;\C1;rot} \S1^2;"), "Grenzstein\nNr. 17 arot 1/2");
        assert_eq!(mtext_plain(r"\LUnter\l strichen"), "Unter strichen");
    }

    #[test]
    fn unreadable_files_are_errors_not_panics() {
        let p = std::env::temp_dir().join(format!("bergwork-dwg-{}.dwg", std::process::id()));
        std::fs::write(&p, b"AC1032 kaputt").unwrap();
        assert!(texts(&p).is_err());
        assert!(to_dxf(&p).is_err());
        std::fs::remove_file(p).unwrap();
    }
}
