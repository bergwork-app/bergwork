//! Text aus Dateien für die Inhaltssuche, je Seite (PDF), Folie (pptx/odp), Blatt (xlsx/ods) oder am Stück.
//!
//! - Ob eine Datei Text ist, entscheidet der Inhalt, nicht die Endung (Mess-, Koordinaten-, Protokolldateien mit
//!   beliebiger Endung zählen mit). Bekannte Binärformate (Video, Archive, Punktwolken …) werden gar nicht geöffnet.
//! - PDF über pdfium ([`crate::pdf`]), Seiten ohne Textschicht gehen an die Texterkennung ([`crate::ocr`]).
//! - docx/xlsx/pptx/odt/ods/odp über Zip + XML, Mails (.eml, .msg), RTF, HTML.
//! - DWG über eine kleine eigene Schnittstelle ([`crate::dwg`]), damit die Bibliothek tauschbar bleibt.

use std::io::Read;
use std::path::Path;

/// Wie eine Datei gelesen wird (nach Endung; `Sniff` = am Inhalt erkennen)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Sniff,
    Html,
    Rtf,
    Pdf,
    Docx,
    Xlsx,
    Pptx,
    Odf,
    Eml,
    Msg,
    Dwg,
    /// Bild: nur Texterkennung
    Image,
    Skip,
}

/// Was die Seitennummern bedeuten
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Unit {
    None,
    Page,
    Slide,
    Sheet,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Page {
    /// ab 1; `None` bei Dateien ohne Seiten
    pub no: Option<u32>,
    pub text: String,
}

#[derive(Debug, Default)]
pub struct Extracted {
    pub pages: Vec<Page>,
    pub unit: Option<Unit>,
    /// Für die Texterkennung: ganze Datei (Bild) bzw. diese PDF-Seiten (ab 1)
    pub ocr_image: bool,
    pub ocr_pages: Vec<u32>,
}

const MB: u64 = 1024 * 1024;
/// So viel Text wird je Datei höchstens gelesen (lange Messdateien: der Anfang)
pub const MAX_TEXT: u64 = 8 * MB;

/// Bekannte Binärformate: werden nie geöffnet
const BINARY: &[&str] = &[
    "mp4", "mov", "avi", "mkv", "wmv", "m4v", "webm", "mpg", "mpeg", "mp3", "wav", "flac", "aac", "m4a", "ogg", "wma", "zip", "7z", "rar", "gz", "tgz", "bz2", "xz", "zst", "tar", "cab", "iso", "img", "dmg", "vhd", "vhdx", "exe", "dll", "msi", "sys", "so", "dylib", "bin", "o", "obj", "lib", "a", "class", "jar", "pyc", "wasm", "las", "laz", "e57", "rcp", "rcs", "pts", "ply", "pcd", "fls", "zfs", "3dd", "lsproj", "tdx", "ttf", "otf", "woff", "woff2", "eot", "psd", "psb", "heic", "heif", "cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "webp", "ico", "icns", "gif", "db", "sqlite", "mdb", "accdb", "pst", "ost", "nsf", "lnk", "tmp", "dat~", "bak~", "skp", "3dm", "rvt", "rfa", "ifczip", "nwd", "nwc", "fbx", "glb", "gltf", "stl", "3ds", "max", "blend", "ecw", "jp2", "sid", "mrsid", "kmz", "gpkg", "shp", "shx", "dbf", "sbn", "sbx", "doc", "xls", "ppt", "one", "vsd", "pub",
];

pub fn kind_of(name: &str) -> Kind {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "pdf" | "ai" => Kind::Pdf,
        "docx" | "docm" | "dotx" | "dotm" => Kind::Docx,
        "xlsx" | "xlsm" | "xltx" | "xltm" => Kind::Xlsx,
        "pptx" | "pptm" | "potx" | "ppsx" => Kind::Pptx,
        "odt" | "ods" | "odp" | "ott" => Kind::Odf,
        "eml" => Kind::Eml,
        "msg" => Kind::Msg,
        "dwg" => Kind::Dwg,
        "html" | "htm" | "xhtml" => Kind::Html,
        "rtf" => Kind::Rtf,
        "png" | "jpg" | "jpeg" | "tif" | "tiff" | "bmp" => Kind::Image,
        e if BINARY.contains(&e) => Kind::Skip,
        _ => Kind::Sniff,
    }
}

