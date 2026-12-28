//! Tragbare Geräte unter „Dieser PC“ (Rückmeldung 26.11.2026: der TSC5 per USB fehlte, der Explorer zeigt ihn): Geräte mit
//! MTP/WPD (Trimble-Controller, Handy, Kamera) haben keinen Laufwerksbuchstaben und keinen Dateipfad. Der Explorer
//! zeigt sie über den Shell-Namensraum; genau den nutzt dieses Modul, damit die App dasselbe sieht wie der Explorer.
//!
//! - **Erkennen** ([`fingerprint`], [`list`]): Geräteschnittstellen der Klasse WPD (`CM_Get_Device_Interface_ListW`,
//!   billig, ohne den Shell-Ordner „Dieser PC“ aufzuzählen, der an getrennten Netzlaufwerken hängen kann). USB-Sticks
//!   meldet Windows dort auch (`SWD#WPDBUSENUM`); die haben einen Buchstaben und stehen schon unter den Laufwerken
//!   (src/drives.rs), also nicht doppelt. Je Gerät wird das Shell-Element `::{Dieser PC}\<Schnittstelle>` geöffnet;
//!   geht das nicht, ist es (noch) kein Gerät mit Inhalt.
//! - **Lesen** ([`children`]): eine Ebene je Aufruf (Speicher, Ordner, Dateien) über `IShellItem` → `BHID_EnumItems`.
//!   Ein Eintrag wird über **Gerät + Pfad** angesprochen: der Pfad sind die relativen Namen je Ebene
//!   (`SIGDN_PARENTRELATIVEPARSING`), gegangen wird ab dem Geräte-Element Schritt für Schritt
//!   (`SHCreateItemFromRelativeName`, sonst das Kind mit gleichem Namen aus der Aufzählung). Bis 0.1.42 wurde der
//!   absolute Shell-Pfad neu geparst; das scheitert bei MTP-Speichern mit E_INVALIDARG (#233, Rückmeldung 27.11. mit einem
//!   Handy: Speicher sichtbar, Öffnen „Falscher Parameter.“).
//! - **Fehler** ([`Fail`]): Schritt (`device`, `parse`, `bind`, `next`, `dest`, `copy`), Ebene und HRESULT gehen an
//!   die Seite und ins Protokoll (ohne Namen und Pfade); die Seite sagt „entsperren“ nur bei den passenden Codes.
//! - **Kopieren** ([`copy_out`], [`copy_in`]): `IFileOperation` wie der Explorer, ohne Dialoge. Nie überschreiben: Die
//!   App wählt vorher einen freien Namen („Plan (2).pdf“, [`free_name`]), dazu als Netz `FOF_RENAMEONCOLLISION`.
//!   Löschen, Umbenennen und Verschieben auf dem Gerät gibt es nicht.
//!
//! Windows-Teil in [`win`]; alles andere (Linux/macOS) hat keine Geräte (dort hängt der Dateimanager MTP über gvfs
//! ein, das kommt dann als Laufwerk).

use serde::Serialize;
use std::collections::HashSet;

/// Shell-Ordner „Dieser PC“ (CLSID_MyComputer)
pub const THIS_PC: &str = "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}";
/// Geräteschnittstellen-Klasse WPD (GUID_DEVINTERFACE_WPD)
pub const WPD_CLASS: &str = "{6ac27878-a6fa-4155-ba85-f98f491d4f33}";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// Shell-Pfad des Geräts; stabil, solange es am selben Anschluss steckt (Seriennummer im Schnittstellen-Namen)
    pub id: String,
    /// Name wie im Explorer („TSC5“)
    pub name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// relativer Name in seinem Ordner (`SIGDN_PARENTRELATIVEPARSING`): Schritt im Pfad
    pub key: String,
    pub name: String,
    pub folder: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// Geändert, ms seit 1970
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<i64>,
}

/// Schnittstelle eines tragbaren Geräts ohne Laufwerksbuchstaben? USB-Sticks/Speicherkarten meldet Windows als
/// `\\?\SWD#WPDBUSENUM#…` – die zeigt „Dieser PC“ schon als Laufwerk.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn is_portable(interface: &str) -> bool {
    let low = interface.to_ascii_lowercase();
    !low.is_empty() && low.contains(WPD_CLASS) && !low.contains("#wpdbusenum#")
}

/// Shell-Pfad des Geräts unter „Dieser PC“ (so steht es auch in der Adresszeile des Explorers, wenn man es öffnet)
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn shell_id(interface: &str) -> String {
    format!("{THIS_PC}\\{interface}")
}

/// Geräte-Element aus der aktuellen Liste (Groß-/Kleinschreibung egal); nur ab dort wird gegangen
pub fn find_device<'a>(devices: &'a [Device], id: &str) -> Option<&'a Device> {
    devices.iter().find(|d| d.id.eq_ignore_ascii_case(id))
}

