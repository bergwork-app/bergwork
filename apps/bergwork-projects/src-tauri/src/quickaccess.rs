// Offene Projekte im Explorer-Schnellzugriff (#192, Rückmeldung 25.11.2026: offene Projekte auf Wunsch einseitig als
// angeheftete Ordner in den Explorer übernehmen). Einseitig berg:work → Explorer, je
// Gerät ein- oder ausgeschaltet (Standard aus). Die Seite schickt die Ordner der offenen Projekte (platform/
// quick-access.ts) in der Reihenfolge der Projektleiste; hier wird angeheftet, gelöst und umgeordnet – wie „An
// Schnellzugriff anheften“ im Explorer, über die Shell-Verben `pintohome`/`unpinfromhome` (Shell.Application, Namespace
// des Schnellzugriffs).
//
// Verwaltet werden nur die Anheftungen, die berg:work selbst gemacht hat (gemerkt in `quick-access.json` im
// Datenordner dieses Geräts). Von Hand angeheftete Ordner bleiben unberührt, auch wenn sie zu einem Projekt gehören;
// löst der Nutzer eine Anheftung von berg:work im Explorer, wird sie nicht wieder angeheftet, solange das Projekt
// offen bleibt.
//
// Reihenfolge (Rückmeldung 27.11.: angeheftete Ordner im Explorer so sortieren wie in der App): Der
// Explorer zeigt Angeheftetes in der Reihenfolge des Anheftens, eine Schnittstelle zum Umordnen gibt es nicht (nur
// Ziehen von Hand; die Liste selbst liegt undokumentiert in der Sprungliste des Explorers). Umordnen heißt also: eigene
// Anheftung lösen und neu anheften – sie rückt ans Ende. Verschoben werden nur die eigenen ab der ersten Stelle, an der
// die Reihenfolge nicht mehr stimmt (`plan`), höchstens `MAX_MOVES` je Abgleich. Von Hand Angeheftete werden nie
// gelöst; ihre Reihenfolge untereinander bleibt, nur eigene rücken an ihnen vorbei nach hinten.
//
// Absturz bzw. hängender Explorer: Vor dem ersten Lösen/Anheften stehen die betroffenen Ordner mit `pending` in
// quick-access.json. Der nächste Abgleich sieht nach: angeheftet = eigene Anheftung, nicht angeheftet = wieder
// anheften (nicht als „von Hand gelöst“ werten). Der Abgleich läuft in eigenem Faden; antwortet der Explorer nicht
// in `TIMEOUT`, kehrt der Aufruf mit Fehler zurück, der Faden schreibt seinen Stand selbst, wenn er fertig wird.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, TryLockError};
use std::time::{Duration, Instant};

