//! Datei-Überwachung der Ablage: **ein Wächter je physischem Ort** ([`crate::places`]), nicht je Rolle – liegen
//! Projektordner in der Unternehmensablage, beobachtet ein Wächter alles. Änderungen (auch vom OneDrive-Client) werden
//! kurz gesammelt, der Index des Orts einmal nachgeführt und dann als Ereignis `files-changed` an die Seite gemeldet:
//! für **jede** Rolle, in deren Bereich die Änderung liegt, der betroffene Unterordner relativ zur Rolle oder `null`.
//!
//! Lückenlos (Kernfunktion: alle Dateien zeigen, auch außerhalb der App angelegte):
//! - **Fehler/Überlauf:** Meldet der Wächter einen Fehler oder ein Neu-Einlesen (inotify-Überlauf, macOS), wird der
//!   Ort neu eingelesen. Windows meldet einen Pufferüberlauf nicht (notify 8): viele Meldungen auf einmal lösen deshalb
//!   eine Nachprüfung aus.
//! - **Nachprüfung** ([`sweep`]): Änderungszeit jedes Ordners im Index gegen die Platte (nur `stat`, kein Aufzählen),
//!   geänderte Ordner werden neu gelesen. Läuft beim Zurückholen des Fensters, nach einer Ereignisflut und auf
//!   Netzlaufwerken regelmäßig.
//! - **Ohne Änderungsmeldung** (manche NAS, WebDAV, abgebrochene Beobachtung): Lässt sich ein Ort nicht beobachten oder
//!   findet die Nachprüfung Änderungen, die der Wächter verpasst hat, wird er alle paar Minuten abgefragt und der
//!   Wächter neu aufgesetzt.
//! - **Noch fehlende Ordner:** Der nächste vorhandene Elternordner wird (nicht rekursiv) beobachtet, dazu prüft ein Takt
//!   nach; sobald der Ordner da ist, wird er beobachtet und eingelesen.
//! - **Umbenannt/verschoben** (#357): Unter Windows (und mit inotify) folgt ein Wächter dem Handle des Ordners – wird der
//!   beobachtete Ordner selbst bzw. ein Elternordner umbenannt, meldet er weiter Pfade unter dem alten Namen, aber nie
//!   „weg“. Darum prüft jeder Takt und jedes Ereignis, ob der Pfad des Orts noch ein Ordner ist; sonst wird der Wächter
//!   beendet, der Elternordner beobachtet und jede Rolle des Orts neu eingelesen (die Seite merkt „fehlt“ und liest die
//!   Sync-Einträge sofort, #355).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::fsops::{inside, is_junk};
use crate::index::FileIndex;
use crate::places::{Layout, Place};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub root_id: String,
    /// Unterordner mit „/“ ("" = Wurzel selbst), `None` = ganze Wurzel neu einlesen
    pub rel: Option<String>,
}

/// Nachricht an den Sammel-Thread
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Msg {
    /// geänderter Pfad
    Path(PathBuf),
    /// Wächter meldet Fehler oder Überlauf: Ort neu einlesen
    Rescan(String),
    /// Elternordner eines noch fehlenden Orts hat sich geändert / Takt: fehlende und ausgefallene Wächter nachprüfen
    Revalidate,
    /// Fenster zurückgeholt
    Focus,
}

/// Zustand je Ort
#[derive(Debug, Clone, Default)]
pub struct Health {
    /// Netzlaufwerk (WebDAV, NAS, SMB …): regelmäßig nachprüfen
    pub network: bool,
    /// keine verlässlichen Änderungsmeldungen: abfragen
    pub polling: bool,
    pub watched_since: Option<Instant>,
    pub last_event: Option<Instant>,
    pub last_sweep: Option<Instant>,
    /// Beobachten schlug fehl: nicht vor diesem Zeitpunkt erneut versuchen
    pub retry_after: Option<Instant>,
}

/// Nicht beobachtbarer Ort: so lange bis zum nächsten Versuch
const WATCH_RETRY: Duration = Duration::from_secs(300);

/// Abfrage-Abstand ohne Änderungsmeldungen
pub const POLL_EVERY: Duration = Duration::from_secs(180);
/// Nachprüfung auf Netzlaufwerken mit Wächter (erste nach zwei Minuten)
pub const NETWORK_CHECK_EVERY: Duration = Duration::from_secs(30 * 60);
const NETWORK_FIRST_CHECK: Duration = Duration::from_secs(120);
/// Fenster zurückgeholt: höchstens so oft je Ort
const FOCUS_CHECK_MIN: Duration = Duration::from_secs(120);
/// So viele Meldungen eines Orts in einem Schub: möglicher (unter Windows stummer) Überlauf → nachprüfen
pub const BURST: usize = 1000;

#[derive(Default)]
pub struct Watchers {
    /// Ort → (beobachteter Pfad, Wächter)
    #[cfg(desktop)]
    active: Mutex<HashMap<String, (PathBuf, notify::RecommendedWatcher)>>,
    /// noch fehlender Ort → (beobachteter Elternordner, Wächter)
    #[cfg(desktop)]
    pending: Mutex<HashMap<String, (PathBuf, notify::RecommendedWatcher)>>,
    health: Mutex<HashMap<String, Health>>,
    /// Orte in der Schlange der Nachprüfung
    queued: Mutex<HashSet<String>>,
    sender: Mutex<Option<Sender<Msg>>>,
    layout: Mutex<Arc<Layout>>,
}

/// Ort und Pfad im Ort ("" = der Ort selbst) eines gemeldeten Pfads; Abfall (Sperrdateien) fällt weg
fn locate<'a>(path: &std::path::Path, layout: &'a Layout) -> Option<(&'a Place, String)> {
    if path.file_name().is_some_and(|n| is_junk(&n.to_string_lossy())) {
        return None;
    }
    let place = layout.places().iter().find(|p| inside(path, &p.path))?;
    let rel = path.components().skip(place.path.components().count()).map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
    Some((place, rel))
}

fn parent(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |(p, _)| p)
}