/// Pfad auf dem Gerät: relative Namen je Ebene, keine leeren, keine „.“/„..“, nicht absurd tief
pub fn valid_path(path: &[String]) -> bool {
    path.len() <= 64 && path.iter().all(|s| !s.is_empty() && s != "." && s != ".." && !s.contains('\0'))
}

/// Gescheiterter Schritt mit HRESULT (für Seite und Protokoll; ohne Namen und Pfade)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fail {
    /// `gone` (Gerät nicht in der Liste), `path` (ungültiger Pfad), `device` (Geräte-Element), `parse` (Schritt im Pfad),
    /// `bind`/`next` (Aufzählen), `dest` (Ziel auf der Platte), `copy` (Kopieren), `aborted`
    pub step: &'static str,
    /// Ebene im Pfad (0 = Gerät)
    pub level: usize,
    pub hr: u32,
}

impl Fail {
    pub fn new(step: &'static str, level: usize, hr: i32) -> Self {
        Self { step, level, hr: u32::from_ne_bytes(hr.to_ne_bytes()) }
    }
    /// An die Seite: `device:<schritt>:<ebene>:0x<hresult>` (src/features/files/deviceError.ts liest es)
    pub fn wire(self) -> String {
        format!("device:{}:{}:0x{:08X}", self.step, self.level, self.hr)
    }
    /// Protokollzeile
    pub fn log(self, what: &str) -> String {
        format!("[geraete] {what}: Schritt {}, Ebene {}, HRESULT 0x{:08X}", self.step, self.level, self.hr)
    }
}

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
/// Freier Name unter den vorhandenen (Groß-/Kleinschreibung egal wie unter Windows): „Plan.pdf“, „Plan (2).pdf“ …
pub fn free_name(taken: &HashSet<String>, name: &str) -> String {
    if !taken.contains(&name.to_lowercase()) {
        return name.to_string();
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..10_000).map(|n| format!("{stem} ({n}){ext}")).find(|c| !taken.contains(&c.to_lowercase())).unwrap_or_else(|| name.to_string())
}

/// Kind von „Dieser PC“ als Gerät mit eigener Shell-Erweiterung (#263, „auf allen Eventualitäten“): ein Ordner ohne
/// Dateisystem-Pfad, der weder Laufwerk (`X:\`, src/drives.rs) noch WPD-Gerät (Schnittstelle `\\?\…`, oben) ist –
/// der Explorer zeigt ihn, also auch berg:work
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn is_shell_device(parsing: &str, folder: bool, filesystem: bool) -> bool {
    let drive = parsing.len() <= 3 && parsing.as_bytes().get(1) == Some(&b':');
    folder && !filesystem && !drive && !parsing.contains("\\\\?\\") && !parsing.is_empty()
}

/// FILETIME (100 ns seit 1601) → ms seit 1970
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn filetime_ms(ticks: u64) -> Option<i64> {
    const EPOCH: u64 = 116_444_736_000_000_000;
    (ticks > EPOCH).then(|| i64::try_from((ticks - EPOCH) / 10_000).ok()).flatten()
}

// ---------------------------------------------------------------- Windows

#[cfg(windows)]
pub mod win {
    use super::{filetime_ms, free_name, Entry, Fail};
    use std::collections::HashSet;
    use std::path::Path;
    use windows::core::{Interface, GUID, PCWSTR, PWSTR};
    use windows::Win32::Devices::DeviceAndDriverInstallation::{CM_Get_Device_Interface_ListW, CM_Get_Device_Interface_List_SizeW, CM_GET_DEVICE_INTERFACE_LIST_PRESENT, CR_SUCCESS};
    use windows::Win32::Storage::EnhancedStorage::{PKEY_DateModified, PKEY_FileName, PKEY_Size};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::System::SystemServices::{SFGAO_FILESYSTEM, SFGAO_FOLDER, SFGAO_STREAM};
    use windows::Win32::UI::Shell::{
        BHID_EnumItems, FileOperation, IEnumShellItems, IFileOperation, IFileOperationProgressSink, IShellItem, IShellItem2, SHCreateItemFromParsingName, SHCreateItemFromRelativeName, FOFX_EARLYFAILURE,
        FOF_NOCONFIRMMKDIR, FOF_NOERRORUI, FOF_RENAMEONCOLLISION, FOF_SILENT, SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
    };

    const WPD: GUID = GUID::from_u128(0x6ac27878_a6fa_4155_ba85_f98f491d4f33);
    /// E_FAIL, wenn die Shell keinen Code liefert
    const E_FAIL: i32 = 0x8000_4005_u32 as i32;
    /// HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)
    const NOT_FOUND: i32 = 0x8007_0002_u32 as i32;

    /// COM im eigenen Faden (Shell-Aufrufe wollen ein STA)
    struct Com(bool);
    impl Com {
        fn init() -> Self {
            // SAFETY: eigener Faden, Gegenstück in Drop
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
            Self(hr.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: nur nach erfolgreichem CoInitializeEx im selben Faden
                unsafe { CoUninitialize() };
            }
        }
    }