/// Größengrenze je Art (größere Dateien werden übersprungen; Text wird stattdessen gekürzt)
pub fn wanted(name: &str, size: u64) -> bool {
    match kind_of(name) {
        Kind::Skip => false,
        Kind::Sniff | Kind::Html | Kind::Rtf => size > 0,
        Kind::Pdf | Kind::Dwg => size <= 300 * MB,
        Kind::Docx | Kind::Xlsx | Kind::Pptx | Kind::Odf => size <= 150 * MB,
        Kind::Eml | Kind::Msg => size <= 60 * MB,
        Kind::Image => (4 * 1024..=60 * MB).contains(&size),
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Text einer Datei. `Ok` mit leeren Seiten = gelesen, aber kein Text (zählt als erledigt).
pub fn extract(path: &Path, name: &str) -> Result<Extracted, String> {
    let single = |text: String| Extracted { pages: vec![Page { no: None, text }], unit: Some(Unit::None), ..Extracted::default() };
    match kind_of(name) {
        Kind::Skip => Ok(Extracted::default()),
        Kind::Sniff => Ok(read_text(path)?.map(single).unwrap_or_default()),
        Kind::Html => Ok(read_text(path)?.map(|t| single(strip_tags(&t))).unwrap_or_default()),
        Kind::Rtf => Ok(read_text(path)?.map(|t| single(strip_rtf(&t))).unwrap_or_default()),
        Kind::Pdf => crate::pdf::extract(path),
        Kind::Docx => zip_doc(path, ZipDoc::Docx),
        Kind::Xlsx => zip_doc(path, ZipDoc::Xlsx),
        Kind::Pptx => zip_doc(path, ZipDoc::Pptx),
        Kind::Odf => zip_doc(path, ZipDoc::Odf),
        Kind::Eml => Ok(single(eml(&std::fs::read(path).map_err(err)?))),
        Kind::Msg => Ok(single(msg(path)?)),
        Kind::Dwg => Ok(single(crate::dwg::texts(path)?)),
        Kind::Image => Ok(Extracted { ocr_image: true, ..Extracted::default() }),
    }
}

// ---------------------------------------------------------------- Text am Inhalt erkennen

/// Liest die Datei als Text, wenn sie danach aussieht (UTF-8, UTF-16 mit BOM oder Windows-1252 ohne Steuerzeichen);
/// sonst `None`. Höchstens [`MAX_TEXT`].
pub fn read_text(path: &Path) -> Result<Option<String>, String> {
    let mut file = std::fs::File::open(path).map_err(err)?;
    // erst den Anfang: Binärdateien nicht weiter lesen (Netzlaufwerk!)
    let mut bytes = Vec::new();
    (&mut file).take(HEAD).read_to_end(&mut bytes).map_err(err)?;
    if decode_text(&bytes).is_none() {
        return Ok(None);
    }
    file.take(MAX_TEXT - HEAD).read_to_end(&mut bytes).map_err(err)?;
    Ok(decode_text(&bytes))
}

/// Für die Erkennung „ist Text“ reicht der Anfang
const HEAD: u64 = 16 * 1024;

pub fn decode_text(bytes: &[u8]) -> Option<String> {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return Some(encoding_rs::UTF_16LE.decode_without_bom_handling(rest).0.into_owned());
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return Some(encoding_rs::UTF_16BE.decode_without_bom_handling(rest).0.into_owned());
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let head = &bytes[..bytes.len().min(usize::try_from(HEAD).unwrap_or(usize::MAX))];
    // Steuerzeichen außer Tab, Zeilenumbruch, Seitenvorschub, ESC: Binärdatei
    let control = head.iter().filter(|&&b| b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0C | 0x1B)).count();
    if head.is_empty() || control * 200 > head.len() || head.contains(&0) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => Some(s.to_string()),
        // am Ende abgeschnittenes Zeichen (Grenze MAX_TEXT) ist kein Grund für Windows-1252
        Err(e) if e.error_len().is_none() => Some(String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned()),
        Err(_) => Some(encoding_rs::WINDOWS_1252.decode_without_bom_handling(bytes).0.into_owned()),
    }
}

