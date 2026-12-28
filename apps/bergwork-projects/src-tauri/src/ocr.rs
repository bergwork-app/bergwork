//! Texterkennung für Scans und Bilder, nur im Hintergrund ([`crate::load`] bestimmt, wann).
//!
//! - Windows: die eingebaute Texterkennung (`Windows.Media.Ocr`, Sprache aus dem Benutzerprofil). Gemessen auf dem
//!   Büro-i5 (20.11.2026): Wörter 100/99,9 %, Zahlen 97/92 % bei 300/200 dpi, 0,2–0,6 s je Seite – besser und 4–6×
//!   schneller als Tesseract, ohne Download und ohne Lizenzfrage.
//! - Linux/macOS: `tesseract`, wenn installiert (sonst keine Texterkennung).
//!
//! Zahlen, die die Erkennung zerreißt („32539144 .625“), werden danach wieder zusammengefügt.

use std::path::Path;

use crate::pdf::Bitmap;

/// Längste Bildseite für die Erkennung (Windows erlaubt höchstens `OcrEngine.MaxImageDimension`)
pub const MAX_PX: i32 = 3500;

/// Texterkennung auf diesem Gerät möglich? (`Err` mit Grund, z. B. keine Sprache/kein Tesseract)
pub fn available() -> Result<(), String> {
    imp::available()
}

/// Bilddatei (png, jpg, tif, bmp) erkennen
pub fn image_file(path: &Path) -> Result<String, String> {
    imp::image_file(path).map(|t| crate::tokenize::join_ocr_numbers(&t))
}

/// Seitenbild (BGRA) erkennen
pub fn bitmap(b: &Bitmap) -> Result<String, String> {
    imp::bitmap(b).map(|t| crate::tokenize::join_ocr_numbers(&t))
}

/// Erkennungs-Thread vorbereiten (Windows: WinRT im Mehrthread-Apartment)
pub fn init_thread() {
    imp::init_thread();
}

#[cfg(windows)]
mod imp {
    use super::{Bitmap, Path, MAX_PX};
    use windows::Graphics::Imaging::{BitmapDecoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapTransform, ColorManagementMode, ExifOrientationMode, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Security::Cryptography::CryptographicBuffer;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    fn err(e: windows::core::Error) -> String {
        e.message().to_string()
    }

    pub fn init_thread() {
        // SAFETY: einmal je Thread, bevor WinRT-Objekte entstehen; ein zweiter Aufruf liefert nur S_FALSE
        let _ = unsafe { windows::Win32::System::WinRT::RoInitialize(windows::Win32::System::WinRT::RO_INIT_MULTITHREADED) };
    }

    fn engine() -> Result<OcrEngine, String> {
        OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| "keine Sprache für die Texterkennung".to_string()) // i18n-ignore (Protokoll)
    }

    pub fn available() -> Result<(), String> {
        init_thread();
        engine().map(|_| ())
    }

    fn recognize(bitmap: &SoftwareBitmap) -> Result<String, String> {
        let result = engine()?.RecognizeAsync(bitmap).map_err(err)?.join().map_err(err)?;
        let mut out = String::new();
        for line in result.Lines().map_err(err)? {
            out.push_str(&line.Text().map_err(err)?.to_string_lossy());
            out.push('\n');
        }
        Ok(out)
    }

    pub fn image_file(path: &Path) -> Result<String, String> {
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        let stream = InMemoryRandomAccessStream::new().map_err(err)?;
        let writer = DataWriter::CreateDataWriter(&stream).map_err(err)?;
        writer.WriteBytes(&bytes).map_err(err)?;
        writer.StoreAsync().map_err(err)?.join().map_err(err)?;
        writer.FlushAsync().map_err(err)?.join().map_err(err)?;
        writer.DetachStream().map_err(err)?;
        stream.Seek(0).map_err(err)?;
        let decoder = BitmapDecoder::CreateAsync(&stream).map_err(err)?.join().map_err(err)?;
        let (w, h) = (decoder.OrientedPixelWidth().map_err(err)?, decoder.OrientedPixelHeight().map_err(err)?);
        let max = OcrEngine::MaxImageDimension().map_err(err)?.min(u32::try_from(MAX_PX).unwrap_or(u32::MAX));
        let transform = BitmapTransform::new().map_err(err)?;
        if w.max(h) > max {
            let f = f64::from(max) / f64::from(w.max(h));
            transform.SetScaledWidth(((f64::from(w) * f).floor() as u32).max(1)).map_err(err)?;
            transform.SetScaledHeight(((f64::from(h) * f).floor() as u32).max(1)).map_err(err)?;
            transform.SetInterpolationMode(BitmapInterpolationMode::Fant).map_err(err)?;
        }
        let bitmap = decoder
            .GetSoftwareBitmapTransformedAsync(BitmapPixelFormat::Bgra8, windows::Graphics::Imaging::BitmapAlphaMode::Premultiplied, &transform, ExifOrientationMode::RespectExifOrientation, ColorManagementMode::DoNotColorManage)
            .map_err(err)?
            .join()
            .map_err(err)?;
        recognize(&bitmap)
    }

