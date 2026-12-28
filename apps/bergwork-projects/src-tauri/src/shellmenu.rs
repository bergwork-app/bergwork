//! „Weitere Optionen“: das echte Windows-Kontextmenü der markierten Dateien/Ordner (#248, Rückmeldung 27.11.2026:
//! Einträge anderer Programme auch in unser Kontextmenü aufnehmen, z. B. ein „Öffnen mit wenn man mehrere
//! pdfs auswählt“). Wie Explorer-Ersatzprogramme (Directory Opus, Total Commander): `IShellFolder::GetUIObjectOf` mit
//! allen markierten Elementen → `IContextMenu` → `QueryContextMenu` → `TrackPopupMenuEx` am Mauszeiger →
//! `InvokeCommand`. Untermenüs wie „Senden an“ füllen sich über `IContextMenu3::HandleMenuMsg2`.
//!
//! Shell-Erweiterungen fremder Programme können abstürzen oder hängen: das Menü läuft in einem **Hilfsprozess** (dieselbe
//! Programmdatei mit [`ARG`], src/main.rs). Stürzt er ab, bleibt berg:work unberührt; die App schreibt nur ins
//! Protokoll, wie es ausging (ohne Pfade). Nach dem Ausführen bleibt der Hilfsprozess, solange er sichtbare Fenster hat
//! (z. B. „Eigenschaften“), höchstens eine Stunde. Nur lokale Pfade, Mehrfachauswahl aus demselben Ordner.
//!
//! [`LIST_ARG`] zählt die Einträge auf, ohne ein Menü zu zeigen (Prüfung auf `ssh win`).

pub const ARG: &str = "--bw-shell-menu";
pub const LIST_ARG: &str = "--bw-shell-menu-list";

/// Wie der Hilfsprozess ausging (erste Zeile auf stdout) → Protokolltext ohne Pfade
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn outcome(code: Option<i32>, stdout: &str) -> String {
    let first = stdout.lines().next().unwrap_or("").trim();
    match code {
        Some(0) if first.starts_with("invoked") => format!("ausgeführt ({})", first.trim_start_matches("invoked").trim().chars().take(40).collect::<String>()),
        Some(0) if first == "cancelled" => "abgebrochen".into(),
        Some(0) => "geschlossen".into(),
        Some(2) => "ungültige Auswahl".into(),
        Some(3) => "kein Menü (Elemente nicht gefunden)".into(),
        Some(c) => format!("abgestürzt bzw. Fehler (Code 0x{:08X})", u32::from_ne_bytes(c.to_ne_bytes())),
        None => "beendet ohne Code (Zeitgrenze)".into(),
    }
}

/// Nur Elemente aus dem Ordner des ersten (ein Kontextmenü gehört zu einem Ordner)
pub fn same_folder(paths: &[std::path::PathBuf]) -> Vec<std::path::PathBuf> {
    let Some(first) = paths.first() else { return Vec::new() };
    let parent = first.parent().map(|p| p.to_string_lossy().to_lowercase());
    paths.iter().filter(|p| p.parent().map(|x| x.to_string_lossy().to_lowercase()) == parent).cloned().collect()
}

