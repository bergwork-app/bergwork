//! `IExplorerCommand` für das neue Windows-11-Kontextmenü (#248, vorbereitet, nicht aktiviert): „In berg:work öffnen“
//! und „Im Projekt öffnen“. Dieselben Befehlszeilen wie das klassische Menü (`--bw-open`, `--bw-project`,
//! src-tauri/src/shellopen.rs). „Im Projekt öffnen“ steht nur an Ordnern/Dateien unter den Projektordnern, die die App
//! auf Klick unter `HKCU\Software\bergwork\Projects\ProjectRoots` ablegt (src-tauri/src/explorer.rs) – nichts geraten.
//! Programmpfad: `HKCU\Software\bergwork\Projects\Exe` (schreibt der Installer). Ohne Paket-Identität lädt Windows
//! diese DLL für das neue Menü nicht (installer/sparse/README.md).

/// Klassen-IDs (auch im Paket-Manifest installer/sparse/AppxManifest.xml)
pub const CLSID_OPEN: u128 = 0x6f1c_2b1e_8a4d_4c55_9d0e_2f3b_4a5c_6d01;
pub const CLSID_PROJECT: u128 = 0x6f1c_2b1e_8a4d_4c55_9d0e_2f3b_4a5c_6d02;

/// Liegt der Pfad unter einem der Projektordner (Groß-/Kleinschreibung egal, ganze Ordnernamen)?
pub fn under_any(path: &str, roots: &[String]) -> bool {
    let p = path.trim_end_matches('\\').to_lowercase();
    roots.iter().any(|r| {
        let r = r.trim_end_matches('\\').to_lowercase();
        !r.is_empty() && (p == r || p.starts_with(&format!("{r}\\")))
    })
}

#[cfg(windows)]
mod com {
    use super::{under_any, CLSID_OPEN, CLSID_PROJECT};
    use std::sync::atomic::{AtomicU32, Ordering};
    use windows::core::{Interface, GUID, HRESULT, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CLASS_E_CLASSNOTAVAILABLE, E_NOTIMPL, E_POINTER, S_FALSE, S_OK};
    use windows::Win32::System::Com::{IBindCtx, IClassFactory, IClassFactory_Impl};
    use windows::Win32::UI::Shell::{IEnumExplorerCommand, IExplorerCommand, IExplorerCommand_Impl, IShellItemArray, SHStrDupW, ECF_DEFAULT, ECS_ENABLED, ECS_HIDDEN, SIGDN_FILESYSPATH};
    use windows_core::{implement, Ref, BOOL};

    static LOCKS: AtomicU32 = AtomicU32::new(0);

    fn reg(name: &str) -> Option<winreg::RegKey> {
        let _ = name;
        winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(r"Software\bergwork\Projects").ok()
    }

    fn exe() -> Option<String> {
        reg("Exe")?.get_value::<String, _>("Exe").ok()
    }

    fn project_roots() -> Vec<String> {
        reg("ProjectRoots").and_then(|k| k.get_value::<Vec<String>, _>("ProjectRoots").ok()).unwrap_or_default()
    }