/// Für den Datei-Index: alle betroffenen Ordner je Ort (ohne Obergrenze); `None` = Ort selbst betroffen oder so viele
/// Ordner, dass ein Neuaufbau günstiger ist.
pub fn dirs_for(paths: &[PathBuf], layout: &Layout) -> BTreeMap<String, Option<Vec<String>>> {
    let mut out: BTreeMap<String, Option<BTreeSet<String>>> = BTreeMap::new();
    for path in paths {
        let Some((place, rel)) = locate(path, layout) else { continue };
        let slot = out.entry(place.key.clone()).or_insert_with(|| Some(BTreeSet::new()));
        let Some(set) = slot.as_mut() else { continue };
        if rel.is_empty() {
            *slot = None;
            continue;
        }
        set.insert(parent(&rel).to_string());
        if set.len() > 5000 {
            *slot = None;
        }
    }
    out.into_iter().map(|(key, dirs)| (key, dirs.map(|d| d.into_iter().collect()))).collect()
}

/// Gesammelte Pfade → betroffene Ordner je Rolle (jeder einzeln); mehr als 32 Ordner = ganze Rolle. Eine Änderung
/// erreicht jede Rolle, in deren Bereich sie liegt; liegt der Ordner einer Rolle selbst darin, liest sie ganz neu.
pub fn changes_for(paths: &[PathBuf], layout: &Layout) -> Vec<Change> {
    let mut by_role: BTreeMap<String, Option<Vec<String>>> = BTreeMap::new();
    for path in paths {
        let Some((place, rel)) = locate(path, layout) else { continue };
        for (id, prefix) in layout.roles_in(&place.key) {
            let dir = match layout.strip(&rel, prefix) {
                // in der Rolle: ihr Elternordner, relativ zur Rolle
                Some(rest) if !rest.is_empty() => layout.strip(parent(&rel), prefix).map(str::to_string),
                // der Ordner der Rolle selbst
                Some(_) => None,
                // ein Vorfahre des Rollenordners kam, ging oder zog um
                None if layout.strip(prefix, &rel).is_some() => None,
                None => continue,
            };
            let slot = by_role.entry(id.to_string()).or_insert_with(|| Some(Vec::new()));
            match (slot.as_mut(), dir) {
                (Some(list), Some(dir)) => {
                    if !list.contains(&dir) {
                        list.push(dir);
                    }
                    if list.len() > 32 {
                        *slot = None;
                    }
                }
                (Some(_), None) => *slot = None,
                (None, _) => {}
            }
        }
    }
    let mut out = Vec::new();
    for (root_id, dirs) in by_role {
        match dirs {
            None => out.push(Change { root_id, rel: None }),
            // jeder betroffene Ordner einzeln: die Seite liest je Ordner nur eine Ebene neu ein
            Some(mut dirs) => {
                dirs.sort();
                out.extend(dirs.into_iter().map(|rel| Change { root_id: root_id.clone(), rel: Some(rel) }));
            }
        }
    }
    out
}

/// Meldung des Wächters → Nachricht: Fehler und Überlauf werden zum Neu-Einlesen des Orts, nicht verworfen
#[cfg(desktop)]
pub fn forward(place: String, tx: Sender<Msg>) -> impl Fn(notify::Result<notify::Event>) + Send + 'static {
    move |event| match event {
        Err(_) => {
            let _ = tx.send(Msg::Rescan(place.clone()));
        }
        Ok(e) if e.need_rescan() => {
            let _ = tx.send(Msg::Rescan(place.clone()));
        }
        Ok(e) if matches!(e.kind, notify::EventKind::Access(_)) => {}
        Ok(e) => {
            for p in e.paths {
                let _ = tx.send(Msg::Path(p));
            }
        }
    }
}

/// Geänderte Ordner (relativ zum Ort) → Meldungen je Rolle (Ordner relativ zur Rolle)
pub fn changes_for_dirs(place: &str, dirs: &[String], layout: &Layout) -> Vec<Change> {
    let mut out = Vec::new();
    for (id, prefix) in layout.roles_in(place) {
        let mut rels: Vec<String> = dirs.iter().filter_map(|d| layout.strip(d, prefix).map(str::to_string)).collect();
        rels.sort();
        rels.dedup();
        if rels.len() > 32 {
            out.push(Change { root_id: id.to_string(), rel: None });
        } else {
            out.extend(rels.into_iter().map(|rel| Change { root_id: id.to_string(), rel: Some(rel) }));
        }
    }
    out
}

/// Ergebnis eines Schubs
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub changes: Vec<Change>,
    /// Orte mit verdächtig vielen Meldungen (möglicher stummer Überlauf): nachprüfen
    pub check: Vec<String>,
    /// Orte, die etwas gemeldet haben (Zeitpunkt für die Erkennung verpasster Änderungen)
    pub heard: Vec<String>,
    pub revalidate: bool,
    pub focus: bool,
}

/// Einen gesammelten Schub verarbeiten: Index je Ort nachführen, Orte mit Fehler/Überlauf neu einlesen
pub fn process(batch: &[Msg], layout: &Layout, index: &Arc<FileIndex>) -> Outcome {
    let mut out = Outcome::default();
    let paths: Vec<PathBuf> = batch.iter().filter_map(|m| if let Msg::Path(p) = m { Some(p.clone()) } else { None }).collect();
    let rescan: BTreeSet<&str> = batch.iter().filter_map(|m| if let Msg::Rescan(k) = m { Some(k.as_str()) } else { None }).collect();
    out.revalidate = batch.contains(&Msg::Revalidate);
    out.focus = batch.contains(&Msg::Focus);
    let mut per_place: HashMap<&str, usize> = HashMap::new();
    for p in &paths {
        if let Some((place, _)) = locate(p, layout) {
            *per_place.entry(place.key.as_str()).or_default() += 1;
        }
    }
    out.heard = per_place.keys().map(|k| (*k).to_string()).collect();
    // Ort meldet, sein Pfad ist aber kein Ordner mehr (umbenannt/verschoben, Wächter hängt am alten Handle): nachprüfen
    if per_place.keys().any(|k| layout.place(k).is_some_and(|p| !p.path.is_dir())) {
        out.revalidate = true;
    }
    out.check = per_place.iter().filter(|(k, n)| **n >= BURST && !rescan.contains(**k)).map(|(k, _)| (*k).to_string()).collect();
    // erst den Index nachführen (Ordner einzeln), dann die Seite benachrichtigen
    for (place, dirs) in dirs_for(&paths, layout) {
        if !rescan.contains(place.as_str()) {
            index.refresh_place(&place, dirs.as_deref());
        }
    }
    let mut changes: Vec<Change> = changes_for(&paths, layout).into_iter().filter(|c| !rescan.iter().any(|k| layout.role(&c.root_id).is_some_and(|r| r.place == *k))).collect();
    for place in &rescan {
        index.refresh_place(place, None);
        changes.extend(layout.roles_in(place).map(|(id, _)| Change { root_id: id.to_string(), rel: None }));
    }
    out.changes = changes;
    out
}