/// Höchstens so viele eigene Anheftungen je Abgleich zum Umordnen lösen und neu anheften (je zwei Shell-Aufrufe)
const MAX_MOVES: usize = 20;
/// So lange auf den Explorer warten, danach Fehler (der Faden läuft weiter und schreibt seinen Stand)
const TIMEOUT: Duration = Duration::from_secs(90);
/// So lange warten, wenn noch ein Abgleich läuft
const BUSY_WAIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
struct Saved {
    enabled: bool,
    pins: Vec<Pin>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Pin {
    path: PathBuf,
    /// im Explorer von Hand gelöst: nicht wieder anheften, solange der Ordner gewünscht bleibt
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    dismissed: bool,
    /// gerade gelöst bzw. angeheftet (Umordnen, neu): ist er beim nächsten Mal nicht angeheftet, wieder anheften
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pending: bool,
}

impl Pin {
    fn new(path: PathBuf) -> Self {
        Self { path, dismissed: false, pending: false }
    }
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// nur unter Windows
    pub available: bool,
    pub enabled: bool,
    /// von berg:work angeheftet (jetzt)
    pub pinned: usize,
    /// Anheften bzw. Lösen ging nicht (Grund im Protokoll)
    pub failed: usize,
    /// zum Umordnen gelöst und neu angeheftet
    pub moved: usize,
    /// Aufrufe an den Schnellzugriff (Auflisten, Anheften, Lösen)
    pub calls: usize,
    /// Höchstzahl erreicht: der nächste Abgleich macht weiter
    pub incomplete: bool,
}

/// Schnellzugriff des Systems (unter Windows Shell.Application, im Test nachgebaut)
pub trait Shell {
    /// Ordner im Schnellzugriff in Anzeigereihenfolge; `Some(false)` = nur „Zuletzt verwendet“, `None` = unbekannt (gilt
    /// als angeheftet)
    fn listed(&mut self) -> Result<Vec<(PathBuf, Option<bool>)>, String>;
    fn pin(&mut self, path: &Path) -> Result<(), String>;
    fn unpin(&mut self, path: &Path) -> Result<(), String>;
}

pub struct QuickAccess {
    file: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl QuickAccess {
    pub fn new(file: PathBuf) -> Self {
        Self { file, lock: Arc::new(Mutex::new(())) }
    }

    /// Einstellung setzen (`enabled`) bzw. beibehalten und den Schnellzugriff an `paths` (Reihenfolge der Leiste) angleichen
    pub fn sync(&self, enabled: Option<bool>, paths: Vec<PathBuf>) -> Result<Status, String> {
        let file = self.file.clone();
        let lock = self.lock.clone();
        run_detached(TIMEOUT, move || {
            let _guard = lock_within(&lock, BUSY_WAIT)?;
            with_shell(|shell| sync_file(&file, enabled, &paths, shell))
        })
    }
}

fn load(file: &Path) -> Saved {
    std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(file: &Path, saved: &Saved) {
    if let Ok(bytes) = serde_json::to_vec_pretty(saved) {
        let _ = crate::fsops::replace_file(file, &bytes);
    }
}

/// Ein Abgleich gegen die Datei: laden, angleichen (Zwischenstand vor dem Lösen/Anheften schreiben), Ergebnis schreiben
fn sync_file(file: &Path, enabled: Option<bool>, paths: &[PathBuf], shell: &mut dyn Shell) -> Result<Status, String> {
    let started = Instant::now();
    let mut saved = load(file);
    if let Some(enabled) = enabled {
        saved.enabled = enabled;
    }
    let result = apply(&mut saved, paths, shell, &mut |s| save(file, s));
    save(file, &saved);
    let status = result?;
    if status.failed > 0 {
        crate::applog::write("warn", &format!("[schnellzugriff] {} folders could not be pinned or unpinned", status.failed));
    }
    if status.calls > 1 {
        // Messung: Aufrufe und Dauer je Abgleich mit Änderung (ohne Pfade)
        crate::applog::write("info", &format!("[schnellzugriff] sync pinned={} moved={} calls={} incomplete={} ms={}", status.pinned, status.moved, status.calls, status.incomplete, started.elapsed().as_millis()));
    }
    Ok(status)
}

/// `run` in eigenem Faden; kommt er nicht in `timeout` zurück, Fehler (der Faden läuft zu Ende)
fn run_detached<T: Send + 'static>(timeout: Duration, run: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("schnellzugriff".into())
        .spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).unwrap_or_else(|_| Err("Schnellzugriff: Faden abgebrochen".into()));
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(timeout).unwrap_or_else(|e| match e {
        std::sync::mpsc::RecvTimeoutError::Timeout => {
            crate::applog::write("warn", &format!("[schnellzugriff] no answer from explorer within {} s", timeout.as_secs()));
            Err("Schnellzugriff antwortet nicht".into())
        }
        std::sync::mpsc::RecvTimeoutError::Disconnected => Err("Schnellzugriff: Faden abgebrochen".into()),
    })
}

/// Sperre nehmen; läuft noch ein Abgleich (etwa mit hängendem Explorer), höchstens `wait` warten
fn lock_within(lock: &Mutex<()>, wait: Duration) -> Result<std::sync::MutexGuard<'_, ()>, String> {
    let until = Instant::now() + wait;
    loop {
        match lock.try_lock() {
            Ok(guard) => return Ok(guard),
            // abgebrochener Abgleich: die Datei ist trotzdem stimmig (siehe `pending`)
            Err(TryLockError::Poisoned(p)) => return Ok(p.into_inner()),
            Err(TryLockError::WouldBlock) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            Err(TryLockError::WouldBlock) => return Err("Schnellzugriff: anderer Abgleich läuft noch".into()),
        }
    }
}

/// Gleicher Ordner? Windows: ohne Groß-/Kleinschreibung und abschließenden Trenner
fn same(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('/', "\\");
        s.trim_end_matches('\\').to_lowercase()
    };
    norm(a) == norm(b)
}

/// Welche eigenen Anheftungen ans Ende müssen, damit `target` stimmt: alle ab der ersten Stelle, ab der `target` nicht
/// mehr in derselben Folge unter den jetzt angehefteten eigenen (`current`, Explorer-Reihenfolge) steht. Was davor
/// liegt, bleibt; was dahinter liegt, wird in Zielreihenfolge gelöst und neu angeheftet bzw. neu angeheftet.
fn plan<'a>(target: &'a [PathBuf], current: &[&Path]) -> &'a [PathBuf] {
    let mut at = 0;
    for (k, want) in target.iter().enumerate() {
        match current[at..].iter().position(|c| same(c, want)) {
            Some(i) => at += i + 1,
            None => return &target[k..],
        }
    }
    &[]
}