    /// In einem frischen Faden mit COM ausführen (die Tauri-Fäden haben ggf. schon ein MTA)
    pub fn sta<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
        std::thread::spawn(move || {
            let _com = Com::init();
            f()
        })
        .join()
        .expect("devices thread panicked")
    }

    fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
    }

    fn take(p: PWSTR) -> Option<String> {
        if p.is_null() {
            return None;
        }
        // SAFETY: nullterminiert, von der Shell mit CoTaskMemAlloc vergeben
        let s = unsafe { p.to_string() }.ok();
        // SAFETY: Gegenstück zu CoTaskMemAlloc der Shell
        unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
        s.filter(|s| !s.is_empty())
    }

    /// Schnittstellen der Klasse WPD (nur steckende Geräte), billig genug für den Zwei-Sekunden-Takt
    pub fn interfaces() -> Vec<String> {
        let mut len = 0u32;
        // SAFETY: Ausgabe in lokale Variable, GUID lebt
        if unsafe { CM_Get_Device_Interface_List_SizeW(&raw mut len, &WPD, PCWSTR::null(), CM_GET_DEVICE_INTERFACE_LIST_PRESENT) } != CR_SUCCESS || len <= 1 {
            return Vec::new();
        }
        let mut buf = vec![0u16; len as usize];
        // SAFETY: Puffer mit der gemeldeten Länge
        if unsafe { CM_Get_Device_Interface_ListW(&WPD, PCWSTR::null(), &mut buf, CM_GET_DEVICE_INTERFACE_LIST_PRESENT) } != CR_SUCCESS {
            return Vec::new();
        }
        buf.split(|&c| c == 0).filter(|s| !s.is_empty()).map(String::from_utf16_lossy).collect()
    }

    /// Absoluter Shell-Pfad → Element (nur für Geräte und Ordner auf der Platte, nie für Einträge auf einem Gerät)
    pub fn item(id: &str) -> Result<IShellItem, i32> {
        let w = wide(id);
        // SAFETY: nullterminiert; COM im Faden eingerichtet
        unsafe { SHCreateItemFromParsingName(PCWSTR(w.as_ptr()), None::<&IBindCtx>) }.map_err(|e| e.code().0)
    }

    pub fn display_name(item: &IShellItem) -> Option<String> {
        // SAFETY: gültiges Element
        take(unsafe { item.GetDisplayName(SIGDN_NORMALDISPLAY) }.ok()?)
    }

    fn rel_name(item: &IShellItem) -> Option<String> {
        // SAFETY: gültiges Element; Zeichenkette in `take` freigegeben
        take(unsafe { item.GetDisplayName(SIGDN_PARENTRELATIVEPARSING) }.ok()?)
    }

    fn entry(item: &IShellItem) -> Option<Entry> {
        let key = rel_name(item)?;
        // SAFETY: gültiges Element
        let attrs = unsafe { item.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM) }.unwrap_or_default();
        // ZIP-Archive sind für die Shell Ordner mit Inhalt (Stream): als Datei kopieren, nicht hineingehen
        let folder = attrs.0 & SFGAO_FOLDER.0 != 0 && attrs.0 & SFGAO_STREAM.0 == 0;
        let two = item.cast::<IShellItem2>().ok();
        // Dateiname mit Endung (Anzeigename blendet sie je nach Explorer-Einstellung aus)
        // SAFETY: gültiges Element, Schlüssel lebt
        let file_name = two.as_ref().and_then(|t| unsafe { t.GetString(&PKEY_FileName) }.ok()).and_then(take);
        let name = file_name.or_else(|| display_name(item)).unwrap_or_else(|| key.clone());
        // SAFETY: wie oben
        let size = if folder { None } else { two.as_ref().and_then(|t| unsafe { t.GetUInt64(&PKEY_Size) }.ok()) };
        // SAFETY: wie oben
        let modified = two.as_ref().and_then(|t| unsafe { t.GetFileTime(&PKEY_DateModified) }.ok()).and_then(|ft| filetime_ms((u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime)));
        Some(Entry { key, name, folder, size, modified })
    }

    /// Kinder eines Elements; Fehler mit Schritt `bind` bzw. `next` auf Ebene `level`
    fn kids(parent: &IShellItem, level: usize) -> Result<Vec<IShellItem>, Fail> {
        // SAFETY: gültiges Element; Aufzählung lebt in dieser Funktion
        let list: IEnumShellItems = unsafe { parent.BindToHandler(None::<&IBindCtx>, &BHID_EnumItems) }.map_err(|e| Fail::new("bind", level, e.code().0))?;
        let mut out = Vec::new();
        loop {
            let mut one = [None];
            let mut fetched = 0u32;
            // SAFETY: Platz für ein Element, Zähler lokal
            if let Err(e) = unsafe { list.Next(&mut one, Some(&raw mut fetched)) } {
                return Err(Fail::new("next", level, e.code().0));
            }
            if fetched == 0 {
                break;
            }
            if let Some(i) = one[0].take() {
                out.push(i);
            }
        }
        Ok(out)
    }

    /// Kinder von „Dieser PC“ als (Shell-Pfad, Name, Element)
    fn this_pc_items() -> Vec<(String, String, IShellItem)> {
        let Ok(pc) = item(super::THIS_PC) else { return Vec::new() };
        kids(&pc, 0)
            .unwrap_or_default()
            .into_iter()
            // SAFETY: gültiges Element; Zeichenkette in `take` freigegeben
            .filter_map(|c| unsafe { c.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING) }.ok().and_then(take).map(|id| (id, display_name(&c).unwrap_or_default(), c)))
            .collect()
    }

    /// Geräte mit eigener Shell-Erweiterung unter „Dieser PC“ (#263): (Shell-Pfad, Name); Aufrufer begrenzt die Zeit
    pub fn shell_devices() -> Vec<(String, String)> {
        this_pc_items()
            .into_iter()
            .filter(|(id, _, item)| {
                // SAFETY: gültiges Element
                let attrs = unsafe { item.GetAttributes(SFGAO_FOLDER | SFGAO_FILESYSTEM) }.unwrap_or_default();
                super::is_shell_device(id, attrs.0 & SFGAO_FOLDER.0 != 0, attrs.0 & SFGAO_FILESYSTEM.0 != 0)
            })
            .map(|(id, name, _)| (id, name))
            .collect()
    }

    /// Kinder von „Dieser PC“ als (Shell-Pfad, Name) – Rückweg der Geräteliste; Aufrufer begrenzt die Zeit
    pub fn this_pc() -> Vec<(String, String)> {
        this_pc_items().into_iter().map(|(id, name, _)| (id, name)).collect()
    }

    /// Geräte-Element: Shell-Pfad parsen, sonst das Kind von „Dieser PC“ mit genau diesem Pfad
    fn device_item(id: &str) -> Result<IShellItem, Fail> {
        match item(id) {
            Ok(i) => Ok(i),
            Err(hr) => this_pc_items().into_iter().find(|(pid, _, _)| pid.eq_ignore_ascii_case(id)).map(|(_, _, i)| i).ok_or_else(|| Fail::new("device", 0, hr)),
        }
    }

    /// Ab `root` Schritt für Schritt: relativer Name (`SHCreateItemFromRelativeName`), sonst das Kind mit gleichem
    /// relativen Namen aus der Aufzählung
    pub fn walk(root: IShellItem, path: &[String]) -> Result<IShellItem, Fail> {
        let mut cur = root;
        for (i, seg) in path.iter().enumerate() {
            let w = wide(seg);
            // SAFETY: gültiges Element, Name nullterminiert
            let direct: Result<IShellItem, i32> = unsafe { SHCreateItemFromRelativeName(&cur, PCWSTR(w.as_ptr()), None::<&IBindCtx>) }.map_err(|e| e.code().0);
            cur = match direct {
                Ok(next) => next,
                Err(hr) => {
                    let found = kids(&cur, i)?.into_iter().find(|k| rel_name(k).is_some_and(|n| n == *seg));
                    found.ok_or_else(|| Fail::new("parse", i + 1, if hr == 0 { NOT_FOUND } else { hr }))?
                }
            };
        }
        Ok(cur)
    }

    /// Eine Ebene unter Gerät + Pfad
    pub fn children_at(root: IShellItem, path: &[String]) -> Result<Vec<Entry>, Fail> {
        let folder = walk(root, path)?;
        Ok(kids(&folder, path.len())?.iter().filter_map(entry).collect())
    }

    pub fn children(device: &str, path: &[String]) -> Result<Vec<Entry>, Fail> {
        children_at(device_item(device)?, path)
    }

    fn operation() -> Result<IFileOperation, Fail> {
        // SAFETY: COM im Faden eingerichtet
        let op: IFileOperation = unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_ALL) }.map_err(|e| Fail::new("copy", 0, e.code().0))?;
        // keine Dialoge; nie überschreiben (Namen wählt die App vorher, Kollision trotzdem → umbenennen); beim ersten
        // Fehler aufhören statt nachzufragen
        // SAFETY: gültiges Objekt
        unsafe { op.SetOperationFlags(FOF_SILENT | FOF_NOERRORUI | FOF_NOCONFIRMMKDIR | FOF_RENAMEONCOLLISION | FOFX_EARLYFAILURE) }.map_err(|e| Fail::new("copy", 0, e.code().0))?;
        Ok(op)
    }

    fn run(op: &IFileOperation) -> Result<(), Fail> {
        // SAFETY: gültiges Objekt
        unsafe { op.PerformOperations() }.map_err(|e| Fail::new("copy", 0, e.code().0))?;
        // SAFETY: wie oben
        if unsafe { op.GetAnyOperationsAborted() }.map(|b| b.as_bool()).unwrap_or(false) {
            return Err(Fail::new("aborted", 0, E_FAIL));
        }
        Ok(())
    }

    /// Einträge (Pfade ab `root`) in einen Ordner auf der Platte kopieren; liefert die Namen dort
    pub fn copy_out_at(root: &IShellItem, items: &[Vec<String>], dest: &Path) -> Result<Vec<String>, Fail> {
        let folder = item(&dest.to_string_lossy()).map_err(|hr| Fail::new("dest", 0, hr))?;
        let mut taken: HashSet<String> = std::fs::read_dir(dest).map_err(|_| Fail::new("dest", 0, E_FAIL))?.flatten().map(|e| e.file_name().to_string_lossy().to_lowercase()).collect();
        let op = operation()?;
        let mut names = Vec::new();
        for path in items {
            let src = walk(root.clone(), path)?;
            let name = entry(&src).map_or_else(|| path.last().cloned().unwrap_or_default(), |e| e.name);
            let name = free_name(&taken, &crate::transfers::safe_name(&name));
            taken.insert(name.to_lowercase());
            let w = wide(&name);
            // SAFETY: Elemente gültig, Name nullterminiert und lebt bis PerformOperations
            unsafe { op.CopyItem(&src, &folder, PCWSTR(w.as_ptr()), None::<&IFileOperationProgressSink>) }.map_err(|e| Fail::new("copy", path.len(), e.code().0))?;
            names.push((name, w));
        }
        run(&op)?;
        Ok(names.into_iter().map(|(n, _)| n).collect())
    }

    pub fn copy_out(device: &str, items: &[Vec<String>], dest: &Path) -> Result<Vec<String>, Fail> {
        copy_out_at(&device_item(device)?, items, dest)
    }

    /// Dateien/Ordner von der Platte in Gerät + Pfad kopieren; liefert die Namen dort
    pub fn copy_in_at(root: IShellItem, paths: &[std::path::PathBuf], folder_path: &[String]) -> Result<Vec<String>, Fail> {
        let folder = walk(root, folder_path)?;
        let mut taken: HashSet<String> = kids(&folder, folder_path.len())?.iter().filter_map(entry).map(|e| e.name.to_lowercase()).collect();
        let op = operation()?;
        let mut names = Vec::new();
        for p in paths {
            let src = item(&p.to_string_lossy()).map_err(|hr| Fail::new("source", 0, hr))?;
            let base = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let name = free_name(&taken, &base);
            taken.insert(name.to_lowercase());
            let w = wide(&name);
            // SAFETY: wie in copy_out
            unsafe { op.CopyItem(&src, &folder, PCWSTR(w.as_ptr()), None::<&IFileOperationProgressSink>) }.map_err(|e| Fail::new("copy", folder_path.len(), e.code().0))?;
            names.push((name, w));
        }
        run(&op)?;
        Ok(names.into_iter().map(|(n, _)| n).collect())
    }

    pub fn copy_in(paths: &[std::path::PathBuf], device: &str, folder_path: &[String]) -> Result<Vec<String>, Fail> {
        copy_in_at(device_item(device)?, paths, folder_path)
    }

    /// Probe (Windows-Test ohne Gerät): beliebiger Shell-Pfad als „Gerät“
    #[allow(dead_code)]
    pub fn root(id: &str) -> Result<IShellItem, Fail> {
        device_item(id)
    }
}