/// Änderungszeit eines Ordners (ms) wie in der Aufzählung
fn mtime_ms(path: &Path) -> Option<u64> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    t.duration_since(std::time::UNIX_EPOCH).ok().map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Ergebnis einer Nachprüfung
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    /// neu gelesene Ordner (relativ zum Ort)
    pub dirs: Vec<String>,
    /// Ordner, deren Änderung älter als `missed_after` ist (hätte der Wächter längst melden müssen)
    pub missed: usize,
    pub checked: usize,
}

/// Nachprüfung eines Orts ohne Wächter-Meldung: Änderungszeit jedes Ordners im Index gegen die Platte (parallel, nur
/// `stat`), geänderte Ordner neu lesen. Ein gelöschter Ordner zählt über seinen Elternordner.
pub fn sweep(index: &Arc<FileIndex>, place: &str, missed_after: Duration) -> Swept {
    let Some((base, stamps)) = index.dir_stamps(place) else { return Swept::default() };
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 8);
    let chunk = stamps.len().div_ceil(threads).max(1);
    let now = SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    let late = u64::try_from(missed_after.as_millis()).unwrap_or(u64::MAX);
    let found: Vec<(String, u64)> = std::thread::scope(|scope| {
        let handles: Vec<_> = stamps
            .chunks(chunk)
            .map(|part| {
                let base = &base;
                scope.spawn(move || part.iter().filter_map(|(rel, old)| mtime_ms(&base.join(rel)).filter(|ms| ms != old).map(|ms| (rel.clone(), ms))).collect::<Vec<_>>())
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    let missed = found.iter().filter(|(_, ms)| now.saturating_sub(*ms) > late).count();
    let dirs: Vec<String> = found.iter().map(|(rel, _)| rel.clone()).collect();
    if !dirs.is_empty() {
        index.refresh_place(place, Some(&dirs));
        index.set_dir_mtimes(place, &found);
    }
    Swept { dirs, missed, checked: stamps.len() }
}

/// Netzlaufwerk? Windows: UNC oder Laufwerk vom Typ „remote“; Linux: Dateisystem des Einhängepunkts
pub fn is_network(path: &Path) -> bool {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if s.starts_with(r"\\") {
            return true;
        }
        if let Some(drive) = s.get(..2).filter(|d| d.ends_with(':')) {
            use windows::core::PCWSTR;
            let root: Vec<u16> = format!("{drive}\\").encode_utf16().chain(Some(0)).collect();
            // SAFETY: nullterminierter UTF-16-Puffer, lebt bis nach dem Aufruf
            let kind = unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(PCWSTR(root.as_ptr())) };
            return kind == 4; // DRIVE_REMOTE
        }
        false
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_to_string("/proc/self/mountinfo").is_ok_and(|info| network_fs(&info, path))
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = path;
        false
    }
}

/// Linux: Liegt `path` auf einem Netz-/FUSE-Dateisystem laut `/proc/self/mountinfo` (längster Einhängepunkt)?
#[cfg(target_os = "linux")]
pub fn network_fs(mountinfo: &str, path: &Path) -> bool {
    let mut best: Option<(usize, &str)> = None;
    for line in mountinfo.lines() {
        let Some((left, right)) = line.split_once(" - ") else { continue };
        let Some(point) = left.split_whitespace().nth(4) else { continue };
        let point = point.replace("\\040", " ");
        let fstype = right.split_whitespace().next().unwrap_or("");
        if inside(path, Path::new(&point)) && best.is_none_or(|(len, _)| point.len() >= len) {
            best = Some((point.len(), fstype));
        }
    }
    best.is_some_and(|(_, t)| matches!(t, "nfs" | "nfs4" | "cifs" | "smb3" | "smbfs" | "davfs" | "9p" | "afs" | "ceph" | "glusterfs") || t.starts_with("fuse."))
}

/// Nächster vorhandener Elternordner
fn existing_ancestor(path: &Path) -> Option<PathBuf> {
    path.ancestors().skip(1).find(|p| p.is_dir()).map(Path::to_path_buf)
}

impl Watchers {
    /// Sammelt Ereignisse 300 ms lang und meldet sie gebündelt; Takt alle 15 s (fehlende Orte, Abfragen); eigener
    /// Thread für Nachprüfungen.
    pub fn start(&self, app: AppHandle) {
        let (tx, rx) = channel::<Msg>();
        *self.sender.lock().expect("watch poisoned") = Some(tx.clone());
        let (sweep_tx, sweep_rx) = channel::<String>();
        let tick = tx.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(15));
            if tick.send(Msg::Revalidate).is_err() {
                return;
            }
        });
        let sweeper = app.clone();
        std::thread::spawn(move || sweep_loop(&sweeper, &sweep_rx));
        std::thread::spawn(move || {
            loop {
                let Ok(first) = rx.recv() else { return };
                let mut batch = vec![first];
                loop {
                    match rx.recv_timeout(Duration::from_millis(300)) {
                        Ok(m) => batch.push(m),
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                use tauri::Manager;
                let watchers = app.state::<Watchers>();
                let index = app.state::<Arc<FileIndex>>();
                let layout = Arc::clone(&watchers.layout.lock().expect("watch poisoned"));
                let out = process(&batch, &layout, &index);
                let mut changes = out.changes;
                let mut due: Vec<String> = out.check;
                if out.revalidate {
                    for place in watchers.revalidate() {
                        // weggefallener Ort (#357): nichts von der Platte zu lesen, die Seite liest ihn und merkt „fehlt“
                        if layout.place(&place).is_some_and(|p| p.path.is_dir()) {
                            index.refresh_place(&place, None);
                        }
                        changes.extend(layout.roles_in(&place).map(|(id, _)| Change { root_id: id.to_string(), rel: None }));
                    }
                }
                {
                    let now = Instant::now();
                    let mut health = watchers.health.lock().expect("watch poisoned");
                    for k in &out.heard {
                        health.entry(k.clone()).or_default().last_event = Some(now);
                    }
                    for (key, h) in health.iter() {
                        let since = |t: Option<Instant>, d: Duration| t.is_none_or(|t| now.duration_since(t) >= d);
                        let watched_long = h.watched_since.is_some_and(|t| now.duration_since(t) >= NETWORK_FIRST_CHECK);
                        let wanted = (h.polling && since(h.last_sweep, POLL_EVERY))
                            || (h.network && watched_long && since(h.last_sweep, NETWORK_CHECK_EVERY))
                            || (out.focus && since(h.last_sweep, FOCUS_CHECK_MIN));
                        if wanted {
                            due.push(key.clone());
                        }
                    }
                }
                // Nachprüfung im eigenen Thread (blockiert nie das Sammeln), je Ort höchstens einmal in der Schlange
                for place in due {
                    if watchers.queued.lock().expect("watch poisoned").insert(place.clone()) {
                        watchers.health.lock().expect("watch poisoned").entry(place.clone()).or_default().last_sweep = Some(Instant::now());
                        let _ = sweep_tx.send(place);
                    }
                }
                if !changes.is_empty() {
                    let _ = app.emit("files-changed", changes);
                }
            }
        });
    }

    /// Fenster zurückgeholt: Orte nachprüfen (je Ort höchstens alle zwei Minuten)
    pub fn focus(&self) {
        if let Some(tx) = self.sender.lock().expect("watch poisoned").as_ref() {
            let _ = tx.send(Msg::Focus);
        }
    }

    /// Überwacht genau die Orte dieser Rollen: einer je Ort, solange eine Rolle darauf zeigt; fehlende über ihren
    /// Elternordner; nicht beobachtbare werden abgefragt
    pub fn set(&self, layout: Arc<Layout>) {
        *self.layout.lock().expect("watch poisoned") = Arc::clone(&layout);
        {
            let mut health = self.health.lock().expect("watch poisoned");
            health.retain(|k, _| layout.place(k).is_some());
            for p in layout.places() {
                health.entry(p.key.clone()).or_insert_with(|| Health { network: is_network(&p.path), ..Health::default() });
            }
        }
        #[cfg(desktop)]
        {
            let mut active = self.active.lock().expect("watch poisoned");
            active.retain(|key, (path, _)| layout.place(key).is_some_and(|p| p.path == *path));
            self.pending.lock().expect("watch poisoned").retain(|key, _| layout.place(key).is_some_and(|p| !active.contains_key(&p.key)));
        }
        let _ = self.revalidate();
    }

    /// Fehlende Wächter aufsetzen: Orte, die es jetzt gibt (liefert sie: neu einlesen), sonst Elternordner beobachten.
    /// Beobachtete Orte, deren Pfad kein Ordner mehr ist (umbenannt, verschoben, gelöscht – #357): Wächter beenden,
    /// Elternordner beobachten, ebenfalls liefern (neu einlesen: die Seite merkt „fehlt“).
    pub fn revalidate(&self) -> Vec<String> {
        let mut appeared = Vec::new();
        #[cfg(desktop)]
        {
            use notify::{RecursiveMode, Watcher};
            let Some(tx) = self.sender.lock().expect("watch poisoned").clone() else { return appeared };
            let layout = Arc::clone(&self.layout.lock().expect("watch poisoned"));
            let mut active = self.active.lock().expect("watch poisoned");
            let mut pending = self.pending.lock().expect("watch poisoned");
            let mut health = self.health.lock().expect("watch poisoned");
            let mut vanished = 0usize;
            for place in layout.places() {
                if active.contains_key(&place.key) {
                    if place.path.is_dir() {
                        continue;
                    }
                    // der Wächter folgt dem umbenannten Ordner und meldet nie „weg“: beenden, wie einen fehlenden Ort führen
                    active.remove(&place.key);
                    let h = health.entry(place.key.clone()).or_default();
                    h.watched_since = None;
                    appeared.push(place.key.clone());
                    vanished += place.roles.len();
                }
                let h = health.entry(place.key.clone()).or_default();
                if place.path.is_dir() {
                    let was_missing = pending.remove(&place.key).is_some();
                    if was_missing {
                        appeared.push(place.key.clone());
                    }
                    if h.retry_after.is_some_and(|t| Instant::now() < t) {
                        continue;
                    }
                    let watched = notify::recommended_watcher(forward(place.key.clone(), tx.clone())).ok().and_then(|mut w| w.watch(&place.path, RecursiveMode::Recursive).ok().map(|()| w));
                    match watched {
                        Some(w) => {
                            active.insert(place.key.clone(), (place.path.clone(), w));
                            h.watched_since = Some(Instant::now());
                            h.retry_after = None;
                        }
                        // nicht beobachtbar (z. B. WebDAV): abfragen, später erneut versuchen
                        None => {
                            h.polling = true;
                            h.retry_after = Some(Instant::now() + WATCH_RETRY);
                        }
                    }
                    continue;
                }
                // fehlt noch: nächsten vorhandenen Elternordner beobachten (nicht rekursiv), bei Änderung nachprüfen
                let Some(anchor) = existing_ancestor(&place.path) else { continue };
                if pending.get(&place.key).is_some_and(|(a, _)| *a == anchor) {
                    continue;
                }
                let tx = tx.clone();
                let watcher = notify::recommended_watcher(move |e: notify::Result<notify::Event>| {
                    if e.is_ok_and(|e| !matches!(e.kind, notify::EventKind::Access(_))) {
                        let _ = tx.send(Msg::Revalidate);
                    }
                });
                if let Ok(mut w) = watcher {
                    if w.watch(&anchor, RecursiveMode::NonRecursive).is_ok() {
                        pending.insert(place.key.clone(), (anchor, w));
                    }
                }
            }
            if vanished > 0 {
                // ohne Pfade und Namen
                crate::applog::write("warn", &format!("[ablage] beobachteter Ordner nicht mehr da (umbenannt, verschoben oder gelöscht): Wächter beendet, {vanished} Ablagen neu einlesen"));
            }
        }
        appeared
    }

    /// Eigene Wächter **in bzw. auf** einem Ordner, der gleich umbenannt bzw. verschoben wird, beenden (#381). Unter
    /// Windows verweigert NTFS das Umbenennen eines Ordners, solange darin ein Griff offen ist; ein Wächter (notify,
    /// ReadDirectoryChangesW) auf einem Unterordner – eigener Ort bzw. Elternordner eines noch fehlenden Orts – wäre so
    /// ein Griff. Der Wächter eines umfassenden Orts (Hauptablage) sitzt nur am Elternordner mit `FILE_SHARE_DELETE` und
    /// blockiert nicht; er bleibt. Danach setzt [`Watchers::set`] bzw. [`Watchers::revalidate`] alles wieder auf.
    /// Liefert die Anzahl beendeter Wächter.
    pub fn release_under(&self, dir: &Path) -> usize {
        #[cfg(desktop)]
        {
            let mut active = self.active.lock().expect("watch poisoned");
            let mut pending = self.pending.lock().expect("watch poisoned");
            let before = active.len() + pending.len();
            active.retain(|_, (path, _)| !inside(path, dir));
            pending.retain(|_, (anchor, _)| !inside(anchor, dir));
            let released = before - active.len() - pending.len();
            if released > 0 {
                let mut health = self.health.lock().expect("watch poisoned");
                for h in health.values_mut() {
                    // beim Neu-Aufsetzen sofort wieder versuchen
                    h.retry_after = None;
                }
            }
            released
        }
        #[cfg(not(desktop))]
        {
            let _ = dir;
            0
        }
    }

    /// Nachprüfung hat Änderungen gefunden, die der Wächter längst hätte melden müssen: Ort abfragen, Wächter neu
    /// aufsetzen (er kann still ausgefallen sein, z. B. Netzabbruch)
    pub fn distrust(&self, place: &str) {
        if let Some(h) = self.health.lock().expect("watch poisoned").get_mut(place) {
            h.polling = true;
        }
        #[cfg(desktop)]
        self.active.lock().expect("watch poisoned").remove(place);
        let _ = self.revalidate();
    }

    #[cfg(test)]
    pub fn health(&self, place: &str) -> Option<Health> {
        self.health.lock().expect("watch poisoned").get(place).cloned()
    }

    /// Läuft für diesen Ort ein Wächter, dem zu trauen ist? (Nur dann bleibt der Index von selbst aktuell und
    /// `files_scan` darf ihn nehmen.)
    pub fn watching(&self, place: &str) -> bool {
        if self.health.lock().expect("watch poisoned").get(place).is_some_and(|h| h.polling) {
            return false;
        }
        #[cfg(desktop)]
        {
            self.active.lock().expect("watch poisoned").contains_key(place)
        }
        #[cfg(not(desktop))]
        {
            let _ = place;
            false
        }
    }

    /// Anzahl laufender Wächter (Tests)
    #[cfg(all(desktop, test))]
    pub fn count(&self) -> usize {
        self.active.lock().expect("watch poisoned").len()
    }

    /// Anzahl beobachteter Elternordner noch fehlender Orte (Tests)
    #[cfg(all(desktop, test))]
    pub fn pending_count(&self) -> usize {
        self.pending.lock().expect("watch poisoned").len()
    }
}

