//! „Öffnen mit“ wie im Windows-Explorer und das Symbol des Programms je Dateiendung.
//!
//! - [`file_types`]: je Endung das Symbol, das der Explorer zeigt (Dateityp-Symbol, kommt vom zugeordneten Programm),
//!   das Symbol und den Namen des Standardprogramms, den Typnamen („Adobe Acrobat Document“) und ob es „Drucken“ gibt.
//!   Nur über die Endung (`SHGFI_USEFILEATTRIBUTES`, `AssocQueryString`) – die Datei selbst wird nie angefasst, eine
//!   OneDrive-Datei „nur online“ wird also nicht heruntergeladen. Je Endung zwischengespeichert.
//! - [`handlers`]: die für die Endung empfohlenen Programme (dieselbe Liste wie Explorer „Öffnen mit ›“, über
//!   `SHAssocEnumHandlers`), mit Symbol; [`open_with`] startet eines davon (`IAssocHandler::Invoke`).
//! - [`choose`]: der echte Windows-Dialog „Öffnen mit“ (`SHOpenWithDialog`) samt „Immer diese App verwenden“ – die
//!   Standard-Zuordnung setzt Windows selbst, die App schreibt nichts in die Registrierung.
//!
//! Linux/macOS: keine Programmliste und kein Dialog; die Oberfläche bietet die Einträge nur unter Windows an.
//! Symbole gehen als `data:image/png;base64,…` an die Oberfläche (32 × 32, angezeigt mit 16 px → scharf bis 200 %).