// ---------------------------------------------------------------- Öffentlich

/// Billiger Fingerabdruck für den Laufwerks-Takt (src/drives.rs): ändert sich beim Ein- und Ausstecken eines Geräts
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn fingerprint() -> String {
    #[cfg(windows)]
    {
        win::interfaces().into_iter().filter(|i| is_portable(i)).collect::<Vec<_>>().join("|") + "#" + &shell_fingerprint()
    }
    #[cfg(not(windows))]
    {
        String::new()
    }
}

/// Steckende tragbare Geräte (ohne Laufwerksbuchstaben) wie unter „Dieser PC“ im Explorer
pub fn list() -> Vec<Device> {
    #[cfg(windows)]
    {
        let interfaces: Vec<String> = win::interfaces().into_iter().filter(|i| is_portable(i)).collect();
        let shell = shell_devices_bounded();
        if interfaces.is_empty() {
            return shell;
        }
        let (mut out, missing) = win::sta(move || {
            let mut out: Vec<Device> = Vec::new();
            let mut missing = Vec::new();
            for i in interfaces {
                let id = shell_id(&i);
                match win::item(&id) {
                    Ok(item) => out.push(Device { name: win::display_name(&item).unwrap_or_default(), id }),
                    Err(_) => missing.push(i),
                }
            }
            (out, missing)
        });
        if !missing.is_empty() {
            // Rückweg: „Dieser PC“ aufzählen und das Element mit der Schnittstelle im Pfad nehmen; höchstens 3 s, damit
            // ein hängendes Netzlaufwerk den Laufwerks-Takt nicht aufhält
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = tx.send(win::sta(win::this_pc));
            });
            let children = rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap_or_default();
            for i in missing {
                let key = i.to_lowercase();
                if let Some((id, name)) = children.iter().find(|(id, _)| id.to_lowercase().contains(&key)) {
                    out.push(Device { id: id.clone(), name: name.clone() });
                }
            }
            crate::applog::write("info", &format!("[geraete] über Dieser PC gefunden: {}", out.len()));
        }
        out.extend(shell);
        out.dedup_by(|a, b| a.id.eq_ignore_ascii_case(&b.id));
        out
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Shell-Geräte (#263), höchstens 3 s (die Aufzählung von „Dieser PC“ kann an getrennten Netzlaufwerken hängen)
#[cfg(windows)]
fn shell_devices_bounded() -> Vec<Device> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(win::sta(win::shell_devices));
    });
    let found: Vec<Device> = rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap_or_default().into_iter().map(|(id, name)| Device { id, name }).collect();
    if !found.is_empty() {
        crate::applog::write("info", &format!("[geraete] Geräte mit Shell-Erweiterung unter Dieser PC: {}", found.len()));
    }
    found
}