// ---------------------------------------------------------------- XML/HTML/RTF

fn entity(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        "auml" => 'ä',
        "ouml" => 'ö',
        "uuml" => 'ü',
        "Auml" => 'Ä',
        "Ouml" => 'Ö',
        "Uuml" => 'Ü',
        "szlig" => 'ß',
        "euro" => '€',
        _ => {
            let n = name.strip_prefix('#')?;
            let code = match n.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => n.parse().ok()?,
            };
            char::from_u32(code)?
        }
    })
}

/// Text aus XML: Inhalte der Elemente; Absatz-/Zeilenenden (`breaks`) werden Zeilenumbrüche, `tabs` Tabulatoren
fn xml_text(xml: &str, breaks: &[&str], tabs: &[&str]) -> String {
    let mut out = String::with_capacity(xml.len() / 3);
    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        push_unescaped(&mut out, &rest[..lt]);
        let Some(gt) = rest[lt..].find('>') else { break };
        let tag = &rest[lt + 1..lt + gt];
        let closing = tag.starts_with('/');
        let name = tag.trim_start_matches('/').split([' ', '/', '\t', '\n']).next().unwrap_or("");
        let self_closing = tag.ends_with('/');
        if (closing || self_closing) && breaks.contains(&name) {
            out.push('\n');
        } else if !closing && tabs.contains(&name) {
            out.push('\t');
        }
        rest = &rest[lt + gt + 1..];
    }
    push_unescaped(&mut out, rest);
    out
}