use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TypeInfo {
    /// Endung ohne Punkt, klein
    pub ext: String,
    /// Name des Standardprogramms („Adobe Acrobat“), fehlt ohne Zuordnung
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
    /// Symbol des Standardprogramms
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_icon: Option<String>,
    /// Dateityp-Symbol wie im Explorer
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_icon: Option<String>,
    /// Typname wie in der Explorer-Spalte „Typ“
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_name: Option<String>,
    /// Endung hat ein Verb „Drucken“
    pub can_print: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Handler {
    /// Kennung für [`open_with`] (Programmpfad bzw. App-Kennung laut Windows)
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Standardprogramm der Endung
    pub default: bool,
}

/// Endungen mit eigenem Symbol je Datei (Programme, Verknüpfungen …): kein Typ-Symbol, sonst zeigten alle dasselbe
const PER_FILE_ICON: &[&str] = &["exe", "lnk", "ico", "url", "cur", "ani", "scr", "msi", "appref-ms", "website"];

/// Endung einer Datei: klein, ohne Punkt; leer = keine
pub fn ext_of(name: &str) -> String {
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    match name.rfind('.') {
        Some(i) if i > 0 && i + 1 < name.len() => name[i + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// Endung für die Abfragen geeignet? (nur Buchstaben/Ziffern/-/_, kurz; keine Pfade oder Steuerzeichen)
pub fn valid_ext(ext: &str) -> bool {
    !ext.is_empty() && ext.len() <= 16 && ext.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

type Cache = std::sync::Mutex<std::collections::HashMap<String, TypeInfo>>;

fn cache() -> std::sync::MutexGuard<'static, std::collections::HashMap<String, TypeInfo>> {
    static CACHE: std::sync::OnceLock<Cache> = std::sync::OnceLock::new();
    CACHE.get_or_init(Cache::default).lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Typinfos je Endung (zwischengespeichert; [`forget`] leert nach einer Änderung der Zuordnung)
pub fn file_types(exts: &[String]) -> Vec<TypeInfo> {
    let mut out = Vec::with_capacity(exts.len());
    let mut missing = Vec::new();
    {
        let known = cache();
        for e in exts {
            let e = e.trim_start_matches('.').to_lowercase();
            if !valid_ext(&e) {
                continue;
            }
            match known.get(&e) {
                Some(info) => out.push(info.clone()),
                None if !missing.contains(&e) => missing.push(e),
                None => {}
            }
        }
    }
    if missing.is_empty() {
        return out;
    }
    let fresh = with_com(|| missing.iter().map(|e| if PER_FILE_ICON.contains(&e.as_str()) { TypeInfo { ext: e.clone(), ..TypeInfo::default() } } else { sys::type_info(e) }).collect::<Vec<_>>());
    let mut known = cache();
    for info in fresh {
        known.insert(info.ext.clone(), info.clone());
        out.push(info);
    }
    out
}

/// Zwischenspeicher verwerfen (nach „Öffnen mit“ mit „Immer“ kann sich das Standardprogramm geändert haben)
pub fn forget() {
    cache().clear();
}

/// Hat Windows für die Endung der Datei ein Standardprogramm (#314)? Ohne öffnet Windows „Wählen Sie eine App aus“.
/// Vorsichtig: `Some(false)` nur, wenn Windows ausdrücklich „keine Zuordnung“ meldet; jeder andere Fehler und
/// außerhalb von Windows `None` (die Datei geht wie bisher ans System). Ohne bzw. mit ungültiger Endung: `None`.
pub fn has_app(name: &str) -> Option<bool> {
    let ext = ext_of(name);
    if !valid_ext(&ext) {
        return None;
    }
    #[cfg(windows)]
    return with_com(|| sys::has_app(&ext));
    #[cfg(not(windows))]
    None
}

/// Antwort von `AssocQueryString` je Abfrage: Wert, ausdrücklich keine Zuordnung, anderer Fehler (HRESULT)
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (sys) und in Tests
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Assoc {
    Found,
    NoAssociation,
    Other(i32),
}

/// Entscheidung aus den Antworten: irgendein Wert (ProgID, App-ID der Store-App, Befehl, Programm) = hat Programm;
/// „keine Zuordnung“ nur, wenn alle Abfragen genau das melden; sonst unbekannt
#[cfg_attr(not(windows), allow(dead_code))] // nur unter Windows (sys) und in Tests
pub fn decide(answers: &[Assoc]) -> Option<bool> {
    if answers.contains(&Assoc::Found) {
        Some(true)
    } else if !answers.is_empty() && answers.iter().all(|a| *a == Assoc::NoAssociation) {
        Some(false)
    } else {
        None
    }
}

/// Empfohlene Programme für die Endung der Datei, Standardprogramm zuerst
pub fn handlers(path: &std::path::Path) -> Vec<Handler> {
    let ext = ext_of(&path.to_string_lossy());
    if !valid_ext(&ext) {
        return Vec::new();
    }
    with_com(|| sys::handlers(&ext))
}

/// Datei mit einem Programm aus [`handlers`] öffnen
pub fn open_with(path: &std::path::Path, id: &str) -> Result<(), String> {
    let ext = ext_of(&path.to_string_lossy());
    if !valid_ext(&ext) {
        return Err(tr("Keine Dateiendung.", "No file extension.").into());
    }
    with_com(|| sys::open_with(path, &ext, id))
}

/// Windows-Dialog „Öffnen mit“ (mit „Immer diese App verwenden“); `Ok(false)` = abgebrochen
pub fn choose(path: &std::path::Path, parent: Option<isize>) -> Result<bool, String> {
    let r = with_com(|| sys::choose(path, parent));
    forget();
    r
}

/// Drucken über das Verb „print“ der Endung
pub fn print(path: &std::path::Path) -> Result<(), String> {
    with_com(|| sys::print(path))
}

/// Windows-Eigenschaften der Datei (Sicherheit, Details, Vorgängerversionen)
pub fn properties(path: &std::path::Path, parent: Option<isize>) -> Result<(), String> {
    with_com(|| sys::properties(path, parent))
}

/// OneDrive wie im Explorer: „Immer auf diesem Gerät behalten“ (`keep`) bzw. „Speicherplatz freigeben“, bei Ordnern
/// samt Inhalt. Setzt nur die Attribute (wie `attrib +P -U` / `attrib -P +U`); Herunterladen bzw. Entladen erledigt
/// OneDrive selbst. Nur innerhalb eines OneDrive-Sync-Ordners. Ergebnis: Anzahl geänderter Einträge.
pub fn set_offline(path: &std::path::Path, keep: bool) -> Result<usize, String> {
    let roots = crate::onedrive::sync_roots();
    if !roots.iter().any(|r| crate::fsops::inside(path, std::path::Path::new(&r.path))) {
        return Err(tr("Geht nur in einem OneDrive-Ordner.", "Only possible inside a OneDrive folder.").into());
    }
    sys::set_offline(path, keep)
}

#[cfg_attr(not(windows), allow(dead_code))]
/// Neue Attribute: Pinned/Unpinned umschalten, nur setzbare Bits behalten (Rest verwaltet das System)
pub fn offline_attributes(old: u32, keep: bool) -> u32 {
    use crate::fsops::attr::{PINNED, UNPINNED};
    // READONLY, HIDDEN, SYSTEM, ARCHIVE, NORMAL, TEMPORARY, OFFLINE, NOT_CONTENT_INDEXED
    const SETTABLE: u32 = 0x1 | 0x2 | 0x4 | 0x20 | 0x80 | 0x100 | 0x1000 | 0x2000;
    let new = (old & SETTABLE & !0x80) | if keep { PINNED } else { UNPINNED };
    if new == 0 { 0x80 } else { new }
}

use crate::i18n::tr;

/// Shell-Aufrufe brauchen COM im Single-Thread-Apartment: eigener Thread je Aufruf (die Aufrufer laufen ohnehin
/// außerhalb des Fenster-Threads, damit ein Dialog die Oberfläche nicht anhält)
fn with_com<T: Send>(f: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|s| {
        s.spawn(move || {
            let _com = sys::Com::init();
            f()
        })
        .join()
        .unwrap_or_else(|e| std::panic::resume_unwind(e))
    })
}

#[cfg(windows)]
mod sys {
    use super::{Handler, TypeInfo};
    use crate::i18n::tr;
    use base64::Engine;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
    };
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, IDataObject, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{
        AssocQueryStringW, ExtractIconExW, IAssocHandler, IShellItem, SHAssocEnumHandlers, SHCreateItemFromParsingName, SHGetFileInfoW, SHLoadIndirectString,
        SHObjectProperties, SHOpenWithDialog, ShellExecuteExW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCF_NOTRUNCATE, ASSOCSTR, ASSOCSTR_APPID, ASSOCSTR_COMMAND, ASSOCSTR_EXECUTABLE,
        ASSOCSTR_FRIENDLYAPPNAME, ASSOCSTR_PROGID, ASSOC_FILTER_RECOMMENDED, BHID_DataObject, OAIF_ALLOW_REGISTRATION, OAIF_EXEC, OAIF_REGISTER_EXT, OPENASINFO, SEE_MASK_FLAG_NO_UI,
        SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_TYPENAME, SHGFI_USEFILEATTRIBUTES, SHOP_FILEPATH,
    };
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO, SW_SHOWNORMAL};

    pub struct Com(bool);
    impl Com {
        pub fn init() -> Self {
            // SAFETY: eigener Thread, Gegenstück in Drop
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
            Self(hr.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: nur nach erfolgreichem CoInitializeEx im selben Thread
                unsafe { CoUninitialize() };
            }
        }
    }

    fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
        s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Von COM vergebene Zeichenkette lesen und freigeben
    fn take(p: PWSTR) -> Option<String> {
        if p.is_null() {
            return None;
        }
        // SAFETY: nullterminiert, von der Shell mit CoTaskMemAlloc vergeben
        let s = unsafe { p.to_string() }.ok();
        unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
        s.filter(|s| !s.is_empty())
    }

    fn assoc(kind: ASSOCSTR, ext: &str, verb: Option<&str>) -> Option<String> {
        let ext = wide(format!(".{ext}"));
        let verb = verb.map(wide);
        let verb_ptr = verb.as_ref().map_or(PCWSTR::null(), |v| PCWSTR(v.as_ptr()));
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        // SAFETY: Puffer mit Länge, Zeichenketten nullterminiert
        let hr = unsafe { AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_NOTRUNCATE, kind, PCWSTR(ext.as_ptr()), verb_ptr, Some(PWSTR(buf.as_mut_ptr())), &mut len) };
        if hr.is_err() {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..end])).filter(|s| !s.is_empty())
    }

    /// `ERROR_NO_ASSOCIATION` als HRESULT
    const NO_ASSOCIATION: i32 = 0x8007_0483_u32 as i32;
    /// ProgID (auch die AppX-ProgID der Store-App, z. B. Fotos), App-ID, Befehl, Programmdatei
    pub const KINDS: [(&str, ASSOCSTR); 4] = [("progid", ASSOCSTR_PROGID), ("appid", ASSOCSTR_APPID), ("command", ASSOCSTR_COMMAND), ("executable", ASSOCSTR_EXECUTABLE)];

    /// Eine Abfrage (`ASSOCF_INIT_IGNOREUNKNOWN`: nicht „Öffnen mit“ als Ersatz)
    pub fn query(kind: ASSOCSTR, ext: &str) -> super::Assoc {
        let wext = wide(format!(".{ext}"));
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        // SAFETY: Puffer mit Länge, Zeichenkette nullterminiert
        let hr = unsafe { AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_NOTRUNCATE, kind, PCWSTR(wext.as_ptr()), PCWSTR::null(), Some(PWSTR(buf.as_mut_ptr())), &mut len) };
        if hr.0 == NO_ASSOCIATION {
            super::Assoc::NoAssociation
        } else if hr.is_err() {
            super::Assoc::Other(hr.0)
        } else if buf.first().is_some_and(|&c| c != 0) {
            super::Assoc::Found
        } else {
            // leer: weder Wert noch ausdrücklich keine Zuordnung
            super::Assoc::Other(0)
        }
    }

    pub fn has_app(ext: &str) -> Option<bool> {
        let mut answers = Vec::with_capacity(KINDS.len());
        for (_, kind) in KINDS {
            let a = query(kind, ext);
            if a == super::Assoc::Found {
                return Some(true);
            }
            answers.push(a);
        }
        super::decide(&answers)
    }

    pub fn type_info(ext: &str) -> TypeInfo {
        let mut info = TypeInfo { ext: ext.to_owned(), ..TypeInfo::default() };
        let name = wide(format!("x.{ext}"));
        let mut sfi = SHFILEINFOW::default();
        // SAFETY: nur über die Endung (USEFILEATTRIBUTES), es wird keine Datei geöffnet
        let ok = unsafe {
            SHGetFileInfoW(PCWSTR(name.as_ptr()), FILE_ATTRIBUTE_NORMAL, Some(&mut sfi), std::mem::size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON | SHGFI_TYPENAME | SHGFI_USEFILEATTRIBUTES)
        };
        if ok != 0 {
            if !sfi.hIcon.is_invalid() {
                info.type_icon = icon_png(sfi.hIcon);
                // SAFETY: von SHGetFileInfo für uns erzeugt
                let _ = unsafe { DestroyIcon(sfi.hIcon) };
            }
            let end = sfi.szTypeName.iter().position(|&c| c == 0).unwrap_or(sfi.szTypeName.len());
            info.type_name = Some(String::from_utf16_lossy(&sfi.szTypeName[..end])).filter(|s| !s.is_empty());
        }
        info.app_name = assoc(ASSOCSTR_FRIENDLYAPPNAME, ext, None);
        info.can_print = assoc(ASSOCSTR_COMMAND, ext, Some("print")).is_some();
        if info.app_name.is_some() {
            let raw = enumerate_raw(ext);
            let default = default_index(ext, &raw);
            info.app_icon = default.and_then(|i| handler_icon(&raw[i].0)).or_else(|| assoc(ASSOCSTR_EXECUTABLE, ext, None).and_then(|exe| icon_at(&exe, 0)));
        }
        info
    }

    /// Empfohlene Programme samt Objekt (zum Starten)
    fn enumerate_raw(ext: &str) -> Vec<(IAssocHandler, String, String)> {
        let ext = wide(format!(".{ext}"));
        let mut out = Vec::new();
        // SAFETY: COM ist im Thread initialisiert
        let Ok(list) = (unsafe { SHAssocEnumHandlers(PCWSTR(ext.as_ptr()), ASSOC_FILTER_RECOMMENDED) }) else {
            return out;
        };
        for _ in 0..64 {
            let mut one = [None];
            let mut got = 0u32;
            // SAFETY: Feld mit einem Platz
            if unsafe { list.Next(&mut one, Some(std::ptr::from_mut(&mut got))) }.is_err() || got == 0 {
                break;
            }
            let Some(h) = one[0].take() else { break };
            // SAFETY: gültiges Objekt aus der Aufzählung
            let id = unsafe { h.GetName() }.ok().and_then(take);
            let name = unsafe { h.GetUIName() }.ok().and_then(take);
            if let (Some(id), Some(name)) = (id, name) {
                out.push((h, id, name));
            }
        }
        out
    }

    /// Welches der Programme ist das Standardprogramm? Erst nach Programmpfad, dann nach Anzeigename
    fn default_index(ext: &str, raw: &[(IAssocHandler, String, String)]) -> Option<usize> {
        let exe = assoc(ASSOCSTR_EXECUTABLE, ext, None);
        let name = assoc(ASSOCSTR_FRIENDLYAPPNAME, ext, None);
        raw.iter()
            .position(|(_, id, _)| exe.as_deref().is_some_and(|e| e.eq_ignore_ascii_case(id)))
            .or_else(|| raw.iter().position(|(_, _, n)| name.as_deref() == Some(n.as_str())))
    }

    fn enumerate(ext: &str) -> Vec<Handler> {
        let raw = enumerate_raw(ext);
        let default = default_index(ext, &raw);
        let mut list: Vec<Handler> = raw.iter().enumerate().map(|(i, (h, id, name))| Handler { icon: handler_icon(h), id: id.clone(), name: name.clone(), default: Some(i) == default }).collect();
        if let Some(d) = default {
            let d = list.remove(d);
            list.insert(0, d);
        }
        list
    }

    pub fn handlers(ext: &str) -> Vec<Handler> {
        enumerate(ext)
    }

    fn handler_icon(h: &IAssocHandler) -> Option<String> {
        let mut path = PWSTR::null();
        let mut index = 0i32;
        // SAFETY: Ausgabezeiger auf lokale Werte
        unsafe { h.GetIconLocation(&mut path, &mut index) }.ok()?;
        let path = take(path)?;
        icon_at(&path, index)
    }

    /// Symbol aus „Pfad,Index“; Store-Apps liefern „@{Paket?ms-resource://…}“ → Bilddatei des Pakets
    fn icon_at(path: &str, index: i32) -> Option<String> {
        if path.starts_with('@') {
            let src = wide(path);
            let mut buf = vec![0u16; 1024];
            // SAFETY: Puffer mit Länge
            unsafe { SHLoadIndirectString(PCWSTR(src.as_ptr()), &mut buf, None) }.ok()?;
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            let file = String::from_utf16_lossy(&buf[..end]);
            let bytes = std::fs::read(&file).ok().filter(|b| b.starts_with(b"\x89PNG") && b.len() < 512 * 1024)?;
            return Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
        }
        let file = wide(std::env::var("SystemRoot").map_or_else(|_| path.to_owned(), |root| path.replace("%SystemRoot%", &root).replace("%systemroot%", &root)));
        let mut large = HICON::default();
        // SAFETY: ein Symbol in eine lokale Variable
        let n = unsafe { ExtractIconExW(PCWSTR(file.as_ptr()), index, Some(&mut large), None, 1) };
        if n == 0 || large.is_invalid() {
            return None;
        }
        let png = icon_png(large);
        // SAFETY: von ExtractIconEx für uns erzeugt
        let _ = unsafe { DestroyIcon(large) };
        png
    }

    /// HICON → PNG (Farbbild mit Alpha; alte Symbole ohne Alpha über die Maske)
    fn icon_png(icon: HICON) -> Option<String> {
        let mut ii = ICONINFO::default();
        // SAFETY: gültiges Symbol, Bitmaps danach freigegeben
        unsafe { GetIconInfo(icon, &mut ii) }.ok()?;
        let result = (|| {
            let (w, h, mut px) = bitmap_bgra(ii.hbmColor)?;
            if px.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
                // kein Alpha: Maske (weiß = durchsichtig)
                let (mw, mh, mask) = bitmap_bgra(ii.hbmMask)?;
                if mw != w || mh < h {
                    return None;
                }
                for (p, m) in px.as_chunks_mut::<4>().0.iter_mut().zip(mask.as_chunks::<4>().0) {
                    p[3] = if m[0] == 0 { 255 } else { 0 };
                }
            }
            for p in px.as_chunks_mut::<4>().0 {
                p.swap(0, 2);
            }
            let mut out = Vec::new();
            {
                let mut enc = png::Encoder::new(&mut out, w, h);
                enc.set_color(png::ColorType::Rgba);
                enc.set_depth(png::BitDepth::Eight);
                enc.write_header().ok()?.write_image_data(&px).ok()?;
            }
            Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out)))
        })();
        // SAFETY: von GetIconInfo erzeugte Bitmaps
        unsafe {
            if !ii.hbmColor.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(ii.hbmColor.0));
            }
            if !ii.hbmMask.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(ii.hbmMask.0));
            }
        }
        result
    }

    /// Bitmap als 32-Bit-BGRA, oben beginnend
    fn bitmap_bgra(bmp: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
        if bmp.is_invalid() {
            return None;
        }
        let mut info = BITMAP::default();
        // SAFETY: Ausgabe in eine lokale Struktur passender Größe
        if unsafe { GetObjectW(HGDIOBJ(bmp.0), std::mem::size_of::<BITMAP>() as i32, Some(std::ptr::from_mut(&mut info).cast())) } == 0 {
            return None;
        }
        let (w, h) = (u32::try_from(info.bmWidth).ok()?, u32::try_from(info.bmHeight).ok()?);
        if w == 0 || h == 0 || w > 256 || h > 512 {
            return None;
        }
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: info.bmWidth,
            biHeight: -info.bmHeight,
            biPlanes: 1,
            biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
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
        (lines > 0).then_some((w, h, px))
    }

    fn data_object(path: &Path) -> Result<IDataObject, String> {
        let p = wide(path);
        // SAFETY: COM initialisiert; Pfad nullterminiert. Das Element wird nur beschrieben, nicht gelesen (OneDrive lädt nichts)
        let item: IShellItem = unsafe { SHCreateItemFromParsingName(PCWSTR(p.as_ptr()), None::<&IBindCtx>) }.map_err(|e| e.message())?;
        unsafe { item.BindToHandler(None::<&IBindCtx>, &BHID_DataObject) }.map_err(|e| e.message())
    }

    pub fn open_with(path: &Path, ext: &str, id: &str) -> Result<(), String> {
        let (h, _, _) = enumerate_raw(ext).into_iter().find(|(_, hid, _)| hid == id).ok_or_else(|| tr("Programm nicht mehr zugeordnet.", "Program is no longer associated.").to_owned())?;
        let data = data_object(path)?;
        // SAFETY: gültige Objekte
        // Wie Explorer „Öffnen mit ›“: klassische Programme startet Windows dabei über OpenWith.exe (COM-Server)
        unsafe { h.Invoke(&data) }.map_err(|e| e.message())
    }

    pub fn choose(path: &Path, parent: Option<isize>) -> Result<bool, String> {
        let p = wide(path);
        let info = OPENASINFO { pcszFile: PCWSTR(p.as_ptr()), pcszClass: PCWSTR::null(), oaifInFlags: OAIF_ALLOW_REGISTRATION | OAIF_REGISTER_EXT | OAIF_EXEC };
        let parent = parent.map(|h| HWND(h as *mut _));
        // SAFETY: Struktur und Pfad leben bis zum Ende des (modalen) Dialogs
        match unsafe { SHOpenWithDialog(parent, &info) } {
            Ok(()) => Ok(true),
            // ERROR_CANCELLED
            Err(e) if e.code().0 as u32 == 0x8007_04C7 => Ok(false),
            Err(e) => Err(e.message()),
        }
    }

    pub fn print(path: &Path) -> Result<(), String> {
        let p = wide(path);
        let verb = wide("print");
        let mut sei = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(p.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        // SAFETY: Zeichenketten leben bis zum Ende des Aufrufs (NOASYNC)
        unsafe { ShellExecuteExW(&mut sei) }.map_err(|e| e.message())
    }

    pub fn set_offline(path: &Path, keep: bool) -> Result<usize, String> {
        use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_FLAGS_AND_ATTRIBUTES};
        fn one(path: &Path, keep: bool, count: &mut usize) -> Result<(), String> {
            let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
            let old = crate::fsops::attributes(&meta);
            let new = super::offline_attributes(old, keep);
            let p = wide(path);
            // SAFETY: Pfad nullterminiert; nur Attribute, der Inhalt wird nicht gelesen
            unsafe { SetFileAttributesW(PCWSTR(p.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(new)) }.map_err(|e| e.message())?;
            *count += 1;
            if meta.is_dir() {
                for entry in std::fs::read_dir(path).map_err(|e| e.to_string())?.flatten() {
                    one(&entry.path(), keep, count)?;
                }
            }
            Ok(())
        }
        let mut count = 0;
        one(path, keep, &mut count)?;
        Ok(count)
    }

    pub fn properties(path: &Path, parent: Option<isize>) -> Result<(), String> {
        let p = wide(path);
        let parent = parent.map(|h| HWND(h as *mut _));
        // SAFETY: Pfad nullterminiert; der Dialog läuft nicht modal in der Shell weiter
        let ok = unsafe { SHObjectProperties(parent, SHOP_FILEPATH, PCWSTR(p.as_ptr()), PCWSTR::null()) };
        // Das Fenster öffnet die Shell in einem eigenen Thread des Prozesses; es bleibt offen, solange die App läuft
        if ok.as_bool() {
            Ok(())
        } else {
            Err(tr("Eigenschaften nicht verfügbar.", "Properties not available.").into())
        }
    }
}