/// Nachprüf-Thread: Orte der Reihe nach prüfen, Änderungen melden; verpasste Änderungen → Ort abfragen
fn sweep_loop(app: &AppHandle, rx: &Receiver<String>) {
    use tauri::Manager;
    while let Ok(place) = rx.recv() {
        let watchers = app.state::<Watchers>();
        let index = app.state::<Arc<FileIndex>>();
        let swept = sweep(&index, &place, Duration::from_secs(10));
        watchers.health.lock().expect("watch poisoned").entry(place.clone()).or_default().last_sweep = Some(Instant::now());
        watchers.queued.lock().expect("watch poisoned").remove(&place);
        if swept.dirs.is_empty() {
            continue;
        }
        if swept.missed > 0 {
            watchers.distrust(&place);
        }
        let layout = Arc::clone(&watchers.layout.lock().expect("watch poisoned"));
        let changes = changes_for_dirs(&place, &swept.dirs, &layout);
        if !changes.is_empty() {
            let _ = app.emit("files-changed", changes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::places::Style;
    use std::path::Path;

    fn layout(roles: &[(&str, PathBuf)]) -> Layout {
        let list: Vec<(String, PathBuf)> = roles.iter().map(|(id, p)| ((*id).to_string(), p.clone())).collect();
        Layout::with(&list, &|p: &Path| p.to_path_buf(), Style::HOST)
    }

    #[test]
    fn groups_changes_by_place_and_fans_out_to_every_role() {
        let base = if cfg!(windows) { PathBuf::from(r"C:\A") } else { PathBuf::from("/a") };
        let p1 = base.join("Projekte").join("P1");
        let l = layout(&[("p1", p1.clone()), ("lib", base.join("Projekte"))]);
        assert_eq!(l.places().len(), 1, "Projektordner liegt in der Ablage: ein Ort");
        let changes = changes_for(
            &[p1.join("01").join("x.pdf"), p1.join("01").join("y.pdf"), p1.join("01").join("Sub").join("z"), p1.join("~$lock.docx"), base.join("Projekte").join("Neu"), base.join("anders")],
            &l,
        );
        assert_eq!(
            changes,
            vec![
                Change { root_id: "lib".into(), rel: Some(String::new()) },
                Change { root_id: "lib".into(), rel: Some("P1/01".into()) },
                Change { root_id: "lib".into(), rel: Some("P1/01/Sub".into()) },
                Change { root_id: "p1".into(), rel: Some("01".into()) },
                Change { root_id: "p1".into(), rel: Some("01/Sub".into()) },
            ],
            "die Unternehmensansicht erfährt Änderungen im Projektordner auch"
        );
        assert_eq!(
            changes_for(std::slice::from_ref(&p1), &l),
            vec![Change { root_id: "lib".into(), rel: Some(String::new()) }, Change { root_id: "p1".into(), rel: None }],
            "der Projektordner selbst → Projekt ganz, Ablage nur die oberste Ebene"
        );
        let place = l.places()[0].key.clone();
        let dirs = dirs_for(&[p1.join("01").join("x.pdf"), p1.join("01").join("Sub").join("z"), base.join("Projekte").join("Neu")], &l);
        assert_eq!(dirs.len(), 1, "der Index wird je Ort einmal nachgeführt");
        assert_eq!(dirs.get(&place), Some(&Some(vec![String::new(), "P1/01".to_string(), "P1/01/Sub".to_string()])));
        assert_eq!(dirs_for(&[base.join("Projekte")], &l).get(&place), Some(&None));
    }

    #[test]
    fn separate_places_stay_separate() {
        let base = if cfg!(windows) { PathBuf::from(r"C:\A") } else { PathBuf::from("/a") };
        let l = layout(&[("p1", base.join("P1")), ("p10", base.join("P10"))]);
        assert_eq!(l.places().len(), 2);
        let changes = changes_for(&[base.join("P10").join("x")], &l);
        assert_eq!(changes, vec![Change { root_id: "p10".into(), rel: Some(String::new()) }], "P1 ist kein Präfix von P10");
    }

    /// Wächter zählen: gleiche/verschachtelte Rollen teilen einen; fällt die äußere weg, bekommt jede innere ihren
    #[cfg(desktop)]
    #[test]
    fn one_watcher_per_place() {
        let dir = std::env::temp_dir().join(format!("bergwork-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for p in ["Projekte/P1", "Projekte/P2", "Projekte/P3", "Privat"] {
            std::fs::create_dir_all(dir.join(p)).unwrap();
        }
        let w = Watchers::default();
        *w.sender.lock().unwrap() = Some(channel().0);
        let roles = |ids: &[(&str, &str)]| Arc::new(Layout::of(&ids.iter().map(|(id, p)| ((*id).to_string(), dir.join(p))).collect::<Vec<_>>()));
        let all = [("company", "Projekte"), ("main", "Projekte/"), ("p1", "Projekte/P1"), ("p2", "Projekte/P2"), ("p3", "Projekte/P3"), ("personal", "Privat")];
        w.set(roles(&all));
        assert_eq!(w.count(), 2, "Ablage samt drei Projekten und zweiter Rolle auf demselben Ordner: ein Wächter; Privat: einer");
        w.set(roles(&all[2..]));
        assert_eq!(w.count(), 4, "Unternehmensablage entfernt: jedes Projekt bekommt seinen Wächter");
        w.set(roles(&all[3..]));
        assert_eq!(w.count(), 3);
        w.set(roles(&[]));
        assert_eq!(w.count(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn index_for(roles: &[(&str, PathBuf)]) -> (Arc<FileIndex>, Arc<Layout>) {
        let list: Vec<(String, PathBuf)> = roles.iter().map(|(id, p)| ((*id).to_string(), p.clone())).collect();
        let layout = Arc::new(Layout::of(&list));
        let index = Arc::new(FileIndex::new(None));
        index.set_layout(Arc::clone(&layout), false);
        (index, layout)
    }

    fn wait_until(what: &str, mut ok: impl FnMut() -> bool) {
        let start = Instant::now();
        while !ok() {
            assert!(start.elapsed() < Duration::from_secs(10), "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Fehler und Überlauf des Wächters werden nicht verworfen, sondern zum Neu-Einlesen des Orts
    #[cfg(desktop)]
    #[test]
    fn errors_and_overflow_become_rescans() {
        let (tx, rx) = channel();
        let f = forward("ort".into(), tx);
        f(Err(notify::Error::generic("Netz weg")));
        f(Ok(notify::Event::new(notify::EventKind::Other).set_flag(notify::event::Flag::Rescan)));
        f(Ok(notify::Event::new(notify::EventKind::Access(notify::event::AccessKind::Read)).add_path(PathBuf::from("/a/x"))));
        f(Ok(notify::Event::new(notify::EventKind::Create(notify::event::CreateKind::File)).add_path(PathBuf::from("/a/y"))));
        let got: Vec<Msg> = rx.try_iter().collect();
        assert_eq!(got, vec![Msg::Rescan("ort".into()), Msg::Rescan("ort".into()), Msg::Path(PathBuf::from("/a/y"))]);
    }

    /// Überlauf: still angelegte Dateien kommen nach dem Neu-Einlesen in den Index, jede Rolle des Orts liest ganz neu
    #[test]
    fn overflow_rescans_the_place_and_tells_every_role() {
        let dir = temp("overflow");
        std::fs::create_dir_all(dir.join("P1/01")).unwrap();
        let (index, layout) = index_for(&[("company", dir.clone()), ("p1", dir.join("P1"))]);
        let place = layout.places()[0].key.clone();
        for i in 0..200 {
            std::fs::write(dir.join(format!("P1/01/flut {i}.txt")), "x").unwrap();
        }
        assert!(index.stat("p1", "01/flut 199.txt").is_none(), "Wächter hat nichts gemeldet");
        let out = process(&[Msg::Rescan(place.clone())], &layout, &index);
        assert_eq!(out.changes, vec![Change { root_id: "company".into(), rel: None }, Change { root_id: "p1".into(), rel: None }]);
        wait_until("Neu-Einlesen fertig", || index.stat("p1", "01/flut 199.txt").is_some());
        // viele Meldungen eines Orts in einem Schub (Windows meldet Überlauf nicht): nachprüfen
        let flood: Vec<Msg> = (0..BURST).map(|i| Msg::Path(dir.join(format!("P1/01/flut {}.txt", i % 200)))).collect();
        assert_eq!(process(&flood, &layout, &index).check, vec![place]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Nachprüfung ohne Wächter: nur `stat` je Ordner, geänderte Ordner neu gelesen, danach ruhig
    #[test]
    fn sweep_finds_unreported_changes_by_folder_mtime() {
        let dir = temp("sweep");
        for p in ["a/b", "x"] {
            std::fs::create_dir_all(dir.join(p)).unwrap();
        }
        let (index, layout) = index_for(&[("company", dir.clone()), ("pa", dir.join("a"))]);
        let place = layout.places()[0].key.clone();
        assert!(sweep(&index, &place, Duration::from_secs(3600)).dirs.contains(&String::new()), "Ort selbst beim ersten Mal (Zeit noch unbekannt)");
        assert_eq!(sweep(&index, &place, Duration::from_secs(3600)).dirs, Vec::<String>::new(), "unverändert: nichts");
        std::thread::sleep(Duration::from_millis(30));
        std::fs::write(dir.join("a/b/neu.pdf"), "x").unwrap();
        std::fs::create_dir_all(dir.join("c")).unwrap();
        std::fs::write(dir.join("c/drin.txt"), "x").unwrap();
        let swept = sweep(&index, &place, Duration::from_secs(3600));
        let mut dirs = swept.dirs.clone();
        dirs.sort();
        assert_eq!(dirs, vec![String::new(), "a/b".to_string()]);
        assert_eq!(swept.missed, 0, "eben erst geändert: kein Zeichen für einen ausgefallenen Wächter");
        assert!(swept.checked >= 4);
        assert!(index.stat("pa", "b/neu.pdf").is_some());
        assert!(index.stat("company", "c/drin.txt").is_some(), "neuer Ordner ganz eingelesen");
        assert_eq!(sweep(&index, &place, Duration::from_secs(3600)).dirs, Vec::<String>::new());
        assert_eq!(changes_for_dirs(&place, &["a/b".into(), String::new()], &layout), vec![
            Change { root_id: "company".into(), rel: Some(String::new()) },
            Change { root_id: "company".into(), rel: Some("a/b".into()) },
            Change { root_id: "pa".into(), rel: Some("b".into()) },
        ]);
        std::thread::sleep(Duration::from_millis(30));
        std::fs::write(dir.join("x/spaet.txt"), "x").unwrap();
        std::thread::sleep(Duration::from_millis(10));
        assert_eq!(sweep(&index, &place, Duration::ZERO).missed, 1, "ältere Änderung: der Wächter hat sie verpasst");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// nur Linux: liest `/proc/self/mountinfo` mit Unix-Pfaden (#383: unter Windows sind sie nicht absolut)
    #[cfg(target_os = "linux")]
    #[test]
    fn recognizes_network_filesystems() {
        let info = "22 1 0:21 / / rw - btrfs /dev/x rw\n\
                    40 22 0:40 / /mnt/nas rw - cifs //nas/ablage rw\n\
                    41 22 0:41 / /mnt/dav\\040box rw - fuse.davfs2 http://x rw\n\
                    42 40 0:42 / /mnt/nas/lokal rw - ext4 /dev/y rw";
        assert!(network_fs(info, Path::new("/mnt/nas/Projekte")));
        assert!(network_fs(info, Path::new("/mnt/dav box/a")));
        assert!(!network_fs(info, Path::new("/mnt/nas/lokal/a")), "längster Einhängepunkt zählt");
        assert!(!network_fs(info, Path::new("/home/usr")));
    }

    /// Ordner, die es beim Anmelden noch nicht gibt: Elternordner beobachten, sobald da beobachten und einlesen –
    /// auch über mehrere fehlende Ebenen
    #[cfg(desktop)]
    #[test]
    fn missing_places_are_watched_once_they_exist() {
        let dir = temp("missing");
        let w = Watchers::default();
        let (tx, rx) = channel();
        *w.sender.lock().unwrap() = Some(tx);
        let roles = vec![("neu".to_string(), dir.join("Projekte/26-099 Neu")), ("tief".to_string(), dir.join("A/B/C"))];
        std::fs::create_dir_all(dir.join("Projekte")).unwrap();
        w.set(Arc::new(Layout::of(&roles)));
        assert_eq!((w.count(), w.pending_count()), (0, 2));
        std::fs::create_dir_all(dir.join("Projekte/26-099 Neu")).unwrap();
        wait_until("Elternordner meldet", || rx.try_iter().any(|m| m == Msg::Revalidate));
        let appeared = w.revalidate();
        assert_eq!(appeared.len(), 1);
        assert_eq!((w.count(), w.pending_count()), (1, 1));
        // zwei Ebenen fehlen: erst A entsteht (Elternordner wandert mit), dann B/C
        std::fs::create_dir_all(dir.join("A")).unwrap();
        wait_until("A gemeldet", || rx.try_iter().any(|m| m == Msg::Revalidate));
        assert!(w.revalidate().is_empty());
        std::fs::create_dir_all(dir.join("A/B/C")).unwrap();
        wait_until("B gemeldet", || rx.try_iter().any(|m| m == Msg::Revalidate));
        let _ = w.revalidate();
        // B entsteht als Ganzes: der Takt prüft nach, auch wenn keine Meldung mehr kommt
        let _ = w.revalidate();
        assert_eq!((w.count(), w.pending_count()), (2, 0));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #357: Ordner des Orts umbenannt (IT benennt den Sync-Ordner um bzw. verschiebt ihn). Der Wächter folgt dem Handle
    /// und meldet Pfade unter dem alten Namen, nie „weg“. Der Takt (bzw. die nächste Meldung) erkennt es: Wächter beendet,
    /// Ort gemeldet (neu einlesen), Elternordner beobachtet; nichts am alten Pfad angelegt. Kommt er zurück: wieder beobachtet.
    #[cfg(desktop)]
    #[test]
    fn renamed_place_is_noticed_and_rewatched() {
        let dir = temp("renamed");
        std::fs::create_dir_all(dir.join("Firma - Dokumente/P1")).unwrap();
        let w = Watchers::default();
        *w.sender.lock().unwrap() = Some(channel().0);
        let layout = Arc::new(Layout::of(&[("company".to_string(), dir.join("Firma - Dokumente")), ("p1".to_string(), dir.join("Firma - Dokumente/P1"))]));
        let key = layout.places()[0].key.clone();
        w.set(Arc::clone(&layout));
        assert!(w.watching(&key));
        assert!(w.revalidate().is_empty(), "alles da: nichts neu einzulesen");
        std::fs::rename(dir.join("Firma - Dokumente"), dir.join("Firma - Dokumente (alt)")).unwrap();
        assert_eq!(w.revalidate(), vec![key.clone()], "umbenannt: der Takt meldet den Ort (neu einlesen)");
        assert!(!w.watching(&key), "kein Wächter am alten Handle");
        assert_eq!((w.count(), w.pending_count()), (0, 1), "Elternordner beobachtet");
        assert!(!dir.join("Firma - Dokumente").exists(), "nichts am alten Pfad angelegt");
        assert!(w.revalidate().is_empty(), "einmal gemeldet");
        // Meldung unter dem alten Namen (so liefert sie der Wächter am Handle): löst die Nachprüfung aus
        let (index, _) = index_for(&[("company", dir.join("Firma - Dokumente"))]);
        let out = process(&[Msg::Path(dir.join("Firma - Dokumente/P1/neu.pdf"))], &layout, &index);
        assert!(out.revalidate, "Meldung aus einem Ort ohne Ordner: Nachprüfung");
        std::fs::rename(dir.join("Firma - Dokumente (alt)"), dir.join("Firma - Dokumente")).unwrap();
        assert_eq!(w.revalidate(), vec![key.clone()], "zurück: wieder beobachtet und neu eingelesen");
        assert!(w.watching(&key));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #381: Vor dem Umbenennen eines Ordners werden eigene Wächter darin (eigener Ort im Ordner, Elternordner eines noch
    /// fehlenden Orts im Ordner, der Ort des Ordners selbst) beendet; der Wächter des umfassenden Orts bleibt. Danach
    /// setzt `set` sie am neuen Ort wieder auf.
    #[cfg(desktop)]
    #[test]
    fn release_under_frees_own_watchers_inside_a_folder() {
        let dir = temp("release");
        std::fs::create_dir_all(dir.join("Projekte/P1/Pläne")).unwrap();
        std::fs::create_dir_all(dir.join("Privat")).unwrap();
        let w = Watchers::default();
        *w.sender.lock().unwrap() = Some(channel().0);
        // Unterordner von P1 als eigener Ort (Datei-Auslöser), ein noch fehlender Ort in P1, Privat daneben
        let roles = vec![
            ("p1-plaene".to_string(), dir.join("Projekte/P1/Pläne")),
            ("p1-fehlt".to_string(), dir.join("Projekte/P1/Eingang/Neu")),
            ("personal".to_string(), dir.join("Privat")),
        ];
        w.set(Arc::new(Layout::of(&roles)));
        assert_eq!((w.count(), w.pending_count()), (2, 1), "zwei Orte beobachtet, Elternordner P1 für den fehlenden");
        assert_eq!(w.release_under(&dir.join("Projekte/P1")), 2, "Wächter im Unterordner und am Elternordner P1 beendet");
        assert_eq!((w.count(), w.pending_count()), (1, 0), "Privat bleibt");
        std::fs::rename(dir.join("Projekte/P1"), dir.join("Projekte/P1 neu")).unwrap();
        let moved = vec![
            ("p1-plaene".to_string(), dir.join("Projekte/P1 neu/Pläne")),
            ("p1-fehlt".to_string(), dir.join("Projekte/P1 neu/Eingang/Neu")),
            ("personal".to_string(), dir.join("Privat")),
        ];
        w.set(Arc::new(Layout::of(&moved)));
        assert_eq!((w.count(), w.pending_count()), (2, 1), "am neuen Ort wieder aufgesetzt");
        // umfassender Ort (Hauptablage mit dem Projektordner darin): bleibt, er sitzt am Elternordner
        let company = vec![("company".to_string(), dir.join("Projekte")), ("p1".to_string(), dir.join("Projekte/P1 neu"))];
        w.set(Arc::new(Layout::of(&company)));
        assert_eq!(w.count(), 1);
        assert_eq!(w.release_under(&dir.join("Projekte/P1 neu")), 0, "Wächter der Hauptablage bleibt");
        assert_eq!(w.count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #381 auf der echten Platte: Wächter auf einem Unterordner, dann den Ordner darüber umbenennen. Unter Windows
    /// (NTFS) zeigt der erste Versuch, ob ein offener Wächter-Griff darin das Umbenennen blockiert (nur ausgegeben, die
    /// Windows-Abnahme liest es: `cargo test --lib watch:: -- --nocapture`); nach `release_under` muss es überall gehen.
    #[cfg(desktop)]
    #[test]
    fn folder_renames_after_own_watchers_inside_are_released() {
        let dir = temp("release-rename");
        std::fs::create_dir_all(dir.join("P1/Sub")).unwrap();
        std::fs::write(dir.join("P1/Sub/plan.txt"), "x").unwrap();
        let w = Watchers::default();
        *w.sender.lock().unwrap() = Some(channel().0);
        w.set(Arc::new(Layout::of(&[("sub".to_string(), dir.join("P1/Sub"))])));
        assert_eq!(w.count(), 1);
        match std::fs::rename(dir.join("P1"), dir.join("P1 neu")) {
            Ok(()) => {
                eprintln!("#381 Befund: Umbenennen mit Wächter im Unterordner ging (Wächter blockiert nicht)");
                std::fs::rename(dir.join("P1 neu"), dir.join("P1")).unwrap();
            }
            Err(e) => eprintln!("#381 Befund: Umbenennen mit Wächter im Unterordner blockiert (os error {:?})", e.raw_os_error()),
        }
        assert_eq!(w.release_under(&dir.join("P1")), 1);
        // #383: Windows schließt den Griff des beendeten Wächters verzögert (1 von 4 Läufen Code 5 direkt danach) – wie
        // die App (`files_apply`, `Patience`) bei Code 5/32/33 wiederholen, hier bis 1 s
        let patience = crate::locks::Patience::new(Duration::from_secs(1));
        patience.retry(crate::locks::is_locked, || std::fs::rename(dir.join("P1"), dir.join("P1 neu"))).expect("nach dem Freigeben lässt sich der Ordner umbenennen");
        eprintln!("#383 Befund: nach dem Freigeben umbenannt, {} Wiederholungen", patience.retried());
        assert!(dir.join("P1 neu/Sub/plan.txt").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Verpasste Änderungen: Ort wird abgefragt, Einlesen nicht mehr aus dem Index, Wächter neu aufgesetzt
    #[cfg(desktop)]
    #[test]
    fn distrusted_place_is_polled_and_rewatched() {
        let dir = temp("distrust");
        let w = Watchers::default();
        *w.sender.lock().unwrap() = Some(channel().0);
        let layout = Arc::new(Layout::of(&[("company".to_string(), dir.clone())]));
        let key = layout.places()[0].key.clone();
        w.set(layout);
        assert!(w.watching(&key));
        w.distrust(&key);
        assert!(!w.watching(&key), "abgefragt: files_scan liest von der Platte");
        assert!(w.health(&key).unwrap().polling);
        assert_eq!(w.count(), 1, "Wächter neu aufgesetzt");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