/// Teil des Fingerabdrucks für Shell-Geräte: „Dieser PC“ höchstens alle 6 s aufzählen, im eigenen Faden mit Frist;
/// hängt eine Aufzählung, startet keine zweite (der Laufwerks-Takt läuft alle 2 s)
#[cfg(windows)]
fn shell_fingerprint() -> String {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    static LAST: Mutex<Option<(Instant, String)>> = Mutex::new(None);
    static RUNNING: AtomicBool = AtomicBool::new(false);
    let mut last = LAST.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((at, fp)) = last.as_ref() {
        if at.elapsed() < Duration::from_secs(6) || RUNNING.load(Ordering::Relaxed) {
            return fp.clone();
        }
    }
    RUNNING.store(true, Ordering::Relaxed);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let ids = win::sta(win::shell_devices).into_iter().map(|(id, _)| id.to_lowercase()).collect::<Vec<_>>().join("|");
        RUNNING.store(false, Ordering::Relaxed);
        let _ = tx.send(ids);
    });
    let fp = rx.recv_timeout(Duration::from_secs(2)).unwrap_or_else(|_| last.as_ref().map(|l| l.1.clone()).unwrap_or_default());
    *last = Some((Instant::now(), fp.clone()));
    fp
}

/// Gerät steckt und Pfad ist gültig? Sonst der passende Fehler (`gone` bzw. `path`)
pub fn check(device: &str, path: &[String]) -> Result<(), Fail> {
    if !valid_path(path) {
        return Err(Fail::new("path", path.len(), E_INVALIDARG));
    }
    if find_device(&list(), device).is_none() {
        return Err(Fail::new("gone", 0, DEVICE_GONE));
    }
    Ok(())
}

