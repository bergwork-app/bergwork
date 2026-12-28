// Gesperrte Dateien beim Umbenennen, Verschieben und Löschen (#173, Rückmeldung 25.11.2026: die Datei war in einem
// anderen Programm offen, die Meldung sagte das aber nicht). Windows verweigert das Umbenennen eines Ordners, solange eine Datei darin
// offen ist (os error 5 bzw. 32). OneDrive und Virenscanner halten Dateien oft nur kurz: erst einige Sekunden selbst
// wiederholen (`Patience`), wie der Explorer, der beim Umbenennen nachfragt statt sofort aufzugeben. Bleibt es
// gesperrt, nennt der Windows Restart Manager (RmGetList, dasselbe wie „Datei wird verwendet von …“ im Explorer) das
// Programm, das die Datei offen hält. Bei Ordnern werden die Dateien darin begrenzt durchsucht (Anzahl und Zeit).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Gesamte Wartezeit eines Aufrufs (`files_apply`) über alle gesperrten Vorgänge zusammen
pub const PATIENCE: Duration = Duration::from_secs(4);
const FIRST_WAIT: Duration = Duration::from_millis(100);
const MAX_WAIT: Duration = Duration::from_millis(800);

/// Höchstens so viele Dateien eines Ordners beim Restart Manager anmelden und so lange danach suchen
#[cfg_attr(not(windows), allow(dead_code))]
const MAX_FILES: usize = 2000;
#[cfg_attr(not(windows), allow(dead_code))]
const SEARCH_TIME: Duration = Duration::from_millis(1500);
/// Höchstens so viele Programme nennen
#[cfg_attr(not(windows), allow(dead_code))]
const MAX_NAMES: usize = 3;

/// Windows: Zugriff verweigert (5; auch, wenn nur eine Datei im Ordner offen ist), Freigabe- bzw. Sperrverletzung (32, 33)
pub fn is_locked(error: &std::io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// Dasselbe als HRESULT (Papierkorb über IFileOperation, `trash`-Crate): HRESULT_FROM_WIN32(5/32/33) und die
/// Fehler der Kopier-Engine für „kein Zugriff“ bzw. „wird von einem anderen Prozess verwendet“ (Quelle/Ziel); unter
/// Windows 11 meldet der Papierkorb einen Ordner mit offener Datei als 0x80270028 (Prüfung 26.11.2026)
#[cfg_attr(not(windows), allow(dead_code))]
pub fn hresult_locked(code: i32) -> bool {
    cfg!(windows) && matches!(code as u32, 0x8007_0005 | 0x8007_0020 | 0x8007_0021 | 0x8027_0021 | 0x8027_0022 | 0x8027_0028 | 0x8027_0029)
}

/// Geduld eines Aufrufs: alle gesperrten Vorgänge zusammen warten höchstens bis `until`, danach je nur ein Versuch
pub struct Patience {
    until: Instant,
    /// Wiederholungen wegen Sperre bisher (fürs Protokoll, #383)
    retried: std::sync::atomic::AtomicU32,
}

impl Patience {
    pub fn new(total: Duration) -> Self {
        Self { until: Instant::now() + total, retried: std::sync::atomic::AtomicU32::new(0) }
    }

    /// Ohne Wiederholen (Wiederherstellen, Tests)
    pub fn none() -> Self {
        Self::new(Duration::ZERO)
    }

    /// So oft wurde bisher wegen einer Sperre wiederholt
    pub fn retried(&self) -> u32 {
        self.retried.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// `run` wiederholen, solange es an einer Sperre scheitert (`locked`) und die Zeit reicht
    pub fn retry<T, E>(&self, locked: impl Fn(&E) -> bool, mut run: impl FnMut() -> Result<T, E>) -> Result<T, E> {
        let mut wait = FIRST_WAIT;
        loop {
            let result = run();
            match &result {
                Err(error) if locked(error) && Instant::now() + wait <= self.until => {
                    self.retried.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    std::thread::sleep(wait);
                    wait = (wait * 2).min(MAX_WAIT);
                }
                _ => return result,
            }
        }
    }
}

/// Programme, die `path` bzw. eine Datei darin offen halten (Anzeigenamen, ohne Doppelte; leer = unbekannt)
pub fn holders(path: &Path) -> Vec<String> {
    #[cfg(windows)]
    {
        let started = Instant::now();
        let (files, dirs) = candidates(path, MAX_FILES, started + SEARCH_TIME);
        // erst die Dateien; nichts gefunden: die Ordner selbst (z. B. Eingabeaufforderung, die darin steht)
        let mut names = if files.is_empty() { Vec::new() } else { rm::holders(&files).unwrap_or_default() };
        if names.is_empty() && !dirs.is_empty() {
            names = rm::holders(&dirs).unwrap_or_default();
        }
        crate::applog::write("info", &format!("[ablage] gesperrt: {} Datei(en) geprüft in {} ms, {} Programm(e)", files.len() + dirs.len(), started.elapsed().as_millis(), names.len()));
        names
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Vec::new()
    }
}

/// Dateien und Ordner unter `path` (`path` selbst eingeschlossen), begrenzt nach Anzahl und Zeit; Verknüpfungen bleiben zu
#[cfg_attr(not(windows), allow(dead_code))]
fn candidates(path: &Path, max: usize, until: Instant) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let (mut files, mut dirs) = (Vec::new(), Vec::new());
    let Ok(meta) = std::fs::symlink_metadata(path) else { return (files, dirs) };
    if !meta.is_dir() {
        files.push(path.to_path_buf());
        return (files, dirs);
    }
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if files.len() + dirs.len() >= max || Instant::now() > until {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        dirs.push(dir);
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                stack.push(entry.path());
            } else if kind.is_file() {
                files.push(entry.path());
            }
            if files.len() + dirs.len() >= max {
                break;
            }
        }
    }
    (files, dirs)
}