/// Angleichen: gewünscht = `paths` in dieser Reihenfolge (eingeschaltet), sonst nichts. Fasst nur eigene Anheftungen an.
/// `persist` schreibt den Zwischenstand, bevor angeheftet bzw. gelöst wird.
fn apply(saved: &mut Saved, paths: &[PathBuf], shell: &mut dyn Shell, persist: &mut dyn FnMut(&Saved)) -> Result<Status, String> {
    let mut wanted: Vec<&PathBuf> = Vec::new();
    if saved.enabled {
        for p in paths {
            if p.is_absolute() && p.is_dir() && !wanted.iter().any(|w| same(w, p)) {
                wanted.push(p);
            }
        }
    }
    let mut status = Status { available: cfg!(windows), enabled: saved.enabled, ..Status::default() };
    if saved.pins.is_empty() && wanted.is_empty() {
        return Ok(status);
    }
    status.calls += 1;
    let listed = shell.listed()?;
    // angeheftet, in Anzeigereihenfolge
    let order: Vec<&Path> = listed.iter().filter(|(_, pinned)| *pinned != Some(false)).map(|(p, _)| p.as_path()).collect();
    let pinned_now = |p: &Path| order.iter().any(|q| same(q, p));
    let mut keep = Vec::new();
    for pin in std::mem::take(&mut saved.pins) {
        let is_wanted = wanted.iter().any(|w| same(w, &pin.path));
        let now = pinned_now(&pin.path);
        if !is_wanted {
            // nicht mehr offen bzw. ausgeschaltet: eigene Anheftung lösen (auch eine halb umgeordnete)
            if now && !pin.dismissed {
                status.calls += 1;
                if shell.unpin(&pin.path).is_err() {
                    status.failed += 1;
                    keep.push(Pin { pending: false, ..pin });
                }
            }
            continue;
        }
        if pin.pending {
            // letzter Abgleich brach beim Lösen/Anheften ab: angeheftet = eigene, sonst gleich wieder anheften
            keep.push(Pin { pending: !now, dismissed: false, ..pin });
            continue;
        }
        match (now, pin.dismissed) {
            // im Explorer gelöst: nicht wieder anheften, solange das Projekt offen bleibt
            (false, false) => keep.push(Pin { dismissed: true, ..pin }),
            // danach von Hand wieder angeheftet: gehört jetzt dem Nutzer
            (true, true) => {}
            _ => keep.push(pin),
        }
    }
    // eigene, die angeheftet sein sollen, in Zielreihenfolge; von Hand Angeheftete nie übernehmen
    let target: Vec<PathBuf> = wanted
        .iter()
        .filter(|w| match keep.iter().find(|p| same(&p.path, w)) {
            Some(pin) => !pin.dismissed,
            None => !pinned_now(w),
        })
        .map(|w| (*w).clone())
        .collect();
    let current: Vec<&Path> = order.iter().copied().filter(|q| keep.iter().any(|p| same(&p.path, q) && !p.dismissed && !p.pending)).collect();
    let todo = plan(&target, &current);
    status.incomplete = todo.len() > MAX_MOVES;
    let todo = &todo[..todo.len().min(MAX_MOVES)];
    // erst merken, was gleich gelöst bzw. angeheftet wird – bricht es ab, stellt der nächste Abgleich es wieder her
    let mut fresh = Vec::new();
    for path in todo {
        match keep.iter_mut().find(|p| same(&p.path, path)) {
            Some(pin) => pin.pending = true,
            None => {
                fresh.push(path.clone());
                keep.push(Pin { pending: true, ..Pin::new(path.clone()) });
            }
        }
    }
    saved.pins = keep;
    if !todo.is_empty() {
        persist(saved);
    }
    for path in todo {
        if pinned_now(path) {
            status.calls += 1;
            if shell.unpin(path).is_err() {
                // bleibt, wo er ist
                status.failed += 1;
                if let Some(pin) = saved.pins.iter_mut().find(|p| same(&p.path, path)) {
                    pin.pending = false;
                }
                continue;
            }
            status.moved += 1;
        }
        status.calls += 1;
        // Fehler zeigt die Prüfung unten (die Shell meldet keinen Fehler, wenn das Verb fehlt)
        let _ = shell.pin(path);
    }
    if !todo.is_empty() {
        // nur merken, was jetzt wirklich angeheftet ist
        status.calls += 1;
        let after = shell.listed()?;
        let is_pinned = |p: &Path| after.iter().any(|(q, pinned)| same(q, p) && *pinned != Some(false));
        saved.pins.retain_mut(|pin| {
            // nicht in diesem Abgleich angefasst (Höchstzahl): bleibt für den nächsten
            if !pin.pending || !todo.iter().any(|t| same(t, &pin.path)) {
                return true;
            }
            if is_pinned(&pin.path) {
                pin.pending = false;
                return true;
            }
            status.failed += 1;
            // neu und nicht angeheftet: vergessen; gelöst zum Umordnen: beim nächsten Mal wieder anheften
            !fresh.iter().any(|f| same(f, &pin.path))
        });
    }
    status.pinned = saved.pins.iter().filter(|p| !p.dismissed && !p.pending).count();
    Ok(status)
}