    fn first_path(items: Ref<'_, IShellItemArray>) -> Option<String> {
        let items = items.ok().ok()?;
        // SAFETY: gültige Liste vom Explorer
        let item = unsafe { items.GetItemAt(0) }.ok()?;
        // SAFETY: gültiges Element; Zeichenkette danach freigegeben
        let p = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }.ok()?;
        // SAFETY: von der Shell vergeben
        let s = unsafe { p.to_string() }.ok();
        // SAFETY: Gegenstück zu CoTaskMemAlloc
        unsafe { windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _)) };
        s
    }

    fn dup(s: &str) -> windows::core::Result<PWSTR> {
        let w: Vec<u16> = s.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: nullterminiert; Explorer gibt frei
        unsafe { SHStrDupW(PCWSTR(w.as_ptr())) }
    }

    #[implement(IExplorerCommand)]
    pub struct Command {
        project: bool,
    }

    impl IExplorerCommand_Impl for Command_Impl {
        fn GetTitle(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
            dup(if self.project { "Im Projekt öffnen" } else { "In berg:work öffnen" })
        }
        fn GetIcon(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
            dup(&format!("\"{}\",0", exe().unwrap_or_default()))
        }
        fn GetToolTip(&self, _items: Ref<'_, IShellItemArray>) -> windows::core::Result<PWSTR> {
            Err(E_NOTIMPL.into())
        }
        fn GetCanonicalName(&self) -> windows::core::Result<GUID> {
            Ok(GUID::from_u128(if self.project { CLSID_PROJECT } else { CLSID_OPEN }))
        }
        fn GetState(&self, items: Ref<'_, IShellItemArray>, _slow: BOOL) -> windows::core::Result<u32> {
            if !self.project {
                return Ok(ECS_ENABLED.0 as u32);
            }
            let on = first_path(items).is_some_and(|p| under_any(&p, &project_roots()));
            Ok(if on { ECS_ENABLED.0 } else { ECS_HIDDEN.0 } as u32)
        }
        fn Invoke(&self, items: Ref<'_, IShellItemArray>, _bc: Ref<'_, IBindCtx>) -> windows::core::Result<()> {
            let (Some(exe), Some(path)) = (exe(), first_path(items)) else { return Err(E_POINTER.into()) };
            std::process::Command::new(exe).arg(if self.project { "--bw-project" } else { "--bw-open" }).arg(path).spawn().map(|_| ()).map_err(|_| windows::core::Error::from(HRESULT(0x8000_4005_u32 as i32)))
        }
        fn GetFlags(&self) -> windows::core::Result<u32> {
            Ok(ECF_DEFAULT.0 as u32)
        }
        fn EnumSubCommands(&self) -> windows::core::Result<IEnumExplorerCommand> {
            Err(E_NOTIMPL.into())
        }
    }

    #[implement(IClassFactory)]
    struct Factory {
        project: bool,
    }

    impl IClassFactory_Impl for Factory_Impl {
        fn CreateInstance(&self, outer: Ref<'_, windows::core::IUnknown>, riid: *const GUID, out: *mut *mut core::ffi::c_void) -> windows::core::Result<()> {
            if outer.is_some() {
                return Err(windows::Win32::Foundation::CLASS_E_NOAGGREGATION.into());
            }
            let cmd: IExplorerCommand = Command { project: self.project }.into();
            // SAFETY: riid/out vom Aufrufer (COM-Vertrag)
            unsafe { cmd.query(riid, out) }.ok()
        }
        fn LockServer(&self, lock: BOOL) -> windows::core::Result<()> {
            if lock.as_bool() {
                LOCKS.fetch_add(1, Ordering::SeqCst);
            } else {
                LOCKS.fetch_sub(1, Ordering::SeqCst);
            }
            Ok(())
        }
    }

    /// COM: Fabrik zur Klassen-ID
    ///
    /// # Safety
    /// COM-Vertrag: gültige Zeiger vom Aufrufer
    #[no_mangle]
    pub unsafe extern "system" fn DllGetClassObject(clsid: *const GUID, riid: *const GUID, out: *mut *mut core::ffi::c_void) -> HRESULT {
        // SAFETY: COM-Vertrag
        let id = unsafe { *clsid };
        let project = if id == GUID::from_u128(CLSID_OPEN) {
            false
        } else if id == GUID::from_u128(CLSID_PROJECT) {
            true
        } else {
            return CLASS_E_CLASSNOTAVAILABLE;
        };
        let f: IClassFactory = Factory { project }.into();
        // SAFETY: COM-Vertrag
        unsafe { f.query(riid, out) }
    }

    #[no_mangle]
    pub extern "system" fn DllCanUnloadNow() -> HRESULT {
        if LOCKS.load(Ordering::SeqCst) == 0 { S_OK } else { S_FALSE }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_only_under_project_folders() {
        let roots = vec![r"D:\Projekte\26-014".to_string(), r"E:\Ablage\".to_string()];
        assert!(under_any(r"D:\Projekte\26-014", &roots));
        assert!(under_any(r"d:\projekte\26-014\Pläne\a.pdf", &roots));
        assert!(!under_any(r"D:\Projekte\26-0145", &roots), "ganzer Ordnername");
        assert!(under_any(r"E:\Ablage", &roots));
        assert!(!under_any(r"C:\Users", &roots));
        assert!(!under_any(r"C:\x", &[String::new()]));
    }
}