fn push_unescaped(out: &mut String, s: &str) {
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let tail = &rest[amp + 1..];
        match tail.find(';').filter(|&p| p <= 10).and_then(|p| entity(&tail[..p]).map(|c| (p, c))) {
            Some((p, c)) => {
                out.push(c);
                rest = &tail[p + 1..];
            }
            None => {
                out.push('&');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
}

pub fn strip_tags(html: &str) -> String {
    // Skripte und Stile fallen weg
    let mut cleaned = String::with_capacity(html.len());
    let lower = html.to_ascii_lowercase();
    let mut at = 0;
    while at < html.len() {
        let next = ["<script", "<style"].iter().filter_map(|t| lower[at..].find(t).map(|p| (at + p, *t))).min();
        let Some((start, t)) = next else {
            cleaned.push_str(&html[at..]);
            break;
        };
        cleaned.push_str(&html[at..start]);
        let end_tag = if t == "<script" { "</script>" } else { "</style>" };
        at = lower[start..].find(end_tag).map_or(html.len(), |p| start + p + end_tag.len());
    }
    xml_text(&cleaned, &["p", "br", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table"], &["td", "th"])
}

/// RTF grob als Text: Steuerwörter weg, `\par` = Zeile, `\'xx` = Windows-1252, Gruppen mit `\*` (Kopf, Bilder) weg
pub fn strip_rtf(rtf: &str) -> String {
    let b = rtf.as_bytes();
    let mut out = Vec::with_capacity(b.len() / 2);
    let mut skip_depth: Option<usize> = None;
    let mut depth = 0usize;
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'{' => {
                depth += 1;
                if skip_depth.is_none() && b.get(i + 1) == Some(&b'\\') && b.get(i + 2) == Some(&b'*') {
                    skip_depth = Some(depth);
                }
                i += 1;
            }
            b'}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'\\' => {
                let start = i + 1;
                let mut j = start;
                while j < b.len() && b[j].is_ascii_alphabetic() {
                    j += 1;
                }
                let word = &rtf[start..j];
                if word.is_empty() {
                    // \' Hex-Zeichen, \\ \{ \}
                    if b.get(start) == Some(&b'\'') && j + 3 <= b.len() {
                        if let Ok(v) = u8::from_str_radix(&rtf[start + 1..start + 3], 16) {
                            if skip_depth.is_none() {
                                out.extend_from_slice(encoding_rs::WINDOWS_1252.decode_without_bom_handling(&[v]).0.as_bytes());
                            }
                        }
                        i = start + 3;
                    } else {
                        if skip_depth.is_none() {
                            if let Some(&c) = b.get(start) {
                                if matches!(c, b'\\' | b'{' | b'}') {
                                    out.push(c);
                                }
                            }
                        }
                        i = start + 1;
                    }
                    continue;
                }
                // Zahl-Parameter und ein Leerzeichen gehören zum Steuerwort
                if j < b.len() && (b[j] == b'-' || b[j].is_ascii_digit()) {
                    j += 1;
                    while j < b.len() && b[j].is_ascii_digit() {
                        j += 1;
                    }
                }
                if j < b.len() && b[j] == b' ' {
                    j += 1;
                }
                if skip_depth.is_none() {
                    match word {
                        "par" | "line" | "row" | "sect" | "page" => out.push(b'\n'),
                        "tab" | "cell" => out.push(b'\t'),
                        // Kopfgruppen ohne \*: Schriften, Farben, Stile, Infos, Bilder
                        "fonttbl" | "colortbl" | "stylesheet" | "info" | "pict" | "object" | "header" | "footer" => skip_depth = Some(depth),
                        _ => {}
                    }
                }
                i = j;
            }
            b'\r' | b'\n' => i += 1,
            c => {
                if skip_depth.is_none() {
                    out.push(c);
                }
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---------------------------------------------------------------- Office (Zip + XML)

#[derive(Clone, Copy)]
enum ZipDoc {
    Docx,
    Xlsx,
    Pptx,
    Odf,
}

fn read_entry<R: Read + std::io::Seek>(zip: &mut zip::ZipArchive<R>, name: &str) -> Option<String> {
    let entry = zip.by_name(name).ok()?;
    let mut s = String::new();
    entry.take(64 * MB).read_to_string(&mut s).ok()?;
    Some(s)
}

/// Nummer in „ppt/slides/slide12.xml“ → 12
fn number_in(name: &str) -> u32 {
    let digits: String = name.rsplit('/').next().unwrap_or("").chars().filter(char::is_ascii_digit).collect();
    digits.parse().unwrap_or(u32::MAX)
}

fn zip_doc(path: &Path, doc: ZipDoc) -> Result<Extracted, String> {
    let file = std::fs::File::open(path).map_err(err)?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(err)?;
    let names: Vec<String> = zip.file_names().filter_map(|n| n.ok().map(std::borrow::Cow::into_owned)).collect();
    let mut out = Extracted::default();
    match doc {
        ZipDoc::Docx => {
            let mut text = String::new();
            // Hauptteil, dann Kopf-/Fußzeilen, Fußnoten, Kommentare
            let mut parts: Vec<&String> = names.iter().filter(|n| n.starts_with("word/") && n.ends_with(".xml") && (n.as_str() == "word/document.xml" || ["word/header", "word/footer", "word/footnotes", "word/endnotes", "word/comments"].iter().any(|p| n.starts_with(p)))).collect();
            parts.sort_by_key(|n| (n.as_str() != "word/document.xml", n.to_string()));
            for name in parts {
                if let Some(xml) = read_entry(&mut zip, name) {
                    text.push_str(&xml_text(&xml, &["w:p", "w:br", "w:cr"], &["w:tab"]));
                    text.push('\n');
                }
            }
            out.pages.push(Page { no: None, text });
            out.unit = Some(Unit::None);
        }
        ZipDoc::Xlsx => {
            // gemeinsame Zeichenketten, dann je Blatt die Zellwerte (Zahlen direkt, Texte über den Index)
            let shared: Vec<String> = read_entry(&mut zip, "xl/sharedStrings.xml")
                .map(|xml| xml.split("<si>").skip(1).map(|si| xml_text(si, &[], &[]).trim().to_string()).collect())
                .unwrap_or_default();
            let mut sheets: Vec<&String> = names.iter().filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml")).collect();
            sheets.sort_by_key(|n| number_in(n));
            for (i, name) in sheets.into_iter().enumerate() {
                let Some(xml) = read_entry(&mut zip, name) else { continue };
                out.pages.push(Page { no: Some(u32::try_from(i + 1).unwrap_or(u32::MAX)), text: sheet_text(&xml, &shared) });
            }
            out.unit = Some(Unit::Sheet);
        }
        ZipDoc::Pptx => {
            let mut slides: Vec<&String> = names.iter().filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml")).collect();
            slides.sort_by_key(|n| number_in(n));
            for (i, name) in slides.into_iter().enumerate() {
                let Some(xml) = read_entry(&mut zip, name) else { continue };
                let mut text = xml_text(&xml, &["a:p", "a:br"], &[]);
                // Notizen zur Folie
                if let Some(notes) = read_entry(&mut zip, &format!("ppt/notesSlides/notesSlide{}.xml", number_in(name))) {
                    text.push('\n');
                    text.push_str(&xml_text(&notes, &["a:p", "a:br"], &[]));
                }
                out.pages.push(Page { no: Some(u32::try_from(i + 1).unwrap_or(u32::MAX)), text });
            }
            out.unit = Some(Unit::Slide);
        }
        ZipDoc::Odf => {
            let xml = read_entry(&mut zip, "content.xml").unwrap_or_default();
            let lower = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
            let breaks = ["text:p", "text:h", "text:line-break", "table:table-row"];
            let split_on = match lower.as_str() {
                "ods" => Some(("<table:table ", Unit::Sheet)),
                "odp" => Some(("<draw:page ", Unit::Slide)),
                _ => None,
            };
            match split_on {
                Some((marker, unit)) => {
                    for (i, part) in xml.split(marker).skip(1).enumerate() {
                        out.pages.push(Page { no: Some(u32::try_from(i + 1).unwrap_or(u32::MAX)), text: xml_text(&format!("<x {part}"), &breaks, &["table:table-cell"]) });
                    }
                    out.unit = Some(unit);
                }
                None => {
                    out.pages.push(Page { no: None, text: xml_text(&xml, &breaks, &["text:tab"]) });
                    out.unit = Some(Unit::None);
                }
            }
        }
    }
    Ok(out)
}

/// Zellen eines Blatts zeilenweise, Zellen mit Tab getrennt
fn sheet_text(xml: &str, shared: &[String]) -> String {
    let mut out = String::new();
    for row in xml.split("<row").skip(1) {
        let mut cells = Vec::new();
        for cell in row.split("<c ").skip(1) {
            let head_end = cell.find('>').unwrap_or(cell.len());
            let head = &cell[..head_end];
            let shared_ref = head.contains("t=\"s\"");
            let inline = head.contains("t=\"inlineStr\"");
            if inline {
                let body_start = (head_end + 1).min(cell.len());
                let t = xml_text(&cell[body_start..cell.find("</c>").unwrap_or(cell.len()).max(body_start)], &[], &[]);
                cells.push(t.trim().to_string());
                continue;
            }
            let Some(v0) = cell.find("<v>") else { continue };
            let v = &cell[v0 + 3..cell[v0..].find("</v>").map_or(cell.len(), |p| v0 + p)];
            if shared_ref {
                if let Some(s) = v.trim().parse::<usize>().ok().and_then(|i| shared.get(i)) {
                    cells.push(s.clone());
                }
            } else {
                let mut s = String::new();
                push_unescaped(&mut s, v);
                cells.push(s);
            }
        }
        if !cells.is_empty() {
            out.push_str(&cells.join("\t"));
            out.push('\n');
        }
        if row.contains("</sheetData>") {
            break;
        }
    }
    out
}

// ---------------------------------------------------------------- Mails

/// .eml: Betreff, Absender, Empfänger, Datum, Text (Klartext, sonst HTML ohne Tags), Namen der Anhänge
pub fn eml(bytes: &[u8]) -> String {
    let Some(m) = mail_parser::MessageParser::default().parse(bytes) else { return String::new() };
    let mut out = String::new();
    let addr = |a: Option<mail_parser::AddressList<'_>>| {
        a.map(|a| {
            a.mailboxes()
                .map(|x| match (x.name(), x.address()) {
                    (Some(n), Some(e)) => format!("{n} <{e}>"),
                    (Some(n), None) => n.to_string(),
                    (None, Some(e)) => e.to_string(),
                    _ => String::new(),
                })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
    };
    out.push_str(m.subject().unwrap_or(""));
    out.push('\n');
    for line in [addr(m.from()), addr(m.to()), addr(m.cc())] {
        if !line.is_empty() {
            out.push_str(&line);
            out.push('\n');
        }
    }
    // Text (HTML ohne Klartext wird von der Bibliothek in Text umgewandelt)
    for t in m.text_bodies() {
        out.push_str(&t);
        out.push('\n');
    }
    for a in m.attachments() {
        if let Some(n) = a.attachment_name() {
            out.push_str(n);
            out.push('\n');
        }
    }
    out
}

/// .msg (Outlook, Compound File): Betreff, Absender, Empfänger, Text
fn msg(path: &Path) -> Result<String, String> {
    let mut file = cfb::open(path).map_err(err)?;
    let mut read = |name: &str| -> Option<String> {
        let mut stream = file.open_stream(name).ok()?;
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).ok()?;
        if name.ends_with("001F") {
            Some(encoding_rs::UTF_16LE.decode_without_bom_handling(&bytes).0.trim_end_matches('\0').to_string())
        } else {
            Some(encoding_rs::WINDOWS_1252.decode_without_bom_handling(&bytes).0.trim_end_matches('\0').to_string())
        }
    };
    let mut out = String::new();
    // 0037 Betreff, 0C1A Absendername, 0C1F Absenderadresse, 0E04 An, 0E03 Cc, 1000 Text, 1013 HTML
    for prop in ["0037", "0C1A", "0C1F", "0E04", "0E03", "1000"] {
        let value = read(&format!("__substg1.0_{prop}001F")).or_else(|| read(&format!("__substg1.0_{prop}001E")));
        if let Some(v) = value.filter(|v| !v.trim().is_empty()) {
            out.push_str(&v);
            out.push('\n');
        }
    }
    if out.lines().count() <= 5 {
        if let Some(html) = read("__substg1.0_10130102") {
            out.push_str(&strip_tags(&html));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-extract-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    fn zip_with(path: &Path, entries: &[(&str, &str)]) {
        let mut w = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        for (name, body) in entries {
            w.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap();
    }

    #[test]
    fn text_is_recognized_by_content_not_extension() {
        let p = tmp("messung.k01");
        std::fs::write(&p, "1001 32539144.625 5612345.040 412.33\n").unwrap();
        let e = extract(&p, "messung.k01").unwrap();
        assert!(e.pages[0].text.contains("32539144.625"));
        let bin = tmp("daten.xyz");
        std::fs::write(&bin, [0u8, 1, 2, 3, 0, 0, 7, 8]).unwrap();
        assert!(extract(&bin, "daten.xyz").unwrap().pages.is_empty());
        // Windows-1252
        assert_eq!(decode_text(b"Gr\xf6\xdfe").as_deref(), Some("Größe"));
        assert_eq!(kind_of("film.mp4"), Kind::Skip);
        assert!(!wanted("film.mp4", 10));
    }

    #[test]
    fn office_documents() {
        let d = tmp("bericht.docx");
        zip_with(&d, &[("word/document.xml", "<w:document><w:body><w:p><w:r><w:t>Grenzstein</w:t></w:r><w:r><w:tab/><w:t xml:space=\"preserve\"> am &amp; Nordrand</w:t></w:r></w:p><w:p><w:r><w:t>Zweite</w:t></w:r></w:p></w:body></w:document>"), ("word/footer1.xml", "<w:ftr><w:p><w:r><w:t>Fuß</w:t></w:r></w:p></w:ftr>")]);
        let e = extract(&d, "bericht.docx").unwrap();
        assert_eq!(e.pages[0].text, "Grenzstein\t am & Nordrand\nZweite\n\nFuß\n\n");
        let x = tmp("liste.xlsx");
        zip_with(&x, &[
            ("xl/sharedStrings.xml", "<sst><si><t>Punkt</t></si><si><r><t>Rechts</t></r><r><t>wert</t></r></si></sst>"),
            ("xl/worksheets/sheet2.xml", "<worksheet><sheetData><row r=\"1\"><c r=\"A1\">x</c></row></sheetData></worksheet>"),
            ("xl/worksheets/sheet1.xml", "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"s\"><v>1</v></c></row><row r=\"2\"><c r=\"A2\"><v>1001</v></c><c r=\"B2\"><v>32539144.625</v></c><c r=\"C2\" t=\"inlineStr\"><is><t>Grenze</t></is></c></row></sheetData></worksheet>"),
        ]);
        let e = extract(&x, "liste.xlsx").unwrap();
        assert_eq!(e.unit, Some(Unit::Sheet));
        assert_eq!(e.pages[0], Page { no: Some(1), text: "Punkt\tRechtswert\n1001\t32539144.625\tGrenze\n".into() });
        let s = tmp("vortrag.pptx");
        zip_with(&s, &[("ppt/slides/slide10.xml", "<p:sld><a:p><a:r><a:t>Zehn</a:t></a:r></a:p></p:sld>"), ("ppt/slides/slide2.xml", "<p:sld><a:p><a:r><a:t>Zwei</a:t></a:r></a:p></p:sld>"), ("ppt/notesSlides/notesSlide2.xml", "<n><a:p><a:t>Notiz</a:t></a:p></n>")]);
        let e = extract(&s, "vortrag.pptx").unwrap();
        assert_eq!(e.unit, Some(Unit::Slide));
        assert_eq!(e.pages.iter().map(|p| (p.no, p.text.trim().to_string())).collect::<Vec<_>>(), vec![(Some(1), "Zwei\n\nNotiz".into()), (Some(2), "Zehn".into())]);
    }

    #[test]
    fn mails_rtf_html() {
        let raw = b"From: Anna Muster <anna@example.com>\r\nTo: b@example.com\r\nSubject: =?utf-8?q?Gr=C3=BC=C3=9Fe?=\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nKoordinate 32539144,625 =C3=BCbermittelt\r\n";
        let t = eml(raw);
        assert!(t.starts_with("Grüße\n"), "{t}");
        assert!(t.contains("Anna Muster <anna@example.com>") && t.contains("32539144,625 übermittelt"), "{t}");
        assert_eq!(strip_rtf(r"{\rtf1\ansi{\fonttbl{\f0 Arial;}}{\*\generator x}\f0 Gr\'f6\'dfe\par Zeile\tab B}"), "Größe\nZeile\tB");
        assert_eq!(strip_tags("<html><style>p{}</style><p>Eins &amp; zwei</p><script>x()</script><td>a</td><td>b</td></html>").trim(), "Eins & zwei\n\ta\tb");
    }

    #[test]
    fn outlook_msg() {
        let p = tmp("mail.msg");
        let mut c = cfb::create(&p).unwrap();
        let utf16 = |s: &str| s.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>();
        for (name, value) in [("__substg1.0_0037001F", "Aufmaß Nord"), ("__substg1.0_0C1A001F", "Bauamt"), ("__substg1.0_1000001F", "Bitte Grenzstein prüfen")] {
            c.create_stream(name).unwrap().write_all(&utf16(value)).unwrap();
        }
        c.flush().unwrap();
        drop(c);
        let t = msg(&p).unwrap();
        assert_eq!(t, "Aufmaß Nord\nBauamt\nBitte Grenzstein prüfen\n");
    }
}