/// Unter Windows: Shell-Objekte brauchen ein STA, der Faden kommt aus `run_detached`
#[cfg(windows)]
fn with_shell<T>(run: impl FnOnce(&mut dyn Shell) -> Result<T, String>) -> Result<T, String> {
    let _com = win::Com::init();
    let mut shell = win::ShellApp::new()?;
    run(&mut shell)
}

/// Ohne Windows: nichts anheften, eigene Einträge vergessen
#[cfg(not(windows))]
fn with_shell<T>(run: impl FnOnce(&mut dyn Shell) -> Result<T, String>) -> Result<T, String> {
    struct NoShell;
    impl Shell for NoShell {
        fn listed(&mut self) -> Result<Vec<(PathBuf, Option<bool>)>, String> {
            Ok(Vec::new())
        }
        fn pin(&mut self, _: &Path) -> Result<(), String> {
            Err("nur unter Windows".into())
        }
        fn unpin(&mut self, _: &Path) -> Result<(), String> {
            Ok(())
        }
    }
    run(&mut NoShell)
}

#[cfg(windows)]
mod win {
    use std::path::{Path, PathBuf};
    use windows::core::{Interface, BSTR};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::System::Variant::{VARIANT, VT_BOOL};
    use windows::Win32::UI::Shell::{Folder, Folder2, FolderItem, FolderItem2, IShellDispatch, Shell as ShellClass};

    /// Schnellzugriff („Start“ unter Windows 11)
    const QUICK_ACCESS: &str = "shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}";

