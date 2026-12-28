//! PDF für die Inhaltssuche über pdfium (dieselbe Bibliothek wie Chrome/Edge): Textschicht je Seite, Seitenbild für die
//! Texterkennung bei Seiten ohne Text (Scans).
//!
//! pdfium liegt als eigene Bibliothek neben dem Programm (`pdfium.dll`, `libpdfium.so`; geholt von
//! `scripts/fetch-pdfium.mjs`, Lizenz BSD-3/Apache-2.0) und wird erst beim ersten PDF geladen. Fehlt sie, werden PDFs
//! nicht gelesen; die Statusanzeige sagt das.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use pdfium_render::prelude::*;

use crate::extract::{Extracted, Page, Unit};

static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static PDFIUM: OnceLock<Option<Pdfium>> = OnceLock::new();

/// Ordner der Bibliothek (Ressourcen der App); vor dem ersten PDF setzen
pub fn set_dir(dir: PathBuf) {
    *DIR.lock().expect("pdf poisoned") = Some(dir);
}

/// Ordner der Bibliothek, wie gesetzt (für den Leseprozess, `worker.rs`)
pub fn dir() -> Option<PathBuf> {
    DIR.lock().expect("pdf poisoned").clone()
}

fn pdfium() -> Option<&'static Pdfium> {
    PDFIUM
        .get_or_init(|| {
            let mut dirs: Vec<PathBuf> = Vec::new();
            if let Some(d) = DIR.lock().expect("pdf poisoned").clone() {
                dirs.push(d);
            }
            if let Some(d) = std::env::var_os("BERGWORK_PDFIUM") {
                dirs.push(PathBuf::from(d));
            }
            if let Some(d) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
                dirs.push(d);
            }
            dirs.iter().find_map(|d| Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path(d)).ok()).map(Pdfium::new)
        })
        .as_ref()
}

/// pdfium vorhanden?
pub fn available() -> bool {
    pdfium().is_some()
}

fn err(e: impl std::fmt::Debug) -> String {
    format!("{e:?}")
}

/// Weniger sichtbare Zeichen auf einer Seite: Scan (oder nur Grafik) → Texterkennung
const SCAN_BELOW: usize = 20;

pub fn extract(path: &Path) -> Result<Extracted, String> {
    let Some(pdfium) = pdfium() else { return Err(MISSING.into()) };
    let doc = pdfium.load_pdf_from_file(path, None).map_err(err)?;
    let mut out = Extracted { unit: Some(Unit::Page), ..Extracted::default() };
    for (i, page) in doc.pages().iter().enumerate() {
        let no = u32::try_from(i + 1).unwrap_or(u32::MAX);
        let text = page.text().map(|t| t.all()).unwrap_or_default();
        if text.chars().filter(|c| !c.is_whitespace()).count() < SCAN_BELOW {
            out.ocr_pages.push(no);
        }
        out.pages.push(Page { no: Some(no), text: text.replace('\r', "") });
    }
    Ok(out)
}

pub const MISSING: &str = "pdfium fehlt"; // i18n-ignore (Protokoll)

/// Seitenbild als BGRA, lange Seite höchstens `max_px` (≈ 300 dpi bei A4: 3500)
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

pub fn render(path: &Path, page_no: u32, max_px: i32) -> Result<Bitmap, String> {
    let Some(pdfium) = pdfium() else { return Err(MISSING.into()) };
    let doc = pdfium.load_pdf_from_file(path, None).map_err(err)?;
    let index = PdfPageIndex::try_from(page_no.saturating_sub(1)).map_err(err)?;
    let page = doc.pages().get(index).map_err(err)?;
    // 300 dpi, aber nicht größer als nötig
    let scale = 300.0 / 72.0;
    let (w, h) = (page.width().value * scale, page.height().value * scale);
    let fit = (max_px as f32 / w.max(h)).min(1.0);
    let config = PdfRenderConfig::new().set_target_width((w * fit).round() as Pixels).set_maximum_height((h * fit).round() as Pixels).set_format(PdfBitmapFormat::BGRA).render_form_data(true);
    let bitmap = page.render_with_config(&config).map_err(err)?;
    Ok(Bitmap { width: u32::try_from(bitmap.width()).map_err(err)?, height: u32::try_from(bitmap.height()).map_err(err)?, bgra: bitmap.as_raw_bytes() })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Kleines PDF: Seite 1 mit Text, Seite 2 leer (wie ein Scan ohne Textschicht)
    pub fn sample_pdf(path: &Path, text: &str) {
        let content = format!("BT /F1 12 Tf 72 720 Td ({text}) Tj ET");
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>".to_string(),
            format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>".to_string(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        ];
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, o) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
        for off in offsets {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).as_bytes());
        std::fs::write(path, out).unwrap();
    }

    #[test]
    fn text_per_page_and_scans_for_ocr() {
        if !available() {
            eprintln!("pdfium fehlt (BERGWORK_PDFIUM): übersprungen");
            return;
        }
        let p = std::env::temp_dir().join(format!("bergwork-pdf-{}.pdf", std::process::id()));
        sample_pdf(&p, "Grenzstein RW 32539144,625");
        let e = extract(&p).unwrap();
        assert_eq!(e.unit, Some(Unit::Page));
        assert_eq!(e.pages.len(), 2);
        assert!(e.pages[0].text.contains("Grenzstein RW 32539144,625"), "{:?}", e.pages[0].text);
        assert_eq!(e.ocr_pages, vec![2], "leere Seite geht an die Texterkennung");
        let b = render(&p, 1, 1000).unwrap();
        assert!(b.width <= 1000 && b.height <= 1000 && b.height > b.width);
        assert_eq!(b.bgra.len(), (b.width * b.height * 4) as usize);
        std::fs::remove_file(p).unwrap();
    }
}