#[cfg(not(windows))]
mod sys {
    use super::{Handler, TypeInfo};
    use crate::i18n::tr;
    use std::path::Path;

    pub struct Com;
    impl Com {
        pub const fn init() -> Self {
            Self
        }
    }
    pub fn type_info(ext: &str) -> TypeInfo {
        TypeInfo { ext: ext.to_owned(), ..TypeInfo::default() }
    }
    pub const fn handlers(_ext: &str) -> Vec<Handler> {
        Vec::new()
    }
    pub fn open_with(_path: &Path, _ext: &str, _id: &str) -> Result<(), String> {
        Err(tr("„Öffnen mit“ gibt es hier nur unter Windows.", "“Open with” is only available on Windows here.").into())
    }
    pub fn choose(path: &Path, _parent: Option<isize>) -> Result<bool, String> {
        open_with(path, "", "").map(|()| false)
    }
    pub fn print(path: &Path) -> Result<(), String> {
        open_with(path, "", "")
    }
    pub fn properties(path: &Path, _parent: Option<isize>) -> Result<(), String> {
        open_with(path, "", "")
    }
    pub fn set_offline(_path: &Path, _keep: bool) -> Result<usize, String> {
        Err(tr("Geht nur unter Windows.", "Only available on Windows.").into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extensions_are_lowercase_without_dot() {
        assert_eq!(ext_of("Plan.PDF"), "pdf");
        assert_eq!(ext_of(r"C:\Projekte\25-014\Lageplan.v2.dwg"), "dwg");
        assert_eq!(ext_of("/home/x/.bashrc"), "");
        assert_eq!(ext_of("ohne"), "");
        assert_eq!(ext_of("punkt."), "");
    }

    /// #314: „kein Programm“ nur, wenn jede Abfrage ausdrücklich keine Zuordnung meldet; ein Wert reicht für „hat
    /// Programm“ (Store-App: ProgID/App-ID ohne Befehl); andere Fehler, leere Antworten: unbekannt (an Windows)
    #[test]
    fn has_app_decides_fail_safe() {
        use Assoc::{Found, NoAssociation, Other};
        assert_eq!(decide(&[NoAssociation; 4]), Some(false));
        assert_eq!(decide(&[Found, Other(-1), Other(-1), Other(-1)]), Some(true));
        assert_eq!(decide(&[NoAssociation, Found, NoAssociation, NoAssociation]), Some(true));
        assert_eq!(decide(&[NoAssociation, NoAssociation, Other(-2_147_024_891), NoAssociation]), None);
        assert_eq!(decide(&[NoAssociation, Other(0), NoAssociation, NoAssociation]), None);
        assert_eq!(decide(&[]), None);
        // ohne bzw. mit ungültiger Endung: unbekannt
        assert_eq!(has_app("Scan ohne Endung"), None);
        assert_eq!(has_app("Scan.p df"), None);
        #[cfg(not(windows))]
        assert_eq!(has_app("Scan Nord.bwunbekannt314"), None);
    }

    /// Windows echt (auf `win`): erfundene Endung ohne Programm, übliche mit; je Endung HRESULT und Dauer jeder Abfrage
    #[cfg(windows)]
    #[test]
    fn has_app_on_this_windows() {
        let erfunden = "Scan Nord.bwunbekannt314";
        let t = std::time::Instant::now();
        let r = has_app(erfunden);
        eprintln!("has_app {erfunden}: {r:?} ({} ms)", t.elapsed().as_millis());
        for ext in ["bwunbekannt314", "pdf", "jpg", "txt", "docx", "laz"] {
            let line: Vec<String> = with_com(|| {
                sys::KINDS
                    .iter()
                    .map(|(name, kind)| {
                        let t = std::time::Instant::now();
                        let a = sys::query(*kind, ext);
                        format!("{name}={a:?} {} µs", t.elapsed().as_micros())
                    })
                    .collect()
            });
            let t = std::time::Instant::now();
            let r = has_app(&format!("x.{ext}"));
            eprintln!("has_app .{ext}: {r:?} ({} µs) | {}", t.elapsed().as_micros(), line.join(", "));
        }
        assert_eq!(r, Some(false));
        for ext in ["pdf", "jpg", "txt", "docx"] {
            assert_eq!(has_app(&format!("x.{ext}")), Some(true), ".{ext}");
        }
    }

    #[test]
    fn rejects_odd_extensions() {
        assert!(valid_ext("pdf"));
        assert!(valid_ext("appref-ms"));
        assert!(!valid_ext(""));
        assert!(!valid_ext("p df"));
        assert!(!valid_ext("x\\y"));
        assert!(!valid_ext("abcdefghijklmnopq"));
    }

    #[test]
    fn caches_and_skips_invalid() {
        let out = file_types(&[".PDF".into(), "pdf".into(), "../x".into(), "lnk".into()]);
        let exts: Vec<_> = out.iter().map(|i| i.ext.as_str()).collect();
        assert_eq!(exts, ["pdf", "lnk"]);
        // Symbol je Datei: nie ein Typ-Symbol
        assert!(out[1].type_icon.is_none());
        // zweiter Aufruf aus dem Zwischenspeicher, gleiches Ergebnis; nach `forget` neu gefragt, gleiches Ergebnis
        assert_eq!(file_types(&["pdf".into()])[0], out[0]);
        forget();
        assert!(cache().is_empty());
        assert_eq!(file_types(&["pdf".into()])[0], out[0]);
    }

    #[test]
    fn offline_attributes_toggle_pin_only() {
        use crate::fsops::attr::{PINNED, RECALL_ON_DATA_ACCESS, UNPINNED};
        // nur online (Recall-Bit, vom System verwaltet) → behalten: Pinned, Recall-Bit nicht mitschreiben
        assert_eq!(offline_attributes(0x20 | RECALL_ON_DATA_ACCESS | UNPINNED, true), 0x20 | PINNED);
        assert_eq!(offline_attributes(0x20 | PINNED | 0x1, false), 0x20 | 0x1 | UNPINNED);
        assert_eq!(offline_attributes(0x80, true), PINNED);
    }

    #[test]
    fn offline_only_inside_onedrive() {
        assert!(set_offline(std::path::Path::new("/kein/onedrive/a.pdf"), true).is_err());
    }

    #[cfg(not(windows))]
    #[test]
    fn other_systems_offer_nothing() {
        assert!(handlers(std::path::Path::new("/tmp/a.pdf")).is_empty());
        assert!(open_with(std::path::Path::new("/tmp/a.pdf"), "x").is_err());
    }
}