    pub struct Com(bool);
    impl Com {
        pub fn init() -> Self {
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

    pub struct ShellApp(IShellDispatch);

    fn err(e: windows::core::Error) -> String {
        format!("Schnellzugriff: {e}")
    }

    impl ShellApp {
        pub fn new() -> Result<Self, String> {
            // SAFETY: COM ist in diesem Faden eingerichtet (Com::init)
            let shell: IShellDispatch = unsafe { CoCreateInstance(&ShellClass, None, CLSCTX_INPROC_SERVER) }.map_err(err)?;
            Ok(Self(shell))
        }

        fn namespace(&self, path: &str) -> Result<Folder, String> {
            // SAFETY: gültiges Shell-Objekt, VARIANT mit eigener Zeichenkette
            unsafe { self.0.NameSpace(&VARIANT::from(BSTR::from(path))) }.map_err(err)
        }

        fn items(&self) -> Result<Vec<FolderItem>, String> {
            let folder = self.namespace(QUICK_ACCESS)?;
            // SAFETY: Aufrufe am gültigen Ordnerobjekt
            let items = unsafe { folder.Items() }.map_err(err)?;
            let count = unsafe { items.Count() }.map_err(err)?;
            Ok((0..count).filter_map(|i| unsafe { items.Item(&VARIANT::from(i)) }.ok()).collect())
        }

        fn path_of(item: &FolderItem) -> Option<PathBuf> {
            // SAFETY: Abfragen am gültigen Element
            let folder = unsafe { item.IsFolder() }.ok()?.as_bool() && unsafe { item.IsFileSystem() }.ok()?.as_bool();
            let path = unsafe { item.Path() }.ok()?.to_string();
            (folder && !path.is_empty()).then(|| PathBuf::from(path))
        }
    }

    impl super::Shell for ShellApp {
        fn listed(&mut self) -> Result<Vec<(PathBuf, Option<bool>)>, String> {
            Ok(self
                .items()?
                .into_iter()
                .filter_map(|item| {
                    let path = Self::path_of(&item)?;
                    // Windows 10/11: „System.Home.IsPinned“ unterscheidet Angeheftetes von „Zuletzt verwendet“
                    let pinned = item.cast::<FolderItem2>().ok().and_then(|i2| unsafe { i2.ExtendedProperty(&BSTR::from("System.Home.IsPinned")) }.ok()).filter(|v| v.vt() == VT_BOOL).and_then(|v| bool::try_from(&v).ok());
                    Some((path, pinned))
                })
                .collect())
        }

        fn pin(&mut self, path: &Path) -> Result<(), String> {
            let folder: Folder2 = self.namespace(&path.to_string_lossy())?.cast().map_err(err)?;
            // SAFETY: gültiges Ordnerobjekt; Verb wie im Kontextmenü des Explorers
            let item = unsafe { folder.Self_() }.map_err(err)?;
            unsafe { item.InvokeVerb(&VARIANT::from(BSTR::from("pintohome"))) }.map_err(err)
        }

        fn unpin(&mut self, path: &Path) -> Result<(), String> {
            for item in self.items()? {
                if Self::path_of(&item).is_some_and(|p| super::same(&p, path)) {
                    // SAFETY: gültiges Element des Schnellzugriffs
                    return unsafe { item.InvokeVerb(&VARIANT::from(BSTR::from("unpinfromhome"))) }.map_err(err);
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Schnellzugriff im Speicher: (Pfad, angeheftet?) in Anzeigereihenfolge; Anheften hängt hinten an wie im Explorer
    #[derive(Default)]
    struct Fake {
        items: Vec<(PathBuf, bool)>,
        calls: Vec<String>,
        /// Anheften wirkt nicht (Verb fehlt)
        broken: bool,
        /// beim n-ten Lösen/Anheften abstürzen (vor dem Aufruf)
        crash_at: Option<usize>,
    }

    impl Fake {
        fn verb(&mut self, what: &str, path: &Path) {
            if self.crash_at == Some(self.calls.len()) {
                panic!("Absturz vor {what}");
            }
            self.calls.push(format!("{what} {}", path.file_name().unwrap().to_string_lossy()));
        }
        /// angeheftete Namen in Anzeigereihenfolge
        fn names(&self) -> Vec<String> {
            self.items.iter().filter(|(_, pinned)| *pinned).map(|(p, _)| p.file_name().unwrap().to_string_lossy().into_owned()).collect()
        }
    }

    impl Shell for Fake {
        fn listed(&mut self) -> Result<Vec<(PathBuf, Option<bool>)>, String> {
            Ok(self.items.iter().map(|(p, pinned)| (p.clone(), Some(*pinned))).collect())
        }
        fn pin(&mut self, path: &Path) -> Result<(), String> {
            self.verb("pin", path);
            if !self.broken {
                self.items.retain(|(p, _)| !same(p, path));
                self.items.push((path.to_path_buf(), true));
            }
            Ok(())
        }
        fn unpin(&mut self, path: &Path) -> Result<(), String> {
            self.verb("unpin", path);
            self.items.retain(|(p, _)| !same(p, path));
            Ok(())
        }
    }

    fn dirs(names: &[&str]) -> (PathBuf, Vec<PathBuf>) {
        let base = std::env::temp_dir().join(format!("bergwork-qa-{}-{}", std::process::id(), names.join("-")));
        let _ = std::fs::remove_dir_all(&base);
        let list = names.iter().map(|n| base.join(n)).collect::<Vec<_>>();
        for d in &list {
            std::fs::create_dir_all(d).unwrap();
        }
        (base, list)
    }

    fn run(saved: &mut Saved, paths: &[PathBuf], shell: &mut Fake) -> Status {
        apply(saved, paths, shell, &mut |_| {}).unwrap()
    }

    fn pick(d: &[PathBuf], order: &[usize]) -> Vec<PathBuf> {
        order.iter().map(|&i| d[i].clone()).collect()
    }

    #[test]
    fn pins_open_projects_and_never_touches_hand_pins() {
        let (base, d) = dirs(&["A", "B", "Hand"]);
        let mut shell = Fake { items: vec![(d[2].clone(), true), (base.join("Zuletzt"), false)], ..Fake::default() };
        let mut saved = Saved::default();
        // aus: nichts
        let s = run(&mut saved, &d, &mut shell);
        assert_eq!((s.enabled, s.pinned), (false, 0));
        assert!(shell.calls.is_empty());
        // an: A und B angeheftet, „Hand“ (von Hand angeheftet, auch Projekt) bleibt unverwaltet
        saved.enabled = true;
        let s = run(&mut saved, &d, &mut shell);
        assert_eq!(s.pinned, 2);
        assert_eq!(shell.calls, ["pin A", "pin B"]);
        assert_eq!(saved.pins.len(), 2);
        // B nicht mehr offen: gelöst; A bleibt
        shell.calls.clear();
        run(&mut saved, &d[..1], &mut shell);
        assert_eq!(shell.calls, ["unpin B"]);
        // ausgeschaltet: eigene gelöst, die von Hand bleibt stehen
        shell.calls.clear();
        saved.enabled = false;
        let s = run(&mut saved, &d, &mut shell);
        assert_eq!(shell.calls, ["unpin A"]);
        assert_eq!(s.pinned, 0);
        assert!(saved.pins.is_empty());
        assert!(shell.items.iter().any(|(p, pinned)| same(p, &d[2]) && *pinned));
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn respects_unpinning_in_explorer_and_failed_pins() {
        let (base, d) = dirs(&["A", "B"]);
        let mut shell = Fake::default();
        let mut saved = Saved { enabled: true, pins: Vec::new() };
        run(&mut saved, &d, &mut shell);
        // im Explorer A gelöst: nicht wieder angeheftet
        shell.items.retain(|(p, _)| !same(p, &d[0]));
        shell.calls.clear();
        let s = run(&mut saved, &d, &mut shell);
        assert!(shell.calls.is_empty());
        assert_eq!(s.pinned, 1);
        // A danach von Hand wieder angeheftet: gehört dem Nutzer, wird beim Abschalten nicht gelöst
        shell.items.push((d[0].clone(), true));
        run(&mut saved, &d, &mut shell);
        saved.enabled = false;
        shell.calls.clear();
        run(&mut saved, &d, &mut shell);
        assert_eq!(shell.calls, ["unpin B"]);
        // Anheften wirkt nicht: nicht gemerkt, als Fehler gezählt; fehlende Ordner werden nie angeheftet
        let mut broken = Fake { broken: true, ..Fake::default() };
        let mut saved = Saved { enabled: true, pins: Vec::new() };
        let s = run(&mut saved, &[d[1].clone(), base.join("fehlt")], &mut broken);
        assert_eq!((s.pinned, s.failed), (0, 1));
        assert!(saved.pins.is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn plan_moves_only_from_first_wrong_place() {
        let p = |names: &[&str]| names.iter().map(PathBuf::from).collect::<Vec<_>>();
        let cur = |names: &'static [&'static str]| names.iter().map(Path::new).collect::<Vec<_>>();
        // stimmt: nichts
        assert!(plan(&p(&["A", "B", "C"]), &cur(&["A", "B", "C"])).is_empty());
        // C nach vorn: A und B rücken ans Ende
        assert_eq!(plan(&p(&["C", "A", "B"]), &cur(&["A", "B", "C"])), p(&["A", "B"]));
        // zwei vertauscht: nur der letzte
        assert_eq!(plan(&p(&["A", "C", "B"]), &cur(&["A", "B", "C"])), p(&["B"]));
        // neu am Ende: nur anheften; neu vorn: alles dahinter
        assert_eq!(plan(&p(&["A", "B", "N"]), &cur(&["A", "B"])), p(&["N"]));
        assert_eq!(plan(&p(&["N", "A", "B"]), &cur(&["A", "B"])), p(&["N", "A", "B"]));
        // Groß-/Kleinschreibung zählt nicht
        assert!(plan(&p(&["c:\\a", "C:\\B"]), &cur(&["C:\\A\\", "c:/b"])).is_empty());
    }

    #[test]
    fn orders_like_sidebar_and_keeps_hand_pins_in_place() {
        let (base, d) = dirs(&["A", "B", "C", "D", "H1", "H2"]);
        // von Hand angeheftet: H1 vorn, H2 zwischen den eigenen
        let mut shell = Fake { items: vec![(d[4].clone(), true)], ..Fake::default() };
        let mut saved = Saved { enabled: true, pins: Vec::new() };
        run(&mut saved, &pick(&d, &[0, 1]), &mut shell);
        shell.items.push((d[5].clone(), true));
        run(&mut saved, &pick(&d, &[0, 1, 2, 3]), &mut shell);
        assert_eq!(shell.names(), ["H1", "A", "B", "H2", "C", "D"]);
        // unverändert: nur einmal auflisten, kein Anheften/Lösen
        shell.calls.clear();
        let s = run(&mut saved, &pick(&d, &[0, 1, 2, 3]), &mut shell);
        assert!(shell.calls.is_empty());
        assert_eq!((s.calls, s.moved), (1, 0));
        // Leiste: A, C, B, D → nur B und D rücken nach (A und C bleiben, wo sie sind)
        let s = run(&mut saved, &pick(&d, &[0, 2, 1, 3]), &mut shell);
        assert_eq!(shell.calls, ["unpin B", "pin B", "unpin D", "pin D"]);
        assert_eq!((s.moved, s.calls, s.pinned, s.failed, s.incomplete), (2, 6, 4, 0, false));
        assert_eq!(shell.names(), ["H1", "A", "H2", "C", "B", "D"]);
        // von Hand Angeheftete nie gelöst, untereinander gleich
        assert!(shell.calls.iter().all(|c| !c.contains('H')));
        assert!(saved.pins.iter().all(|p| !p.pending && !p.dismissed));
        // neues Projekt vorn: alle eigenen dahinter neu angeheftet
        let (_b2, n) = dirs(&["N"]);
        shell.calls.clear();
        let mut want = vec![n[0].clone()];
        want.extend(pick(&d, &[0, 2, 1, 3]));
        let s = run(&mut saved, &want, &mut shell);
        assert_eq!(shell.calls, ["pin N", "unpin A", "pin A", "unpin C", "pin C", "unpin B", "pin B", "unpin D", "pin D"]);
        assert_eq!(s.moved, 4);
        assert_eq!(shell.names(), ["H1", "H2", "N", "A", "C", "B", "D"]);
        std::fs::remove_dir_all(base).unwrap();
        std::fs::remove_dir_all(_b2).unwrap();
    }

    #[test]
    fn dismissed_pins_stay_out_of_the_order() {
        let (base, d) = dirs(&["A", "B", "C"]);
        let mut shell = Fake::default();
        let mut saved = Saved { enabled: true, pins: Vec::new() };
        run(&mut saved, &d, &mut shell);
        // B im Explorer gelöst, dann neue Reihenfolge C, B, A: B bleibt gelöst
        shell.items.retain(|(p, _)| !same(p, &d[1]));
        shell.calls.clear();
        run(&mut saved, &pick(&d, &[2, 1, 0]), &mut shell);
        assert_eq!(shell.calls, ["unpin A", "pin A"]);
        assert_eq!(shell.names(), ["C", "A"]);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn caps_moves_per_sync_and_finishes_next_time() {
        let names: Vec<String> = (0..MAX_MOVES + 5).map(|i| format!("P{i:02}")).collect();
        let (base, d) = dirs(&names.iter().map(String::as_str).collect::<Vec<_>>());
        let mut shell = Fake::default();
        let mut saved = Saved { enabled: true, pins: Vec::new() };
        let s = run(&mut saved, &d, &mut shell);
        assert!(s.incomplete);
        assert_eq!(shell.calls.len(), MAX_MOVES);
        let s = run(&mut saved, &d, &mut shell);
        assert!(!s.incomplete);
        assert_eq!(s.pinned, d.len());
        // umgedreht: höchstens MAX_MOVES verschoben je Abgleich, dann stimmt es
        let rev: Vec<PathBuf> = d.iter().rev().cloned().collect();
        let mut rounds = 0;
        loop {
            shell.calls.clear();
            let s = run(&mut saved, &rev, &mut shell);
            assert!(s.moved <= MAX_MOVES && shell.calls.len() <= 2 * MAX_MOVES);
            rounds += 1;
            if !s.incomplete {
                break;
            }
        }
        assert_eq!(rounds, 2);
        let mut want: Vec<String> = names.clone();
        want.reverse();
        assert_eq!(shell.names(), want);
        std::fs::remove_dir_all(base).unwrap();
    }

    /// Absturz an jeder Stelle des Umordnens: quick-access.json stimmt danach wieder, nichts geht verloren, nichts
    /// Eigenes bleibt fremd angeheftet zurück, von Hand Angeheftetes bleibt
    #[test]
    fn crash_mid_reorder_recovers_from_file() {
        let (base, d) = dirs(&["A", "B", "C", "N", "Hand"]);
        let file = base.join("quick-access.json");
        let before = pick(&d, &[0, 1, 2]);
        let after = pick(&d, &[3, 2, 0, 1]);
        // N neu vorn, C vor A und B: 1 + 2·3 Aufrufe zum Anheften/Lösen
        for crash in 0..7 {
            let _ = std::fs::remove_file(&file);
            let mut shell = Fake { items: vec![(d[4].clone(), true)], ..Fake::default() };
            sync_file(&file, Some(true), &before, &mut shell).unwrap();
            assert_eq!(shell.names(), ["Hand", "A", "B", "C"]);
            shell.calls.clear();
            shell.crash_at = Some(crash);
            let hit = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sync_file(&file, None, &after, &mut shell)));
            assert!(hit.is_err(), "Absturz {crash}");
            // Neustart: gleicher Wunsch, gesunder Explorer
            shell.crash_at = None;
            shell.calls.clear();
            let s = sync_file(&file, None, &after, &mut shell).unwrap();
            assert_eq!(shell.names(), ["Hand", "N", "C", "A", "B"], "Absturz {crash}");
            assert_eq!((s.pinned, s.failed, s.incomplete), (4, 0, false), "Absturz {crash}");
            let saved = load(&file);
            assert!(saved.enabled);
            assert_eq!(saved.pins.iter().map(|p| p.path.file_name().unwrap().to_string_lossy().into_owned()).collect::<Vec<_>>().len(), 4);
            assert!(saved.pins.iter().all(|p| !p.pending && !p.dismissed && !same(&p.path, &d[4])), "Absturz {crash}");
            // Abschalten löst alle eigenen, auch die beim Absturz angefassten; „Hand“ bleibt
            sync_file(&file, Some(false), &after, &mut shell).unwrap();
            assert_eq!(shell.names(), ["Hand"], "Absturz {crash}");
        }
        std::fs::remove_dir_all(base).unwrap();
    }

    /// Absturz direkt nach dem Anheften (vor dem Schreiben): beim nächsten Mal als eigene erkannt, nicht als von Hand
    #[test]
    fn crash_after_pin_still_owned() {
        let (base, d) = dirs(&["A"]);
        let mut shell = Fake::default();
        let mut saved = Saved { enabled: true, pins: Vec::new() };
        let mut written = None;
        let _ = apply(&mut saved, &d, &mut shell, &mut |s| written = Some(s.clone()));
        // Stand vor dem Anheften auf der Platte, Anheften danach geklappt
        let mut saved = written.unwrap();
        assert!(saved.pins[0].pending);
        saved.enabled = false;
        run(&mut saved, &d, &mut shell);
        assert!(shell.names().is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn hanging_explorer_times_out_and_busy_lock_is_reported() {
        let r = run_detached(Duration::from_millis(50), || {
            std::thread::sleep(Duration::from_millis(400));
            Ok(())
        });
        assert!(r.is_err());
        let lock = Arc::new(Mutex::new(()));
        let held = lock.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let t = std::thread::spawn(move || {
            let _g = held.lock().unwrap();
            tx.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(300));
        });
        rx.recv().unwrap();
        assert!(lock_within(&lock, Duration::from_millis(20)).is_err());
        assert!(lock_within(&lock, Duration::from_secs(5)).is_ok());
        t.join().unwrap();
        assert_eq!(run_detached(Duration::from_secs(5), || Ok(7)), Ok(7));
        assert!(run_detached::<()>(Duration::from_secs(5), || panic!("weg")).is_err());
    }

    #[test]
    fn same_folder_ignores_case_and_trailing_separator() {
        assert!(same(Path::new("C:\\Users\\Pc\\Projekte\\26-001\\"), Path::new("c:/users/pc/projekte/26-001")));
        assert!(!same(Path::new("C:\\A"), Path::new("C:\\AB")));
    }

    #[test]
    fn remembers_per_device_file() {
        let (base, d) = dirs(&["Datei"]);
        let file = base.join("quick-access.json");
        let mut shell = Fake::default();
        let mut sync = |enabled: Option<bool>, paths: &[PathBuf]| sync_file(&file, enabled, paths, &mut shell).unwrap();
        assert_eq!(sync(Some(true), &d).pinned, 1);
        // gemerkt ohne erneute Angabe, auch die eigene Anheftung
        let s = sync(None, &d);
        assert!(s.enabled && s.pinned == 1);
        assert!(!sync(Some(false), &[]).enabled);
        assert!(shell.items.is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    /// Windows-Prüfung (ssh win, `--ignored --nocapture`): echter Schnellzugriff. Vier Ordner: zwei Projekte angeheftet,
    /// einer „von Hand“, ein drittes Projekt kommt dazu, dann neue Reihenfolge. Ausgelesen über den Namensraum des
    /// Schnellzugriffs; am Ende alles gelöst und mit dem Stand vorher verglichen.
    #[cfg(windows)]
    #[test]
    #[ignore = "nur unter Windows von Hand: ändert den Schnellzugriff"]
    fn real_quick_access() {
        let (base, d) = dirs(&["bw-qa-Projekt-A", "bw-qa-Projekt-B", "bw-qa-Projekt-C", "bw-qa-VonHand"]);
        let _com = win::Com::init();
        let mut sh = win::ShellApp::new().unwrap();
        let pinned = |sh: &mut win::ShellApp| sh.listed().unwrap().into_iter().filter(|(_, p)| *p != Some(false)).map(|(p, _)| p).collect::<Vec<_>>();
        let ours = |sh: &mut win::ShellApp| pinned(sh).into_iter().filter_map(|p| d.iter().position(|q| same(q, &p))).map(|i| d[i].file_name().unwrap().to_string_lossy().into_owned()).collect::<Vec<_>>();
        let before = pinned(&mut sh);
        println!("vorher {} angeheftet", before.len());
        let file = base.join("quick-access.json");
        let step = |sh: &mut win::ShellApp, label: &str, enabled: Option<bool>, paths: Vec<PathBuf>| {
            let t = Instant::now();
            let s = sync_file(&file, enabled, &paths, sh).unwrap();
            println!("{label}: {s:?} in {} ms → {:?}", t.elapsed().as_millis(), ours(sh));
            s
        };
        step(&mut sh, "an A,B", Some(true), pick(&d, &[0, 1]));
        // von Hand dazwischen
        sh.pin(&d[3]).unwrap();
        step(&mut sh, "dazu C", None, pick(&d, &[0, 1, 2]));
        assert_eq!(ours(&mut sh), ["bw-qa-Projekt-A", "bw-qa-Projekt-B", "bw-qa-VonHand", "bw-qa-Projekt-C"]);
        let s = step(&mut sh, "C,A,B", None, pick(&d, &[2, 0, 1]));
        assert_eq!(ours(&mut sh), ["bw-qa-VonHand", "bw-qa-Projekt-C", "bw-qa-Projekt-A", "bw-qa-Projekt-B"]);
        assert_eq!((s.moved, s.calls, s.failed), (2, 6, 0));
        let s = step(&mut sh, "unverändert", None, pick(&d, &[2, 0, 1]));
        assert_eq!((s.moved, s.calls), (0, 1));
        step(&mut sh, "A,C,B", None, pick(&d, &[0, 2, 1]));
        assert_eq!(ours(&mut sh), ["bw-qa-VonHand", "bw-qa-Projekt-A", "bw-qa-Projekt-C", "bw-qa-Projekt-B"]);
        step(&mut sh, "aus", Some(false), pick(&d, &[0, 2, 1]));
        assert_eq!(ours(&mut sh), ["bw-qa-VonHand"]);
        sh.unpin(&d[3]).unwrap();
        let after = pinned(&mut sh);
        println!("nachher {} angeheftet, gleich wie vorher: {}", after.len(), after == before);
        assert_eq!(after, before);
        std::fs::remove_dir_all(base).unwrap();
    }
}
