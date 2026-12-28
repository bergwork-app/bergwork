//! Copy while the clipboard is open. Encode only after releasing it, on the same worker.
const LIMIT: usize = 128 * 1024 * 1024;

fn open(mut attempt: impl FnMut() -> bool) -> bool {
    for n in 0..5 {
        if n > 0 { std::thread::sleep(std::time::Duration::from_millis(8)); }
        if attempt() { return true; }
    }
    false
}

fn size(w: i32, h: i32) -> Option<usize> {
    let bytes = usize::try_from(w).ok()?.checked_mul(usize::try_from(h).ok()?)?.checked_mul(4)?;
    (1..=LIMIT).contains(&bytes).then_some(bytes)
}

enum Picture {
    Png(Vec<u8>),
    Pixels(i32, i32, Vec<u8>, bool),
}

fn picture(data: &[u8], png: bool) -> Option<Picture> {
    if png {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(data));
        let info = decoder.read_header_info().ok()?;
        size(info.width as i32, info.height as i32)?;
        return Some(Picture::Png(data.to_vec()));
    }
    // Preserve explicit BGRA in packed BITMAPV5HEADERs. GDI handles other layouts.
    let field = |i: usize| i32::from_le_bytes(data[i..i + 4].try_into().unwrap());
    if data.len() < 124 || field(0) != 124 || field(12) != (32 << 16 | 1) || field(16) != 3 ||
        field(32) != 0 || [field(40), field(44), field(48), field(52)] != [0xff0000, 0xff00, 0xff, 0xff000000u32 as i32] {
        return None;
    }
    let (w, h) = (field(4), field(8));
    let bytes = size(w, h.checked_abs()?)?;
    Some(Picture::Pixels(w, h, data.get(124..124 + bytes)?.to_vec(), true))
}

fn encode(image: Picture) -> Option<Vec<u8>> {
    let (w, h, mut pixels, alpha) = match image {
        Picture::Png(data) => return Some(data),
        Picture::Pixels(w, h, data, alpha) => (w, h, data, alpha),
    };
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        if !alpha { pixel[3] = 255; } // BI_RGB reserves byte four.
    }
    let stride = w as usize * 4;
    if h > 0 { // positive height is bottom-up
        let mut rows = pixels.chunks_exact_mut(stride);
        while let (Some(a), Some(b)) = (rows.next(), rows.next_back()) { a.swap_with_slice(b); }
    }
    let mut result = Vec::new();
    let mut encoder = png::Encoder::new(&mut result, w as u32, h.unsigned_abs());
    encoder.set_color(png::ColorType::Rgba);
    encoder.write_header().ok()?.write_image_data(&pixels).ok()?;
    (result.len() <= LIMIT).then_some(result)
}

#[cfg(windows)]
pub fn read(window: windows_sys::Win32::Foundation::HWND) -> Option<Vec<u8>> {
    use std::ptr::null_mut;
    use windows_sys::{core::w, Win32::{Graphics::Gdi::*, System::{DataExchange::*, Memory::*}}};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOT};
    // WebView2 takes keyboard focus in a child HWND. Check the foreground root on each
    // attempt so a retry after switching to another application cannot open the clipboard.
    if window.is_null() || !open(|| unsafe {
        let front = GetForegroundWindow();
        !front.is_null() && GetAncestor(front, GA_ROOT) == window && OpenClipboard(null_mut()) != 0
    }) { return None; }
    // SAFETY: clipboard-owned handles remain valid on this thread until CloseClipboard.
    let copy = || unsafe {
        for format in [RegisterClipboardFormatW(w!("PNG")), RegisterClipboardFormatW(w!("image/png")), 17 /* CF_DIBV5 */] {
            if format == 0 { continue; }
            let handle = GetClipboardData(format);
            if handle.is_null() { continue; }
            let len = GlobalSize(handle);
            if !(8..=LIMIT).contains(&len) { continue; }
            let ptr = GlobalLock(handle);
            if ptr.is_null() { continue; }
            let data = picture(std::slice::from_raw_parts(ptr.cast(), len), format != 17);
            GlobalUnlock(handle);
            if data.is_some() { return data; }
        }
        // Windows also supplies CF_BITMAP for CF_DIB and CF_DIBV5.
        let bitmap = GetClipboardData(2);
        let mut bm = BITMAP::default();
        if bitmap.is_null() || GetObjectW(bitmap, size_of::<BITMAP>() as i32, (&raw mut bm).cast()) == 0 { return None; }
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        let mut pixels = vec![0u8; size(w, h)?];
        let mut info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h,
            biPlanes: 1, biBitCount: 32, ..Default::default()
        }, ..Default::default() };
        let dc = GetDC(null_mut());
        if dc.is_null() { return None; }
        let rows = GetDIBits(dc, bitmap, 0, h as u32, pixels.as_mut_ptr().cast(), &mut info, DIB_RGB_COLORS);
        ReleaseDC(null_mut(), dc);
        if rows != h { return None; }
        Some(Picture::Pixels(w, -h, pixels, false))
    };
    let image = copy();
    unsafe { CloseClipboard(); }
    encode(image?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rgba(bytes: &[u8]) -> [u8; 8] {
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let mut pixels = [0; 8];
        reader.next_frame(&mut pixels).unwrap();
        pixels
    }

    #[test]
    fn png_is_passed_through_with_transparency() {
        let pixels = vec![0, 0, 255, 0, 255, 0, 0, 128];
        let png = encode(Picture::Pixels(1, -2, pixels, true)).unwrap();
        assert_eq!(rgba(&png), [255, 0, 0, 0, 0, 0, 255, 128]);
        assert_eq!(encode(picture(&png, true).unwrap()).unwrap(), png);
        assert!(picture(&png[..8], true).is_none());
    }

    #[test]
    fn gdi_top_down_bgrx_is_opaque_even_with_a_zero_reserved_byte() {
        let data = vec![0, 0, 255, 0, 255, 0, 0, 7];
        let png = encode(Picture::Pixels(1, -2, data, false)).unwrap();
        assert_eq!(rgba(&png), [255, 0, 0, 255, 0, 0, 255, 255]);
    }

    #[test]
    fn bottom_up_dibv5_preserves_explicit_alpha_and_rejects_truncation() {
        let mut data = vec![0; 124];
        for (i, n) in [(0, 124u32), (4, 1), (8, 2), (12, 0x200001), (16, 3),
            (40, 0xff0000), (44, 0xff00), (48, 0xff), (52, 0xff000000)] {
            data[i..i + 4].copy_from_slice(&n.to_le_bytes());
        }
        data.extend([255, 0, 0, 127, 0, 0, 255, 0]);
        let png = encode(picture(&data, false).unwrap()).unwrap();
        assert_eq!(rgba(&png), [255, 0, 0, 0, 0, 0, 255, 127]);
        data.pop();
        assert!(picture(&data, false).is_none());
        assert!(picture(&[], false).is_none());
    }

    #[test]
    fn bounds_checked_before_allocating() {
        assert_eq!(size(8192, 4096), Some(LIMIT));
        for (w, h) in [(8192, 4097), (0, 1), (1, -1), (i32::MAX, i32::MAX)] {
            assert!(size(w, h).is_none());
        }
    }

    #[test]
    fn busy_clipboard_retries_briefly_then_gives_up() {
        let mut calls = 0;
        assert!(open(|| { calls += 1; calls == 3 }));
        assert_eq!(calls, 3);
        calls = 0;
        assert!(!open(|| { calls += 1; false }));
        assert_eq!(calls, 5);
    }
}