/// In der App: Menü für diese Pfade im Hilfsprozess zeigen; kehrt sofort zurück, das Ergebnis geht ins Protokoll
#[cfg(windows)]
pub fn show(paths: Vec<std::path::PathBuf>) -> Result<(), String> {
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let paths = same_folder(&paths);
    if paths.is_empty() {
        return Err("no paths".into());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // der Hilfsprozess darf sein Menü nach vorn holen (die App ist gerade vorn, der Nutzer hat geklickt)
    // SAFETY: keine Zeiger
    let _ = unsafe { windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(u32::MAX) };
    let mut child = std::process::Command::new(exe)
        .arg(ARG)
        .args(&paths)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let n = paths.len();
    crate::applog::write("info", &format!("[shell] Windows-Menü geöffnet ({n} Elemente)"));
    std::thread::spawn(move || {
        let mut out = String::new();
        if let Some(mut so) = child.stdout.take() {
            let _ = so.read_to_string(&mut out);
        }
        let code = child.wait().ok().and_then(|s| s.code());
        crate::applog::write(if code == Some(0) { "info" } else { "warn" }, &format!("[shell] Windows-Menü: {}", outcome(code, &out)));
    });
    Ok(())
}

#[cfg(not(windows))]
pub fn show(_paths: Vec<std::path::PathBuf>) -> Result<(), String> {
    Err("unsupported".into())
}

/// Hilfsprozess: `--bw-shell-menu <pfad>…` (zeigen) bzw. `--bw-shell-menu-list <pfad>…` (Einträge auf stdout)
pub fn helper(args: &[String], list: bool) -> i32 {
    let paths: Vec<std::path::PathBuf> = args.iter().map(std::path::PathBuf::from).collect();
    let paths = same_folder(&paths);
    if paths.is_empty() || paths.iter().any(|p| !p.is_absolute()) {
        return 2;
    }
    #[cfg(windows)]
    {
        sys::run(&paths, list)
    }
    #[cfg(not(windows))]
    {
        let _ = list;
        2
    }
}

#[cfg(windows)]
mod sys {
    use std::cell::RefCell;
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use windows::core::{Interface, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::Com::IBindCtx;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, ILFindLastID, ILFree, SHBindToParent, SHParseDisplayName, CMF_NORMAL, CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow, DispatchMessageW, EnumWindows, GetCursorPos, GetMenuItemCount, GetMenuItemInfoW, GetWindowThreadProcessId,
        IsWindowVisible, PeekMessageW, PostMessageW, RegisterClassW, SetForegroundWindow, TrackPopupMenuEx, TranslateMessage, HMENU, MENUITEMINFOW, MFT_SEPARATOR, MIIM_FTYPE, MIIM_ID, MIIM_STRING,
        MIIM_SUBMENU, MSG, PM_REMOVE, SW_SHOWNORMAL, TPM_RETURNCMD, TPM_RIGHTBUTTON, WINDOW_EX_STYLE, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR, WM_NULL, WNDCLASSW, WS_EX_TOOLWINDOW,
        WS_POPUP,
    };

    const CMIC_MASK_UNICODE: u32 = 0x0000_4000;
    const FIRST: u32 = 1;
    const LAST: u32 = 0x7FFF;

    thread_local! {
        static MENU: RefCell<(Option<IContextMenu2>, Option<IContextMenu3>)> = const { RefCell::new((None, None)) };
    }

    fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
        s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
    }

    unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if matches!(msg, WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR) {
            let handled = MENU.with(|m| {
                let m = m.borrow();
                if let Some(c3) = &m.1 {
                    let mut result = LRESULT(0);
                    // SAFETY: Nachricht unverändert an die Erweiterung, Ergebnis in eine lokale Variable
                    if unsafe { c3.HandleMenuMsg2(msg, wparam, lparam, Some(&raw mut result)) }.is_ok() {
                        return Some(result);
                    }
                } else if let Some(c2) = &m.0 {
                    // SAFETY: wie oben
                    if unsafe { c2.HandleMenuMsg(msg, wparam, lparam) }.is_ok() {
                        return Some(LRESULT(0));
                    }
                }
                None
            });
            if let Some(r) = handled {
                return r;
            }
        }
        // SAFETY: Standardbehandlung
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn window() -> Option<HWND> {
        let class = wide("BergworkShellMenu");
        // SAFETY: Klasse mit eigener Fensterprozedur; Name lebt
        unsafe {
            let hinstance = GetModuleHandleW(None).ok()?;
            let wc = WNDCLASSW { lpfnWndProc: Some(wndproc), hInstance: hinstance.into(), lpszClassName: PCWSTR(class.as_ptr()), ..Default::default() };
            RegisterClassW(&raw const wc);
            CreateWindowExW(WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0), PCWSTR(class.as_ptr()), PCWSTR::null(), WS_POPUP, 0, 0, 0, 0, None, None, Some(hinstance.into()), None).ok()
        }
    }

    fn dump(menu: HMENU, depth: usize) {
        // SAFETY: gültiges Menü
        let n = unsafe { GetMenuItemCount(Some(menu)) };
        for i in 0..u32::try_from(n.max(0)).unwrap_or(0) {
            let mut buf = [0u16; 260];
            let mut mii = MENUITEMINFOW {
                cbSize: u32::try_from(std::mem::size_of::<MENUITEMINFOW>()).unwrap_or(0),
                fMask: MIIM_STRING | MIIM_SUBMENU | MIIM_FTYPE | MIIM_ID,
                dwTypeData: windows::core::PWSTR(buf.as_mut_ptr()),
                cch: 259,
                ..Default::default()
            };
            // SAFETY: Puffer mit Länge
            if unsafe { GetMenuItemInfoW(menu, i, true, &raw mut mii) }.is_err() {
                continue;
            }
            if mii.fType.0 & MFT_SEPARATOR.0 != 0 {
                println!("{}----", "  ".repeat(depth));
                continue;
            }
            let text = String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(0)]).replace('&', "");
            println!("{}{}{}", "  ".repeat(depth), text, if mii.hSubMenu.is_invalid() { "" } else { " ›" });
            if !mii.hSubMenu.is_invalid() {
                dump(mii.hSubMenu, depth + 1);
            }
        }
    }

    /// Fenster dieses Prozesses noch sichtbar (Dialoge einer ausgeführten Erweiterung)?
    fn own_windows_visible(except: HWND) -> bool {
        struct Ctx {
            pid: u32,
            except: HWND,
            any: bool,
        }
        unsafe extern "system" fn each(hwnd: HWND, l: LPARAM) -> windows::core::BOOL {
            // SAFETY: l zeigt auf Ctx in diesem Aufruf
            let ctx = unsafe { &mut *(l.0 as *mut Ctx) };
            let mut pid = 0u32;
            // SAFETY: Ausgabe lokal
            unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
            // SAFETY: gültiger Griff
            if pid == ctx.pid && hwnd != ctx.except && unsafe { IsWindowVisible(hwnd) }.as_bool() {
                ctx.any = true;
                return false.into();
            }
            true.into()
        }
        let mut ctx = Ctx { pid: std::process::id(), except, any: false };
        // SAFETY: Ctx lebt bis zum Ende von EnumWindows
        let _ = unsafe { EnumWindows(Some(each), LPARAM(std::ptr::from_mut(&mut ctx) as isize)) };
        ctx.any
    }

    fn pump_until_quiet(hwnd: HWND) {
        let start = std::time::Instant::now();
        let mut quiet_since: Option<std::time::Instant> = None;
        while start.elapsed() < std::time::Duration::from_secs(3600) {
            let mut msg = MSG::default();
            // SAFETY: Nachrichtenschleife dieses Fadens
            while unsafe { PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
                // SAFETY: wie oben
                unsafe {
                    let _ = TranslateMessage(&raw const msg);
                    DispatchMessageW(&raw const msg);
                }
            }
            if own_windows_visible(hwnd) {
                quiet_since = None;
            } else if quiet_since.get_or_insert_with(std::time::Instant::now).elapsed() > std::time::Duration::from_secs(3) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
    }

    pub fn run(paths: &[PathBuf], list: bool) -> i32 {
        // SAFETY: eigener Prozess, Gegenstück unten
        if unsafe { OleInitialize(None) }.is_err() {
            return 4;
        }
        let code = run_inner(paths, list);
        // SAFETY: nach OleInitialize
        unsafe { OleUninitialize() };
        code
    }

    fn run_inner(paths: &[PathBuf], list: bool) -> i32 {
        let mut pidls: Vec<*mut ITEMIDLIST> = Vec::new();
        for p in paths {
            let w = wide(p);
            let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            // SAFETY: Pfad nullterminiert, Ausgabe lokal
            if unsafe { SHParseDisplayName(PCWSTR(w.as_ptr()), None::<&IBindCtx>, &raw mut pidl, 0, None) }.is_ok() && !pidl.is_null() {
                pidls.push(pidl);
            }
        }
        let free = |v: &[*mut ITEMIDLIST]| {
            for &p in v {
                // SAFETY: von SHParseDisplayName
                unsafe { ILFree(Some(p)) };
            }
        };
        if pidls.is_empty() {
            return 3;
        }
        // SAFETY: gültige absolute ID-Liste
        let Ok(folder) = (unsafe { SHBindToParent::<IShellFolder>(pidls[0], None) }) else {
            free(&pidls);
            return 3;
        };
        // SAFETY: letzte ID je Element (zeigt in die eigene Liste)
        let children: Vec<*const ITEMIDLIST> = pidls.iter().map(|&p| unsafe { ILFindLastID(p) }.cast_const()).collect();
        let Some(hwnd) = window() else {
            free(&pidls);
            return 4;
        };
        // SAFETY: Ordner gültig, Kinder aus diesem Ordner
        let cm: Result<IContextMenu, _> = unsafe { folder.GetUIObjectOf(hwnd, &children, None) };
        let code = match cm {
            Err(_) => 3,
            Ok(cm) => menu(&cm, hwnd, list),
        };
        // SAFETY: eigenes Fenster
        let _ = unsafe { DestroyWindow(hwnd) };
        free(&pidls);
        code
    }

    fn menu(cm: &IContextMenu, hwnd: HWND, list: bool) -> i32 {
        // SAFETY: neues Menü, unten zerstört
        let Ok(hmenu) = (unsafe { CreatePopupMenu() }) else { return 4 };
        // SAFETY: gültiges Menü
        let hr = unsafe { cm.QueryContextMenu(hmenu, 0, FIRST, LAST, CMF_NORMAL) };
        if hr.is_err() {
            // SAFETY: eigenes Menü
            let _ = unsafe { DestroyMenu(hmenu) };
            return 3;
        }
        if list {
            dump(hmenu, 0);
            // SAFETY: eigenes Menü
            let _ = unsafe { DestroyMenu(hmenu) };
            return 0;
        }
        MENU.with(|m| *m.borrow_mut() = (cm.cast::<IContextMenu2>().ok(), cm.cast::<IContextMenu3>().ok()));
        let mut pt = POINT::default();
        // SAFETY: Ausgaben lokal; eigenes Fenster nach vorn (sonst schließt das Menü nicht beim Klick daneben)
        let cmd = unsafe {
            let _ = GetCursorPos(&raw mut pt);
            let _ = SetForegroundWindow(hwnd);
            let c = TrackPopupMenuEx(hmenu, (TPM_RETURNCMD | TPM_RIGHTBUTTON).0, pt.x, pt.y, hwnd, None).0;
            let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
            c
        };
        let code = if cmd <= 0 {
            println!("cancelled");
            0
        } else {
            let id = u32::try_from(cmd).unwrap_or(FIRST) - FIRST;
            let verb = verb_name(cm, id);
            let info = CMINVOKECOMMANDINFOEX {
                cbSize: u32::try_from(std::mem::size_of::<CMINVOKECOMMANDINFOEX>()).unwrap_or(0),
                fMask: CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE,
                hwnd,
                lpVerb: PCSTR(id as usize as *const u8),
                lpVerbW: PCWSTR(id as usize as *const u16),
                nShow: SW_SHOWNORMAL.0,
                ptInvoke: pt,
                ..Default::default()
            };
            // SAFETY: Struktur lebt bis zum Ende des Aufrufs; Verb als Index (MAKEINTRESOURCE)
            let r = unsafe { cm.InvokeCommand(std::ptr::from_ref(&info).cast::<CMINVOKECOMMANDINFO>()) };
            println!("invoked {verb}");
            if r.is_ok() {
                pump_until_quiet(hwnd);
                0
            } else {
                r.err().map_or(5, |e| e.code().0)
            }
        };
        MENU.with(|m| *m.borrow_mut() = (None, None));
        // SAFETY: eigenes Menü
        let _ = unsafe { DestroyMenu(hmenu) };
        code
    }

    /// Kanonischer Name des Befehls („open“, „properties“ …) fürs Protokoll; fremde Einträge oft ohne
    fn verb_name(cm: &IContextMenu, id: u32) -> String {
        const GCS_VERBW: u32 = 4;
        let mut buf = [0u16; 64];
        // SAFETY: Puffer mit Länge (Zeichen), als PSTR übergeben wie vorgesehen
        let ok = unsafe { cm.GetCommandString(id as usize, GCS_VERBW, None, windows::core::PSTR(buf.as_mut_ptr().cast()), 63) }.is_ok();
        let name = if ok { String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(0)]) } else { String::new() };
        if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-') && !name.is_empty() { name } else { "-".into() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn one_folder_per_menu() {
        let v = vec![PathBuf::from(r"C:\A\x.pdf"), PathBuf::from(r"C:\a\y.pdf"), PathBuf::from(r"C:\B\z.pdf")];
        let same = same_folder(&v);
        if cfg!(windows) {
            assert_eq!(same.len(), 2, "Groß-/Kleinschreibung egal");
        } else {
            assert!(!same.is_empty());
        }
        assert!(same_folder(&[]).is_empty());
    }

    #[test]
    fn outcome_without_paths() {
        assert_eq!(outcome(Some(0), "cancelled\n"), "abgebrochen");
        assert_eq!(outcome(Some(0), "invoked open\n"), "ausgeführt (open)");
        assert_eq!(outcome(Some(3), ""), "kein Menü (Elemente nicht gefunden)");
        assert_eq!(outcome(Some(-1_073_741_819), ""), "abgestürzt bzw. Fehler (Code 0xC0000005)");
        assert_eq!(outcome(None, ""), "beendet ohne Code (Zeitgrenze)");
    }

    #[test]
    fn helper_rejects_relative_or_empty() {
        assert_eq!(helper(&[], true), 2);
        assert_eq!(helper(&["relativ.txt".into()], true), 2);
    }
}