/// E_INVALIDARG
const E_INVALIDARG: i32 = 0x8007_0057_u32 as i32;
/// HRESULT_FROM_WIN32(ERROR_DEVICE_NOT_CONNECTED)
const DEVICE_GONE: i32 = 0x8007_048F_u32 as i32;

#[cfg(not(windows))]
fn unsupported() -> Fail {
    Fail::new("unsupported", 0, 0x8000_4001_u32 as i32)
}

/// Eine Ebene unter Gerät + Pfad (Pfad leer = die Speicher des Geräts)
pub fn children(device: &str, path: &[String]) -> Result<Vec<Entry>, Fail> {
    check(device, path)?;
    #[cfg(windows)]
    {
        let (device, path) = (device.to_string(), path.to_vec());
        win::sta(move || win::children(&device, &path))
    }
    #[cfg(not(windows))]
    {
        Err(unsupported())
    }
}

/// Einträge (je ein Pfad) in einen Ordner auf der Platte kopieren; nie überschreiben
pub fn copy_out(device: String, items: Vec<Vec<String>>, dest: std::path::PathBuf) -> Result<Vec<String>, Fail> {
    for p in &items {
        if p.is_empty() {
            return Err(Fail::new("path", 0, E_INVALIDARG));
        }
        check(&device, p)?;
    }
    #[cfg(windows)]
    {
        win::sta(move || win::copy_out(&device, &items, &dest))
    }
    #[cfg(not(windows))]
    {
        let _ = dest;
        Err(unsupported())
    }
}

