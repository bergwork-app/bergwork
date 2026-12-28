//! Windows-Vorschaubild (wie im Explorer): `IShellItemImageFactory::GetImage` nutzt die installierten Thumbnail-Handler
//! (Office, DWG TrueView/AutoCAD, HEIF-/Raw-Erweiterung, Acrobat, SketchUp, PowerToys …). Die Handler sind fremder
//! Code und dürfen nicht in den App-Prozess: das Bild entsteht in einem Hilfsprozess (dieselbe Programmdatei mit
//! `--vorschaubild`, src/main.rs) mit Zeitgrenze; hängt oder stürzt er, bleibt die App unberührt.
//! Probe auf `win` 20.11.2026: PDF/JPG/PNG/WebP/HEIC/TIFF/MP4/TTF bis 1024 px in 1–435 ms.

#[cfg(windows)]
use std::time::{Duration, Instant};

/// Bild über den Hilfsprozess: PNG-Bytes, None = kein Vorschaubild (kein Handler, Zeit überschritten)
#[cfg(windows)]
pub fn image(path: &std::path::Path, size: u32) -> Result<Option<Vec<u8>>, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const TIMEOUT: Duration = Duration::from_secs(5);
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let out = std::env::temp_dir().join(format!("bergwork-vorschaubild-{}-{}.png", std::process::id(), nanos()));
    let mut child = std::process::Command::new(exe)
        .arg("--vorschaubild")
        .arg(path)
        .arg(size.clamp(32, 2560).to_string())
        .arg(&out)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let started = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if started.elapsed() > TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(15));
    };
    let bytes = std::fs::read(&out).ok();
    let _ = std::fs::remove_file(&out);
    Ok(match status {
        Some(s) if s.success() => bytes.filter(|b| b.len() > 8),
        _ => None,
    })
}

#[cfg(windows)]
fn nanos() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

#[cfg(not(windows))]
pub fn image(_path: &std::path::Path, _size: u32) -> Result<Option<Vec<u8>>, String> {
    Ok(None)
}

/// Hilfsprozess: `--vorschaubild <pfad> <größe> <ausgabe.png>`; Rückgabe = Exit-Code
pub fn helper(args: &[String]) -> i32 {
    let (Some(path), Some(size), Some(out)) = (args.first(), args.get(1).and_then(|s| s.parse::<u32>().ok()), args.get(2)) else { return 2 };
    match sys::render(std::path::Path::new(path), size) {
        Some(png) if std::fs::write(out, &png).is_ok() => 0,
        _ => 1,
    }
}

#[cfg(windows)]
mod sys {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_RESIZETOFIT, SIIGBF_THUMBNAILONLY};

    pub fn render(path: &Path, size: u32) -> Option<Vec<u8>> {
        // SAFETY: eigener Prozess, ein Thread; Gegenstück unten
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok();
        let result = (|| {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
            // SAFETY: Pfad nullterminiert, COM initialisiert
            let factory: IShellItemImageFactory = unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None::<&IBindCtx>) }.ok()?;
            let side = i32::try_from(size).ok()?;
            // Nur echte Vorschaubilder (kein Programmsymbol als Ersatz)
            // SAFETY: gültige Fabrik; die Bitmap wird unten freigegeben
            let bmp = unsafe { factory.GetImage(SIZE { cx: side, cy: side }, SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK | SIIGBF_RESIZETOFIT) }.ok()?;
            let png = to_png(bmp);
            // SAFETY: von GetImage erzeugt
            unsafe {
                let _ = DeleteObject(HGDIOBJ(bmp.0));
            }
            png
        })();
        if com {
            // SAFETY: nach erfolgreichem CoInitializeEx im selben Thread
            unsafe { CoUninitialize() };
        }
        result
    }

    fn to_png(bmp: HBITMAP) -> Option<Vec<u8>> {
        let mut info = BITMAP::default();
        // SAFETY: Ausgabe in eine lokale Struktur passender Größe
        if unsafe { GetObjectW(HGDIOBJ(bmp.0), std::mem::size_of::<BITMAP>() as i32, Some(std::ptr::from_mut(&mut info).cast())) } == 0 {
            return None;
        }
        let (w, h) = (u32::try_from(info.bmWidth).ok()?, u32::try_from(info.bmHeight).ok()?);
        if w == 0 || h == 0 || w > 4096 || h > 4096 {
            return None;
        }
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: info.bmWidth, biHeight: -info.bmHeight, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
            ..Default::default()
        };
        let mut px = vec![0u8; (w * h * 4) as usize];
        // SAFETY: Puffer passt zu Breite × Höhe × 4, DC danach freigegeben
        let lines = unsafe {
            let dc = CreateCompatibleDC(None);
            let n = GetDIBits(dc, bmp, 0, h, Some(px.as_mut_ptr().cast()), &mut bmi, DIB_RGB_COLORS);
            let _ = DeleteDC(dc);
            n
        };
        if lines <= 0 {
            return None;
        }
        // BGRA → RGBA; ohne Alpha (alles 0) deckend
        let opaque = px.as_chunks::<4>().0.iter().all(|p| p[3] == 0);
        for p in px.as_chunks_mut::<4>().0 {
            p.swap(0, 2);
            if opaque {
                p[3] = 255;
            }
        }
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, w, h);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().ok()?.write_image_data(&px).ok()?;
        }
        Some(out)
    }
}

#[cfg(not(windows))]
mod sys {
    pub fn render(_path: &std::path::Path, _size: u32) -> Option<Vec<u8>> {
        None
    }
}