    pub fn bitmap(b: &Bitmap) -> Result<String, String> {
        let buffer = CryptographicBuffer::CreateFromByteArray(&b.bgra).map_err(err)?;
        let w = i32::try_from(b.width).map_err(|e| e.to_string())?;
        let h = i32::try_from(b.height).map_err(|e| e.to_string())?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&buffer, BitmapPixelFormat::Bgra8, w, h).map_err(err)?;
        recognize(&bitmap)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{Bitmap, Path};
    use std::process::{Command, Stdio};
    use std::sync::OnceLock;

    /// Sprachen, die Tesseract hier kennt (deu und eng, soweit vorhanden)
    fn langs() -> &'static Result<String, String> {
        static LANGS: OnceLock<Result<String, String>> = OnceLock::new();
        LANGS.get_or_init(|| {
            let out = Command::new("tesseract").arg("--list-langs").stdin(Stdio::null()).output().map_err(|_| "tesseract nicht installiert".to_string())?; // i18n-ignore (Protokoll)
            let list = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
            let have: Vec<&str> = ["deu", "eng"].into_iter().filter(|l| list.lines().any(|x| x.trim() == *l)).collect();
            if have.is_empty() {
                Err("tesseract ohne deu/eng".into()) // i18n-ignore (Protokoll)
            } else {
                Ok(have.join("+"))
            }
        })
    }

    pub fn init_thread() {}

    pub fn available() -> Result<(), String> {
        langs().as_ref().map(|_| ()).map_err(Clone::clone)
    }

    fn run(input: &Path) -> Result<String, String> {
        let langs = langs().as_ref().map_err(Clone::clone)?;
        // ein Kern je Aufruf; die Priorität erbt der Prozess vom (niedrig gestellten) Erkennungs-Thread
        let out = Command::new("tesseract").arg(input).arg("stdout").args(["-l", langs, "--psm", "3"]).env("OMP_THREAD_LIMIT", "1").stdin(Stdio::null()).stderr(Stdio::null()).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("tesseract: {}", out.status));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    pub fn image_file(path: &Path) -> Result<String, String> {
        run(path)
    }

    pub fn bitmap(b: &Bitmap) -> Result<String, String> {
        // Graustufen-PNG in eine Temp-Datei, die gleich wieder verschwindet
        let file = std::env::temp_dir().join(format!("bergwork-ocr-{}-{:?}.png", std::process::id(), std::thread::current().id()));
        let gray: Vec<u8> = b.bgra.as_chunks::<4>().0.iter().map(|p| ((u32::from(p[0]) * 11 + u32::from(p[1]) * 59 + u32::from(p[2]) * 30) / 100) as u8).collect();
        let write = || -> Result<(), String> {
            let mut enc = png::Encoder::new(std::io::BufWriter::new(std::fs::File::create(&file).map_err(|e| e.to_string())?), b.width, b.height);
            enc.set_color(png::ColorType::Grayscale);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().map_err(|e| e.to_string())?.write_image_data(&gray).map_err(|e| e.to_string())
        };
        let result = write().and_then(|()| run(&file));
        let _ = std::fs::remove_file(&file);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gerenderte PDF-Seite erkennen (Windows: eingebaute Texterkennung; Linux/macOS: Tesseract, falls da)
    #[test]
    fn recognizes_a_rendered_page() {
        init_thread();
        if let Err(why) = available() {
            eprintln!("Texterkennung fehlt ({why}): übersprungen");
            return;
        }
        if !crate::pdf::available() {
            eprintln!("pdfium fehlt: übersprungen");
            return;
        }
        let p = std::env::temp_dir().join(format!("bergwork-ocr-{}.pdf", std::process::id()));
        crate::pdf::tests::sample_pdf(&p, "Grenzstein Nordrand RW 32539144,625");
        let b = crate::pdf::render(&p, 1, MAX_PX).unwrap();
        let t = std::time::Instant::now();
        let text = bitmap(&b).unwrap();
        eprintln!("OCR {} ms: {text:?}", t.elapsed().as_millis());
        assert!(text.contains("Grenzstein"), "{text:?}");
        assert!(text.contains("32539144,625") || text.contains("32539144.625"), "{text:?}");
        std::fs::remove_file(p).unwrap();
    }
}