/// Dateien von der Platte in einen Ordner auf dem Gerät (nicht in die oberste Ebene); nie überschreiben
pub fn copy_in(paths: Vec<std::path::PathBuf>, device: String, folder: Vec<String>) -> Result<Vec<String>, Fail> {
    if folder.is_empty() {
        return Err(Fail::new("path", 0, E_INVALIDARG));
    }
    check(&device, &folder)?;
    #[cfg(windows)]
    {
        win::sta(move || win::copy_in(&paths, &device, &folder))
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err(unsupported())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_geraete_einordnen() {
        // Gerät mit eigener Shell-Erweiterung: Ordner ohne Dateisystem unter „Dieser PC“
        assert!(is_shell_device("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{F5FB2C77-0E2F-4A16-A381-3E560C68BC83}", true, false));
        // Laufwerk, WPD-Gerät, Ordner auf der Platte, Datei: nicht (stehen woanders bzw. sind keine Geräte)
        assert!(!is_shell_device("C:\\", true, true));
        assert!(!is_shell_device("D:\\", true, false));
        assert!(!is_shell_device("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\\\?\\usb#vid_1234&pid_5678#sn#{6ac27878-a6fa-4155-ba85-f98f491d4f33}", true, false));
        assert!(!is_shell_device("C:\\Users\\x\\Documents", true, true));
        assert!(!is_shell_device("::{x}", false, false));
    }

    const TSC5: &str = r"\\?\usb#vid_1e0e&pid_0101#1234567#{6ac27878-a6fa-4155-ba85-f98f491d4f33}";

    fn p(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn portable_devices_without_letters_only() {
        assert!(is_portable(TSC5));
        assert!(is_portable(&TSC5.to_uppercase()));
        // USB-Stick als WPD-Volume: steht schon als Laufwerk da
        assert!(!is_portable(r"\\?\SWD#WPDBUSENUM#_??_USBSTOR#DISK&VEN_SANDISK#4C53#{53F56307-B6BF-11D0-94F2-00A0C91EFB8B}#{6ac27878-a6fa-4155-ba85-f98f491d4f33}"));
        assert!(!is_portable(r"\\?\usb#vid_1234#{53f56307-b6bf-11d0-94f2-00a0c91efb8b}"));
        assert!(!is_portable(""));
    }

    #[test]
    fn shell_id_is_this_pc_backslash_interface() {
        assert_eq!(shell_id(TSC5), format!("::{{20D04FE0-3AEA-1069-A2D8-08002B30309D}}\\{TSC5}"));
    }

    /// #233: Einträge werden über Gerät + relativen Pfad angesprochen, nie über einen absoluten Shell-Pfad (der kam bei
    /// MTP-Speichern nicht zurück); das Gerät muss in der aktuellen Liste stehen, egal wie es geschrieben ist
    #[test]
    fn device_and_relative_path() {
        let devs = vec![Device { id: shell_id(TSC5), name: "TSC5".into() }];
        assert!(find_device(&devs, &shell_id(TSC5)).is_some());
        assert!(find_device(&devs, &shell_id(TSC5).to_uppercase()).is_some(), "Schreibweise egal");
        assert!(find_device(&devs, &format!("{}\\SID-{{10001,,63711051776}}", shell_id(TSC5))).is_none(), "nur das Gerät selbst, kein Pfad darin");
        assert!(find_device(&devs, r"C:\Windows").is_none());
        assert!(find_device(&[], &shell_id(TSC5)).is_none());
        // Speicher wie beim Handy (relativer Name der Shell), dann Ordner
        assert!(valid_path(&p(&["SID-{10001,,63711051776}", "DCIM", "Camera"])));
        assert!(valid_path(&[]), "oberste Ebene: die Speicher");
        assert!(!valid_path(&p(&["SID-{10001,,1}", ""])));
        assert!(!valid_path(&p(&[".."])));
        assert!(!valid_path(&p(&["a\0b"])));
        assert!(!valid_path(&vec!["x".to_string(); 65]));
    }

    #[test]
    fn failures_name_step_level_and_hresult_without_names() {
        let f = Fail::new("parse", 1, 0x8007_0057_u32 as i32);
        assert_eq!(f.wire(), "device:parse:1:0x80070057");
        assert_eq!(f.log("lesen"), "[geraete] lesen: Schritt parse, Ebene 1, HRESULT 0x80070057");
        assert_eq!(Fail::new("bind", 2, -2_147_024_891).wire(), "device:bind:2:0x80070005");
    }

    #[test]
    fn unplugged_device_and_bad_paths_fail_before_the_shell() {
        // kein Gerät steckt (Linux/CI immer): „gone“, nicht der allgemeine Fehler
        if list().is_empty() {
            assert_eq!(children(&shell_id(TSC5), &[]).unwrap_err().step, "gone");
        }
        assert_eq!(children(&shell_id(TSC5), &p(&["", "x"])).unwrap_err().step, "path");
        assert_eq!(copy_in(vec![], shell_id(TSC5), vec![]).unwrap_err().step, "path", "nicht in die oberste Ebene");
        assert_eq!(copy_out(shell_id(TSC5), vec![vec![]], std::env::temp_dir()).unwrap_err().step, "path");
    }

    #[test]
    fn free_names_like_explorer() {
        let taken: HashSet<String> = ["plan.pdf", "plan (2).pdf", "job"].into_iter().map(String::from).collect();
        assert_eq!(free_name(&taken, "Neu.txt"), "Neu.txt");
        assert_eq!(free_name(&taken, "Plan.pdf"), "Plan (3).pdf");
        assert_eq!(free_name(&taken, "PLAN.PDF"), "PLAN (3).PDF");
        assert_eq!(free_name(&taken, "Job"), "Job (2)");
        assert_eq!(free_name(&taken, ".job"), ".job");
    }

    #[test]
    fn filetime_to_ms() {
        // 2026-11-26T12:00:00Z
        assert_eq!(filetime_ms(134_401_680_000_000_000), Some(1_795_694_400_000));
        assert_eq!(filetime_ms(0), None);
    }

    /// Windows (`ssh win`, #233): ohne Gerät über ein ZIP (Namensraum ohne Dateipfade wie MTP) – jede Ebene nur über
    /// relative Schlüssel ab dem Wurzel-Element gegangen, Herauskopieren zweimal mit freien Namen
    #[cfg(windows)]
    #[test]
    fn walks_relative_keys_in_a_namespace_without_paths() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("bergwork-devices-walk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("out")).unwrap();
        let zip_path = dir.join("paket.zip");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
        let opt = zip::write::SimpleFileOptions::default();
        z.start_file("Wurzel.txt", opt).unwrap();
        z.write_all(b"wurzel-inhalt").unwrap();
        z.start_file("Ordner/Innen.txt", opt).unwrap();
        z.write_all(b"innen").unwrap();
        z.finish().unwrap();
        let (zp, out) = (zip_path.to_string_lossy().into_owned(), dir.join("out"));
        let result = win::sta(move || {
            let t = std::time::Instant::now();
            let top = win::children_at(win::root(&zp).map_err(|f| f.wire())?, &[]).map_err(|f| f.wire())?;
            let folder = top.iter().find(|e| e.folder).ok_or("kein Ordner")?.clone();
            let file = top.iter().find(|e| !e.folder).ok_or("keine Datei")?.clone();
            let inner = win::children_at(win::root(&zp).map_err(|f| f.wire())?, std::slice::from_ref(&folder.key)).map_err(|f| f.wire())?;
            let missing = win::children_at(win::root(&zp).map_err(|f| f.wire())?, &["gibtsnicht".to_string()]).unwrap_err();
            let root = win::root(&zp).map_err(|f| f.wire())?;
            let first = win::copy_out_at(&root, &[vec![file.key.clone()], vec![folder.key.clone()]], &out).map_err(|f| f.wire())?;
            let second = win::copy_out_at(&root, &[vec![file.key.clone()], vec![folder.key.clone(), inner[0].key.clone()]], &out).map_err(|f| f.wire())?;
            eprintln!("walk: top {top:?}, inner {inner:?}, missing {}, {} ms", missing.wire(), t.elapsed().as_millis());
            Ok::<_, String>((top.len(), inner.iter().map(|e| e.name.clone()).collect::<Vec<_>>(), missing, first, second))
        });
        let (n, inner, missing, first, second) = result.unwrap();
        assert_eq!(n, 2);
        assert_eq!(inner, vec!["Innen.txt".to_string()]);
        assert_eq!((missing.step, missing.level), ("parse", 1));
        assert_eq!(first, vec!["Wurzel.txt".to_string(), "Ordner".to_string()]);
        assert_eq!(second, vec!["Wurzel (2).txt".to_string(), "Innen.txt".to_string()]);
        assert_eq!(std::fs::read_to_string(dir.join("out/Wurzel (2).txt")).unwrap(), "wurzel-inhalt");
        assert_eq!(std::fs::read_to_string(dir.join("out/Ordner/Innen.txt")).unwrap(), "innen");
        assert_eq!(std::fs::read_to_string(dir.join("out/Innen.txt")).unwrap(), "innen");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Windows (`ssh win`): Liste ohne Absturz, Laufzeit im Protokoll; steckt ein Gerät, Speicher und eine Ebene darin
    #[test]
    fn lists_portable_devices_without_panicking() {
        let t = std::time::Instant::now();
        let all = list();
        eprintln!("devices: {} in {} ms, fingerprint {:?}", all.len(), t.elapsed().as_millis(), fingerprint());
        assert!(t.elapsed().as_secs() < 5);
        for d in &all {
            let t = std::time::Instant::now();
            let top = children(&d.id, &[]);
            eprintln!("device: {:?} entries in {} ms", top.as_ref().map(Vec::len).map_err(|f| f.wire()), t.elapsed().as_millis());
            if let Some(storage) = top.ok().and_then(|v| v.into_iter().find(|e| e.folder)) {
                let inner = children(&d.id, &[storage.key]);
                eprintln!("storage: {:?} entries", inner.as_ref().map(Vec::len).map_err(|f| f.wire()));
            }
        }
    }
}