#[cfg(windows)]
mod rm {
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows::Win32::System::RestartManager::{RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY, RM_PROCESS_INFO};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};

    struct Session(u32);
    impl Drop for Session {
        fn drop(&mut self) {
            // SAFETY: Sitzung aus RmStartSession, einmal beendet
            let _ = unsafe { RmEndSession(self.0) };
        }
    }

    fn text(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end]).trim().to_string()
    }

    /// Programmname aus der Programmdatei, wenn der Restart Manager keinen Anzeigenamen kennt
    fn exe_name(pid: u32) -> Option<String> {
        // SAFETY: nur Abfrage-Recht; Handle wird unten geschlossen
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        // SAFETY: Puffer mit Länge; Handle gültig bis CloseHandle
        let ok = unsafe { QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len) }.is_ok();
        // SAFETY: eigenes Handle aus OpenProcess
        let _ = unsafe { CloseHandle(handle) };
        let path = ok.then(|| PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])))?;
        path.file_stem().map(|s| s.to_string_lossy().into_owned())
    }

    pub fn holders(paths: &[PathBuf]) -> Option<Vec<String>> {
        let mut session = 0u32;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        // SAFETY: Ausgabe-Zeiger und Schlüsselpuffer (CCH_RM_SESSION_KEY + 1) leben bis nach dem Aufruf
        if unsafe { RmStartSession(&mut session, None, PWSTR(key.as_mut_ptr())) } != ERROR_SUCCESS {
            return None;
        }
        let _end = Session(session);
        let wide: Vec<Vec<u16>> = paths.iter().map(|p| p.as_os_str().encode_wide().chain(Some(0)).collect()).collect();
        let ptrs: Vec<PCWSTR> = wide.iter().map(|w| PCWSTR(w.as_ptr())).collect();
        for chunk in ptrs.chunks(500) {
            // SAFETY: nullterminierte Pfade in `wide`, leben bis nach dem Aufruf
            if unsafe { RmRegisterResources(session, Some(chunk), None, None) } != ERROR_SUCCESS {
                return None;
            }
        }
        let mut list: Vec<RM_PROCESS_INFO> = Vec::new();
        let mut reasons = 0u32;
        for _ in 0..4 {
            let mut needed = 0u32;
            let mut count = list.len() as u32;
            let out = if list.is_empty() { None } else { Some(list.as_mut_ptr()) };
            // SAFETY: `count` = Länge von `list`, RmGetList schreibt höchstens so viele Einträge
            let result = unsafe { RmGetList(session, &mut needed, &mut count, out, &mut reasons) };
            if result == ERROR_SUCCESS {
                list.truncate(count as usize);
                let mut names: Vec<String> = Vec::new();
                for info in &list {
                    let name = Some(text(&info.strAppName)).filter(|n| !n.is_empty()).or_else(|| exe_name(info.Process.dwProcessId));
                    if let Some(name) = name {
                        if !names.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
                            names.push(name);
                        }
                    }
                }
                names.truncate(super::MAX_NAMES);
                return Some(names);
            }
            if result != ERROR_MORE_DATA || needed > 256 {
                return None;
            }
            list = std::iter::repeat_with(RM_PROCESS_INFO::default).take(needed as usize + 2).collect();
        }
        None
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::Cell;

    fn locked_error() -> std::io::Error {
        std::io::Error::from_raw_os_error(32)
    }

    #[test]
    fn retries_while_locked_and_time_left() {
        let tries = Cell::new(0);
        let patience = Patience::new(Duration::from_secs(2));
        let result: Result<u32, std::io::Error> = patience.retry(
            |e: &std::io::Error| e.raw_os_error() == Some(32),
            || {
                tries.set(tries.get() + 1);
                if tries.get() < 3 { Err(locked_error()) } else { Ok(7) }
            },
        );
        assert_eq!(result.unwrap(), 7);
        assert_eq!(tries.get(), 3);
        assert_eq!(patience.retried(), 2, "zwei Wiederholungen gezählt");
    }

    #[test]
    fn gives_up_when_patience_is_used_up_or_error_is_other() {
        let tries = Cell::new(0);
        let started = Instant::now();
        let result: Result<(), std::io::Error> = Patience::new(Duration::from_millis(1000)).retry(|e: &std::io::Error| e.raw_os_error() == Some(32), || {
            tries.set(tries.get() + 1);
            Err(locked_error())
        });
        assert!(result.is_err());
        // 100 + 200 + 400 ms gewartet, dann reicht die Zeit nicht mehr für 800 ms
        assert_eq!(tries.get(), 4);
        assert!(started.elapsed() < Duration::from_millis(2500));
        let tries = Cell::new(0);
        let _ = Patience::new(Duration::from_secs(5)).retry(|e: &std::io::Error| e.raw_os_error() == Some(32), || {
            tries.set(tries.get() + 1);
            Err::<(), _>(std::io::Error::from_raw_os_error(2))
        });
        assert_eq!(tries.get(), 1);
        let tries = Cell::new(0);
        let _ = Patience::none().retry(|_: &std::io::Error| true, || {
            tries.set(tries.get() + 1);
            Err::<(), _>(locked_error())
        });
        assert_eq!(tries.get(), 1);
    }

    #[test]
    fn lock_codes_only_on_windows() {
        assert_eq!(is_locked(&locked_error()), cfg!(windows));
        assert_eq!(is_locked(&std::io::Error::from_raw_os_error(5)), cfg!(windows));
        assert!(!is_locked(&std::io::Error::from_raw_os_error(2)));
        assert_eq!(hresult_locked(0x8007_0020_u32 as i32), cfg!(windows));
        assert_eq!(hresult_locked(0x8027_0028_u32 as i32), cfg!(windows));
        assert!(!hresult_locked(0x8027_0036_u32 as i32));
    }

    #[test]
    fn candidates_are_bounded() {
        let dir = std::env::temp_dir().join(format!("bergwork-locks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("a/b")).unwrap();
        for i in 0..10 {
            std::fs::write(dir.join(format!("a/b/f{i}.txt")), b"x").unwrap();
        }
        std::fs::write(dir.join("top.txt"), b"x").unwrap();
        let (files, dirs) = candidates(&dir, 100, Instant::now() + Duration::from_secs(5));
        assert_eq!(files.len(), 11);
        assert_eq!(dirs.len(), 3);
        let (files, dirs) = candidates(&dir, 5, Instant::now() + Duration::from_secs(5));
        assert!(files.len() + dirs.len() <= 5);
        let (files, dirs) = candidates(&dir.join("top.txt"), 100, Instant::now() + Duration::from_secs(5));
        assert_eq!((files.len(), dirs.len()), (1, 0));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Windows-Prüfung (ssh win, `--ignored`): ein eigener PowerShell-Prozess hält eine Datei im Ordner offen
    #[cfg(windows)]
    #[test]
    #[ignore = "nur unter Windows von Hand: startet PowerShell"]
    fn real_lock_names_the_program() {
        let dir = std::env::temp_dir().join(format!("bergwork-locks-real-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("Ordner")).unwrap();
        let file = dir.join("Ordner").join("plan.txt");
        std::fs::write(&file, b"x").unwrap();
        let mut child = hold(&file, 6);
        let names = holders(&dir.join("Ordner"));
        println!("holders: {names:?}");
        let _ = child.kill();
        let _ = child.wait();
        assert!(names.iter().any(|n| n.to_lowercase().contains("powershell")), "{names:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Datei `secs` Sekunden ohne Freigabe offen halten (eigener PowerShell-Prozess); kehrt zurück, sobald sie gesperrt ist
    #[cfg(windows)]
    pub(crate) fn hold(file: &Path, secs: u32) -> std::process::Child {
        let script = format!("$f=[IO.File]::Open('{}','Open','ReadWrite','None'); Start-Sleep -Seconds {secs}; $f.Close()", file.display());
        let child = std::process::Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", &script]).spawn().unwrap();
        let started = Instant::now();
        while std::fs::OpenOptions::new().read(true).open(file).is_ok() && started.elapsed() < Duration::from_secs(15) {
            std::thread::sleep(Duration::from_millis(50));
        }
        child
    }
}
