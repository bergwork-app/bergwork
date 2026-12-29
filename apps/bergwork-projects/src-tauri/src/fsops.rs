//! Echtes Dateisystem für die Ablage: Ordner einlesen, Operationen ausführen (anlegen, verschieben, kopieren,
//! Papierkorb, wiederherstellen), Dateien lesen und atomar schreiben.
//!
//! Die Seite darf nur innerhalb der Ablage-Wurzeln arbeiten, die sie mit `files_set_roots` angemeldet hat
//! (Projektordner, persönliche und Unternehmensablage). Pfade mit `..` werden abgewiesen.

use crate::i18n::tr;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------- Wurzeln

#[derive(Default)]
pub struct Roots {
    inner: Mutex<HashMap<String, PathBuf>>,
    /// Nur beim Öffnen gelesen (Laufwerke unter „Dieser PC“): erlaubt, aber ohne Ort, Index und Wächter
    browse: Mutex<std::collections::HashSet<String>>,
    /// Eingetragen, aber keine Rolle (Ordner der Hauptablage): nur „da oder nicht“ ([`folder_state`], #398) – kein Lesen,
    /// kein Schreiben
    state_only: Mutex<Vec<PathBuf>>,
    /// Orte der Rollen (einmal je Anmeldung bestimmt, siehe [`crate::places`])
    layout: Mutex<std::sync::Arc<crate::places::Layout>>,
}

impl Roots {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn set(&self, roots: HashMap<String, PathBuf>) {
        self.set_with(roots, std::collections::HashSet::new());
    }

    /// `browse`: Rollen, die nur beim Öffnen gelesen werden (Laufwerke außerhalb der Ablagen). Sie bekommen keinen Ort im
    /// Register – kein Index, kein Volltext, kein Dateiwächter – und schlucken keine Ablage, die auf ihnen liegt (C:\
    /// enthält den OneDrive-Ordner: der bleibt sein eigener Ort).
    pub fn set_with(&self, roots: HashMap<String, PathBuf>, browse: std::collections::HashSet<String>) {
        let list: Vec<(String, PathBuf)> = roots.iter().filter(|(k, _)| !browse.contains(*k)).map(|(k, v)| (k.clone(), v.clone())).collect();
        let layout = std::sync::Arc::new(crate::places::Layout::of(&list));
        *self.inner.lock().expect("roots poisoned") = roots;
        *self.browse.lock().expect("roots poisoned") = browse;
        *self.layout.lock().expect("roots poisoned") = layout;
    }

    /// Eingetragene Ordner ohne Rolle, von denen nur der Stand gefragt werden darf
    pub fn set_state_only(&self, paths: Vec<PathBuf>) {
        *self.state_only.lock().expect("roots poisoned") = paths;
    }

    /// Darf der Stand dieses Ordners gefragt werden? Nur genau eingetragene Ordner, nichts darin oder darüber
    pub fn is_entered(&self, path: &Path) -> bool {
        let same = |p: &PathBuf| inside(path, p) && inside(p, path);
        self.inner.lock().expect("roots poisoned").values().any(same) || self.state_only.lock().expect("roots poisoned").iter().any(same)
    }

    /// Nur-beim-Öffnen-Rolle, die genau mit diesem Pfad angemeldet ist?
    pub fn is_browse(&self, path: &Path) -> bool {
        let browse = self.browse.lock().expect("roots poisoned");
        self.inner.lock().expect("roots poisoned").iter().any(|(id, p)| p.as_path() == path && browse.contains(id))
    }

    /// Rolle, die genau mit diesem Pfad angemeldet ist
    pub fn role_of(&self, path: &Path) -> Option<String> {
        self.inner.lock().expect("roots poisoned").iter().find(|(_, p)| p.as_path() == path).map(|(id, _)| id.clone())
    }

    /// Orte der angemeldeten Rollen: Index und Dateiwächter arbeiten je Ort
    pub fn layout(&self) -> std::sync::Arc<crate::places::Layout> {
        std::sync::Arc::clone(&self.layout.lock().expect("roots poisoned"))
    }

    /// Liegt `path` in (oder ist) einer angemeldeten Wurzel?
    pub fn contains(&self, path: &Path) -> bool {
        self.inner.lock().expect("roots poisoned").values().any(|root| inside(path, root))
    }

    /// Ist `path` eine angemeldete Wurzel oder enthält es eine? (nie in den Papierkorb, 23.11.2026)
    pub fn holds_root(&self, path: &Path) -> bool {
        self.inner.lock().expect("roots poisoned").values().any(|root| inside(root, path))
    }

    /// Darf `path` nicht verschoben werden? Ein Sync-Ordner bzw. etwas, das einen enthält; etwas, das eine andere
    /// Ablage enthält (Bibliothekswurzel und Hauptablage mit Projektordnern darin, 0.1.20); die Unternehmens- bzw.
    /// persönliche Ablage selbst. Ein einzelner Projektordner bleibt verschiebbar.
    pub fn move_blocked(&self, path: &Path) -> bool {
        let inner = self.inner.lock().expect("roots poisoned");
        inner.iter().any(|(id, root)| inside(root, path) && (root.as_path() != path || id == "root:company" || id.starts_with("root:personal")))
    }

    /// Bereich fürs Protokoll: ID der innersten Wurzel, in der `path` liegt (keine Namen)
    fn area_of(&self, path: &Path) -> String {
        let inner = self.inner.lock().expect("roots poisoned");
        inner.iter().filter(|(_, root)| inside(path, root)).max_by_key(|(_, root)| root.components().count()).map_or_else(|| "?".into(), |(id, _)| id.clone())
    }

    /// Fehlt der Ordner der engsten Ablage, in der `path` liegt, entsteht darin nichts (#334, Rückmeldung 17.12.2026): sonst holte
    /// `create_dir_all` eine Ablage zurück, die der OneDrive-Client woandershin gelegt bzw. aus der Synchronisierung
    /// genommen hat – Ordner und Dateien lägen dann außerhalb jeder Synchronisierung. Fehler [`ROOT_MISSING`]; die
    /// Oberfläche legt dann online ab (src/platform/filesync.ts `ordnerFehlteBeimSchreiben`).
    pub fn check_present(&self, path: &Path) -> Result<(), String> {
        let root = {
            let inner = self.inner.lock().expect("roots poisoned");
            inner.values().filter(|root| inside(path, root)).max_by_key(|root| root.components().count()).cloned()
        };
        match root {
            Some(root) if !root.is_dir() => Err(ROOT_MISSING.into()),
            _ => Ok(()),
        }
    }

    pub fn check(&self, path: &Path) -> Result<(), String> {
        if self.contains(path) {
            Ok(())
        } else {
            Err(trf!("{} liegt außerhalb der Ablage.", "{} is outside the storage location.", path.display()))
        }
    }
}

fn same_component(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

/// Rein lexikalisch: `path` ist absolut, ohne `..`, und beginnt mit allen Bestandteilen von `root`.
pub fn inside(path: &Path, root: &Path) -> bool {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    let mut parts = path.components().filter(|c| !matches!(c, Component::CurDir));
    for wanted in root.components().filter(|c| !matches!(c, Component::CurDir)) {
        match parts.next() {
            Some(got) if same_component(got.as_os_str(), wanted.as_os_str()) => {}
            _ => return false,
        }
    }
    true
}

// ---------------------------------------------------------------- Einlesen

/// Cloud-Zustand einer Datei im Sync-Ordner (OneDrive „Dateien bei Bedarf“, macOS File Provider).
/// Fehlt er, liegt die Datei vollständig auf diesem Gerät (oder der Ordner wird gar nicht synchronisiert).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Cloud {
    /// Nur online (Platzhalter): Inhalt lesen würde ihn herunterladen
    Online,
    /// „Immer auf diesem Gerät behalten“
    Pinned,
}

/// Dateiattribute (Windows `FILE_ATTRIBUTE_*`), die für Platzhalter zählen
pub mod attr {
    pub const OFFLINE: u32 = 0x1000;
    pub const RECALL_ON_OPEN: u32 = 0x4_0000;
    pub const PINNED: u32 = 0x8_0000;
    /// „Speicher freigeben“ gewählt (noch lokal, darf entladen werden)
    #[cfg_attr(not(test), allow(dead_code))]
    pub const UNPINNED: u32 = 0x10_0000;
    pub const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    /// Windows: versteckt bzw. Systemdatei (der Explorer zeigt sie standardmäßig nicht)
    pub const HIDDEN: u32 = 0x2;
    pub const SYSTEM: u32 = 0x4;
    /// Inhalt liegt nicht auf diesem Gerät
    pub const REMOTE: u32 = OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS;
}

/// Attribute aus den Metadaten der Aufzählung, ohne die Datei zu öffnen. macOS: „dataless“ (`SF_DATALESS`) gilt als
/// `RECALL_ON_DATA_ACCESS`.
pub fn attributes(meta: &std::fs::Metadata) -> u32 {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        if meta.st_flags() & 0x4000_0000 != 0 { attr::RECALL_ON_DATA_ACCESS } else { 0 }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = meta;
        0
    }
}

pub fn cloud_of(attrs: u32) -> Option<Cloud> {
    if attrs & attr::REMOTE != 0 {
        Some(Cloud::Online)
    } else if attrs & attr::PINNED != 0 {
        Some(Cloud::Pinned)
    } else {
        None
    }
}

/// Liegt der Inhalt nicht auf diesem Gerät? (Lesen würde ihn herunterladen; bei Ordnern: noch nicht befüllt)
pub fn is_remote(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| attributes(&m) & attr::REMOTE != 0)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScanEntry {
    pub rel: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime_ms: u64,
    pub birthtime_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud: Option<Cloud>,
    /// Versteckt oder Systemdatei (Windows-Attribute); zählt z. B. nie als offener Download
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// Ordner, der sich nicht öffnen lässt (Rechte, z. B. `System Volume Information`): die Seite zeigt „Kein Zugriff“
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub denied: bool,
    /// Geschützte Systemdatei bzw. -ordner (versteckt **und** System, z. B. `$Recycle.Bin`, `pagefile.sys`): unter
    /// „Dieser PC“ ausgeblendet wie im Explorer ([`without_protected`]); nur für Rust
    #[serde(skip)]
    pub protected: bool,
}

/// Versteckt und System zugleich (Windows „Geschützte Systemdateien“)
pub fn is_protected(attrs: u32) -> bool {
    cfg!(windows) && attrs & attr::HIDDEN != 0 && attrs & attr::SYSTEM != 0
}

/// Laufwerk unter „Dieser PC“ (#235, Rückmeldung 27.11.2026: wie im Explorer): geschützte Systemdateien und -ordner
/// samt Inhalt weglassen, wie der Explorer mit „Geschützte Systemdateien ausblenden“ (Standard). Nur Versteckte bleiben.
pub fn without_protected(mut entries: Vec<ScanEntry>) -> Vec<ScanEntry> {
    let gone: Vec<String> = entries.iter().filter(|e| e.protected).map(|e| format!("{}/", e.rel)).collect();
    if gone.is_empty() {
        return entries;
    }
    entries.retain(|e| !e.protected && !gone.iter().any(|g| e.rel.starts_with(g.as_str())));
    entries
}

/// Versteckt/System laut Attributen (nur Windows setzt sie; Punkt-Dateien prüft die Seite selbst)
pub fn is_hidden(attrs: u32) -> bool {
    cfg!(windows) && attrs & (attr::HIDDEN | attr::SYSTEM) != 0
}

/// Systemdateien, Office-Sperrdateien und eigene Zwischendateien werden nicht gezeigt.
pub fn is_junk(name: &str) -> bool {
    let lower = name.to_lowercase();
    matches!(lower.as_str(), "desktop.ini" | "thumbs.db" | ".ds_store")
        || name.starts_with("~$")
        || name.starts_with(".~lock")
        || name.ends_with(".bergwork-part")
}

pub(crate) fn millis(time: std::io::Result<std::time::SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Attribute je Eintrag; im Test simuliert (Platzhalter ohne OneDrive)
pub type AttrFn<'a> = &'a (dyn Fn(&Path, &std::fs::Metadata) -> u32 + Sync);

pub fn real_attributes(_: &Path, meta: &std::fs::Metadata) -> u32 {
    attributes(meta)
}

/// Ordner rekursiv einlesen (`rel` = nur dieser Unterordner, mit „/“). `None`, wenn die Wurzel fehlt.
/// Liest nur Metadaten aus der Aufzählung – nie Dateiinhalte (Platzhalter bleiben Platzhalter); nicht befüllte
/// Online-Ordner werden nicht betreten.
pub fn scan(root: &Path, rel: Option<&str>, max_depth: Option<u32>) -> std::io::Result<Option<Vec<ScanEntry>>> {
    scan_with(root, rel, max_depth, &real_attributes)
}

pub fn scan_with(root: &Path, rel: Option<&str>, max_depth: Option<u32>, attrs: AttrFn<'_>) -> std::io::Result<Option<Vec<ScanEntry>>> {
    if !root.is_dir() {
        return Ok(None);
    }
    let rel = rel.unwrap_or("").trim_matches('/');
    if rel.split('/').any(|part| part == "..") {
        return Err(std::io::Error::other(tr("Ungültiger Pfad.", "Invalid path.")));
    }
    let start = if rel.is_empty() { root.to_path_buf() } else { root.join(rel) };
    let mut out = Vec::new();
    if start.is_dir() {
        walk(&start, rel, max_depth.unwrap_or(u32::MAX), 0, attrs, &mut out)?;
    }
    Ok(Some(out))
}

/// Ein Eintrag der Aufzählung: Name, Ordner?, Größe, Zeiten, Attribute – `None` für Müll und Verknüpfungen
pub(crate) struct Listed {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: u64,
    pub birthtime_ms: u64,
    pub attrs: u32,
}

pub(crate) fn list_dir(dir: &Path, attrs: AttrFn<'_>) -> std::io::Result<Vec<Listed>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_junk(&name) {
            continue;
        }
        // Typ und Metadaten aus der Aufzählung (Windows: FindNextFile, ohne die Datei zu öffnen); Verknüpfungen nicht folgen
        let Ok(file_type) = entry.file_type() else { continue };
        if file_type.is_symlink() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let is_dir = file_type.is_dir();
        out.push(Listed {
            size: if is_dir { 0 } else { meta.len() },
            mtime_ms: millis(meta.modified()),
            birthtime_ms: millis(meta.created()),
            attrs: attrs(&entry.path(), &meta),
            name,
            is_dir,
        });
    }
    Ok(out)
}

/// Rechte fehlen (Windows os error 5, Unix EACCES/EPERM)
pub(crate) fn is_denied(e: &std::io::Error) -> bool {
    e.kind() == std::io::ErrorKind::PermissionDenied
}

/// Stand eines eingetragenen Ordners (#398). `laufwerk`: Laufwerk bzw. Netzfreigabe gerade nicht da (USB abgezogen, Server
/// aus) – der Ordner gilt dann nicht als gelöscht.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderState {
    Da,
    Fehlt,
    Laufwerk,
    Zugriff,
    Unbekannt,
}

/// Laufwerk (`E:\`), Freigabe (`\\server\ordner\`) bzw. eingehängter Datenträger, auf dem `path` liegt
fn volume_of(path: &Path) -> Option<PathBuf> {
    if cfg!(windows) {
        let mut parts = path.components();
        return match (parts.next(), parts.next()) {
            (Some(p @ Component::Prefix(_)), Some(r @ Component::RootDir)) => Some([p, r].iter().collect()),
            _ => None,
        };
    }
    let depth = [("/run/media", 2), ("/media", 2), ("/Volumes", 1), ("/mnt", 1)].iter().find(|(base, _)| path.starts_with(base)).map(|(base, n)| Path::new(base).components().count() + n)?;
    (path.components().count() >= depth).then(|| path.components().take(depth).collect())
}

/// Windows-Fehler „Gerät bzw. Netz nicht da“ (winerror.h): 21 `NOT_READY`, 53 `BAD_NETPATH`, 59 `UNEXP_NET_ERR`,
/// 64 `NETNAME_DELETED`, 67 `BAD_NET_NAME`, 1167 `DEVICE_NOT_CONNECTED`, 1231 `NETWORK_UNREACHABLE`
const DEVICE_GONE: [i32; 7] = [21, 53, 59, 64, 67, 1167, 1231];

fn state_of_error(e: &std::io::Error, volume_there: bool) -> FolderState {
    if is_denied(e) {
        FolderState::Zugriff
    } else if !volume_there || (cfg!(windows) && e.raw_os_error().is_some_and(|c| DEVICE_GONE.contains(&c))) {
        FolderState::Laufwerk
    } else if e.kind() == std::io::ErrorKind::NotFound {
        FolderState::Fehlt
    } else {
        FolderState::Unbekannt
    }
}

/// Gibt es den Ordner, und darf man hinein? Nur Metadaten, nichts wird heruntergeladen
pub fn folder_state(path: &Path) -> FolderState {
    let found = match std::fs::metadata(path) {
        Ok(meta) if !meta.is_dir() => return FolderState::Fehlt,
        // nur online, noch nicht befüllt: nicht betreten
        Ok(meta) if attributes(&meta) & attr::RECALL_ON_OPEN != 0 => return FolderState::Da,
        Ok(_) => std::fs::read_dir(path).map(|_| ()),
        Err(e) => Err(e),
    };
    match found {
        Ok(()) => FolderState::Da,
        // gesperrtes Laufwerk (BitLocker) ist da: nur „nicht gefunden“ u. ä. heißt abgezogen
        Err(e) => state_of_error(&e, volume_of(path).is_none_or(|v| std::fs::metadata(v).map_or_else(|e| is_denied(&e), |_| true))),
    }
}

fn walk(dir: &Path, prefix: &str, max_depth: u32, depth: u32, attrs: AttrFn<'_>, out: &mut Vec<ScanEntry>) -> std::io::Result<()> {
    for e in list_dir(dir, attrs)? {
        let rel = if prefix.is_empty() { e.name.clone() } else { format!("{prefix}/{}", e.name) };
        let at = out.len();
        out.push(ScanEntry {
            rel: rel.clone(),
            kind: if e.is_dir { "folder" } else { "file" },
            size: e.size,
            mtime_ms: e.mtime_ms,
            birthtime_ms: e.birthtime_ms,
            cloud: cloud_of(e.attrs),
            hidden: is_hidden(e.attrs),
            denied: false,
            protected: is_protected(e.attrs),
        });
        if !e.is_dir {
            continue;
        }
        let path = dir.join(&e.name);
        // Nicht befüllte Online-Ordner nicht betreten (Aufzählen würde sie aus der Cloud nachladen)
        if depth + 1 < max_depth && e.attrs & attr::RECALL_ON_OPEN == 0 {
            // Nicht lesbare Unterordner überspringen statt das ganze Einlesen abzubrechen; ohne Rechte: „Kein Zugriff“
            if let Err(err) = walk(&path, &rel, max_depth, depth + 1, attrs, out) {
                out[at].denied = is_denied(&err);
            }
        } else if e.attrs & (attr::HIDDEN | attr::SYSTEM) != 0 && e.attrs & attr::RECALL_ON_OPEN == 0 {
            // letzte Ebene: geschützte Systemordner (`System Volume Information`, `Config.Msi` …) vorab prüfen, damit
            // die Seite sie gleich als „Kein Zugriff“ zeigt – nur versteckte/System-Ordner, je ein Öffnen ohne Lesen
            out[at].denied = std::fs::read_dir(&path).is_err_and(|err| is_denied(&err));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- Schreiben

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Stamp {
    pub size: u64,
    pub mtime_ms: u64,
}

pub fn stamp_of(path: &Path) -> std::io::Result<Stamp> {
    let meta = std::fs::metadata(path)?;
    Ok(Stamp { size: if meta.is_dir() { 0 } else { meta.len() }, mtime_ms: millis(meta.modified()) })
}

/// Ersetzt `path` in einem Schritt (Zwischendatei daneben, dann umbenennen). Rechte einer vorhandenen Datei bleiben.
pub fn replace_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    replace_file_at(path, bytes, None)
}

/// Wie [`replace_file`]; `modified` = Änderungszeit der Quelle (Hineingezogenes behält sie wie beim Kopieren im
/// Explorer, #296)
pub fn replace_file_at(path: &Path, bytes: &[u8], modified: Option<std::time::SystemTime>) -> std::io::Result<()> {
    replace_file_with(path, modified, |file| file.write_all(bytes))
}

/// Wie [`replace_file_at`]; `write` füllt die Zwischendatei (große Inhalte aus [`crate::uebergabe`], #444)
pub fn replace_file_with(path: &Path, modified: Option<std::time::SystemTime>, write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>) -> std::io::Result<()> {
    let name = path.file_name().ok_or_else(|| std::io::Error::other(tr("Ziel ohne Dateinamen.", "Destination has no file name.")))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temporary = path.with_file_name(format!(".{}.bergwork-part", name.to_string_lossy()));
    let result = (|| {
        let mut file = std::fs::File::create(&temporary)?;
        write(&mut file)?;
        if let Some(modified) = modified {
            file.set_modified(modified)?;
        }
        file.sync_all()?;
        if let Ok(existing) = std::fs::metadata(path) {
            std::fs::set_permissions(&temporary, existing.permissions())?;
        }
        std::fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

/// Bytes, die Kopieren/Verschieben über Laufwerke hinweg bisher geschrieben hat (Fortschritt in der Übertragungsliste:
/// die Seite fragt `files_copy_progress`, solange eine Operation läuft)
pub static COPIED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Ab dieser Größe in Stücken kopieren und unterwegs zählen (ein 4-GB-Video auf den Stick: Balken bewegt sich)
const CHUNKED_FROM: u64 = 32 * 1024 * 1024;

/// Abbrechen der laufenden Kopien (Übertragungsliste, „Abbrechen“): jedes `apply` hat ein eigenes Zeichen, das
/// `cancel_all` (Befehl `files_copy_cancel`) setzt. Geprüft vor jeder Datei und nach jedem Stück.
type CancelToken = std::sync::Arc<std::sync::atomic::AtomicBool>;
static RUNNING: Mutex<Vec<CancelToken>> = Mutex::new(Vec::new());
thread_local! {
    static TOKEN: std::cell::RefCell<Option<CancelToken>> = const { std::cell::RefCell::new(None) };
}

pub const CANCELLED: &str = "bergwork:cancelled";

/// Ordner der Ablage fehlt: nichts angelegt (#334, [`Roots::check_present`])
pub const ROOT_MISSING: &str = "bergwork:root-missing";

/// Alle laufenden Kopien abbrechen
pub fn cancel_all() {
    for t in RUNNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter() {
        t.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// `run` mit eigenem Abbruch-Zeichen auf diesem Thread
pub(crate) fn with_cancel<T>(run: impl FnOnce() -> T) -> T {
    let token: CancelToken = std::sync::Arc::default();
    RUNNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(token.clone());
    TOKEN.with(|t| *t.borrow_mut() = Some(token.clone()));
    let out = run();
    TOKEN.with(|t| *t.borrow_mut() = None);
    RUNNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(|x| !std::sync::Arc::ptr_eq(x, &token));
    out
}

pub(crate) fn check_cancel() -> std::io::Result<()> {
    if TOKEN.with(|t| t.borrow().as_ref().is_some_and(|x| x.load(std::sync::atomic::Ordering::Relaxed))) {
        return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, CANCELLED));
    }
    Ok(())
}

/// Zwischendatei neben dem Ziel (vom Abgleich und der Suche ausgeblendet, `is_junk`)
pub(crate) fn part_of(to: &Path) -> std::io::Result<PathBuf> {
    let name = to.file_name().ok_or_else(|| std::io::Error::other(tr("Ziel ohne Dateinamen.", "Destination has no file name.")))?;
    Ok(to.with_file_name(format!(".{}.bergwork-part", name.to_string_lossy())))
}

pub(crate) fn copy_file_counted(from: &Path, to: &Path) -> std::io::Result<()> {
    copy_file_chunked_from(from, to, CHUNKED_FROM)
}

/// Eine Datei kopieren, robust: geschrieben wird in eine Zwischendatei, erst die fertige Datei bekommt ihren Namen.
/// Abbrechen, Fehler, abgezogener Stick oder Absturz hinterlassen nie eine halbe Datei unter dem richtigen Namen;
/// ein vorhandenes Ziel wird nie überschrieben.
fn copy_file_chunked_from(from: &Path, to: &Path, chunked_from: u64) -> std::io::Result<()> {
    use std::sync::atomic::Ordering;
    check_cancel()?;
    if std::fs::symlink_metadata(to).is_ok() {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, trf!("{} existiert bereits.", "{} already exists.", to.display())));
    }
    let meta = std::fs::metadata(from)?;
    let part = part_of(to)?;
    let _ = std::fs::remove_file(&part);
    let result = (|| {
        if meta.len() < chunked_from {
            std::fs::copy(from, &part)?;
            COPIED.fetch_add(meta.len(), Ordering::Relaxed);
        } else {
            let mut src = std::fs::File::open(from)?;
            let mut dst = std::fs::OpenOptions::new().write(true).create_new(true).open(&part)?;
            let mut buf = vec![0u8; 4 * 1024 * 1024];
            loop {
                check_cancel()?;
                let n = std::io::Read::read(&mut src, &mut buf)?;
                if n == 0 {
                    break;
                }
                dst.write_all(&buf[..n])?;
                COPIED.fetch_add(n as u64, Ordering::Relaxed);
            }
            dst.sync_all()?;
            if let Ok(modified) = meta.modified() {
                let _ = dst.set_modified(modified);
            }
            drop(dst);
            std::fs::set_permissions(&part, meta.permissions())?;
        }
        check_cancel()?;
        // nie still überschreiben: inzwischen entstandenes Ziel gewinnt, die Kopie wird verworfen
        if std::fs::symlink_metadata(to).is_ok() {
            return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, trf!("{} existiert bereits.", "{} already exists.", to.display())));
        }
        std::fs::rename(&part, to)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

fn copy_recursive(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, trf!("{} existiert bereits.", "{} already exists.", to.display())));
    }
    if from.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            check_cancel()?;
            copy_recursive(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        copy_file_counted(from, to)
    }
}

/// Ordner oder Datei kopieren, alles oder nichts: bricht die Kopie ab (Abbrechen, Fehler, Platz voll), wird entfernt,
/// was sie selbst angelegt hat. Ein schon vorhandenes Ziel bleibt unberührt.
fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(to).is_ok() {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, trf!("{} existiert bereits.", "{} already exists.", to.display())));
    }
    let result = copy_recursive(from, to);
    if result.is_err() {
        let _ = remove_any(to);
    }
    result
}

fn remove_any(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

/// Gleiche Datei unter anderer Schreibweise (Umbenennen nur in Groß-/Kleinschreibung)?
fn same_entry(a: &Path, b: &Path) -> bool {
    match (dunce::canonicalize(a), dunce::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

pub fn move_path(from: &Path, to: &Path) -> std::io::Result<()> {
    move_path_patient(from, to, &crate::locks::Patience::none())
}

/// Wie [`move_path`]; ist etwas darin gerade offen (Windows, os error 5/32), wird das Umbenennen wiederholt, solange
/// `patience` reicht (OneDrive und Virenscanner sperren oft nur kurz, #173)
pub fn move_path_patient(from: &Path, to: &Path, patience: &crate::locks::Patience) -> std::io::Result<()> {
    if to.exists() && !same_entry(from, to) {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, trf!("{} existiert bereits.", "{} already exists.", to.display())));
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match patience.retry(crate::locks::is_locked, || std::fs::rename(from, to)) {
        Ok(()) => Ok(()),
        // Anderes Laufwerk: kopieren, dann Quelle entfernen
        Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {
            // erst vollständig kopiert, dann die Quelle entfernen; abgebrochen bleibt die Quelle, wie sie war
            copy_tree(from, to)?;
            remove_any(from)
        }
        Err(error) => Err(error),
    }
}

// ---------------------------------------------------------------- Operationen

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Op {
    Mkdir { path: PathBuf },
    Copy { from: PathBuf, to: PathBuf },
    Move { from: PathBuf, to: PathBuf },
    /// In den Papierkorb des Betriebssystems; `members` = mitgelöschte Knoten (für das Wiederherstellen);
    /// `confirmed` = vom Nutzer bestätigt (sonst keine Ordner mit Inhalt, keine Massen)
    Trash {
        id: String,
        path: PathBuf,
        members: Vec<String>,
        #[serde(default)]
        confirmed: bool,
        /// Ausdrücklich „Endgültig löschen“ bestätigt (Laufwerk ohne Papierkorb: USB-Stick, Netzlaufwerk). Nur dann und
        /// nur, wenn das System „kein Papierkorb“ meldet, wird endgültig gelöscht – nie bei vollem Papierkorb oder Fehlern.
        #[serde(default)]
        permanent: bool,
    },
    Restore { id: String, to: PathBuf },
    /// Endgültig löschen (aus dem Papierkorb des Betriebssystems entfernen)
    Purge {
        id: String,
        #[serde(default)]
        confirmed: bool,
    },
}

impl Op {
    /// Pfade in der Ablage, deren Elternordner sich durch die Operation ändern
    pub fn touched(&self) -> Vec<PathBuf> {
        match self {
            Op::Mkdir { path } | Op::Trash { path, .. } => vec![path.clone()],
            Op::Copy { to, .. } | Op::Restore { to, .. } => vec![to.clone()],
            Op::Move { from, to } => vec![from.clone(), to.clone()],
            Op::Purge { .. } => Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OpResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamp: Option<Stamp>,
    /// Endgültig gelöscht statt in den Papierkorb (Laufwerk ohne Papierkorb, `Op::Trash { permanent }`)
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub purged: bool,
    /// Gescheitert, weil etwas darin in einem anderen Programm offen ist (nach dem Wiederholen, #173)
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub locked: bool,
    /// Programme, die es offen halten (Windows Restart Manager); leer = unbekannt
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub locked_by: Vec<String>,
}

impl OpResult {
    fn done(stamp: Option<Stamp>, purged: bool) -> Self {
        Self { ok: true, stamp, purged, ..Self::default() }
    }
    fn failed(error: impl ToString) -> Self {
        Self { ok: false, error: Some(error.to_string()), ..Self::default() }
    }
}

/// Fehler eines Vorgangs; `locked` = der Pfad, der in einem anderen Programm offen ist
#[derive(Debug)]
struct Fail {
    text: String,
    locked: Option<PathBuf>,
}

impl From<String> for Fail {
    fn from(text: String) -> Self {
        Self { text, locked: None }
    }
}

impl From<&str> for Fail {
    fn from(text: &str) -> Self {
        Self { text: text.to_string(), locked: None }
    }
}

impl Fail {
    /// Plattenfehler; gesperrt (Windows os error 5/32/33) merkt sich den Pfad für die Programmsuche
    fn io(error: &std::io::Error, path: &Path) -> Self {
        Self { text: error.to_string(), locked: crate::locks::is_locked(error).then(|| path.to_path_buf()) }
    }
}

/// Höchstens so viele gesperrte Vorgänge eines Aufrufs nach dem sperrenden Programm durchsuchen
const LOCK_LOOKUPS: usize = 3;

/// Warum der Papierkorb des Systems etwas nicht genommen hat
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// Dieses Laufwerk hat keinen Papierkorb (Wechseldatenträger, Netzlaufwerk); nichts wurde gelöscht
    NoBin(String),
    /// Papierkorb voll, Element zu groß, anderer Fehler: nie endgültig löschen
    Failed(String),
    /// Etwas darin ist in einem anderen Programm offen (wird wiederholt, #173); nie endgültig löschen
    Locked(String),
}

impl Refused {
    fn text(self) -> String {
        match self {
            Refused::NoBin(_) => tr("Auf diesem Laufwerk gibt es keinen Papierkorb. Nichts gelöscht.", "This drive has no recycle bin. Nothing was deleted.").into(),
            Refused::Failed(e) | Refused::Locked(e) => e,
        }
    }
}

/// In den Papierkorb legen (im Test ersetzt)
pub type Deleter<'a> = &'a dyn Fn(&Path) -> Result<(), Refused>;

/// Bergwork-Papierkorb: was die App in den Papierkorb des Betriebssystems gelegt hat (für das Wiederherstellen)
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TrashEntry {
    pub path: PathBuf,
    pub members: Vec<String>,
    pub at: u64,
}

pub struct Trash {
    file: PathBuf,
    entries: Mutex<HashMap<String, TrashEntry>>,
}

impl Trash {
    pub fn load(file: PathBuf) -> Self {
        let entries = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { file, entries: Mutex::new(entries) }
    }

    fn save(&self, entries: &HashMap<String, TrashEntry>) {
        if let Ok(bytes) = serde_json::to_vec(entries) {
            let _ = replace_file(&self.file, &bytes);
        }
    }

    pub fn members(&self) -> HashMap<String, Vec<String>> {
        self.entries.lock().expect("trash poisoned").iter().map(|(k, v)| (k.clone(), v.members.clone())).collect()
    }

    fn insert(&self, id: String, entry: TrashEntry) {
        let mut entries = self.entries.lock().expect("trash poisoned");
        entries.insert(id, entry);
        self.save(&entries);
    }

    fn take(&self, id: &str) -> Option<TrashEntry> {
        let mut entries = self.entries.lock().expect("trash poisoned");
        let entry = entries.remove(id);
        if entry.is_some() {
            self.save(&entries);
        }
        entry
    }

    fn get(&self, id: &str) -> Option<TrashEntry> {
        self.entries.lock().expect("trash poisoned").get(id).cloned()
    }
}

/// Ohne Rückfrage höchstens so viele Löschungen auf einmal (wie `DELETE_ASK` in domain/delete-guard.ts)
pub const DELETE_ASK: usize = 20;

/// Tests: wie [`apply_counted`] mit der üblichen Geduld (die App ruft `apply_counted`, #383)
#[cfg(test)]
pub fn apply(ops: Vec<Op>, roots: &Roots, trash: &Trash) -> Vec<OpResult> {
    apply_counted(ops, roots, trash, &crate::locks::Patience::new(crate::locks::PATIENCE))
}

/// Wie [`apply`], mit eigener Geduld: danach zeigt `patience.retried()`, wie oft wegen einer Sperre wiederholt wurde
/// (#383: Windows schließt den Griff eines eben beendeten Wächters verzögert)
pub fn apply_counted(ops: Vec<Op>, roots: &Roots, trash: &Trash, patience: &crate::locks::Patience) -> Vec<OpResult> {
    with_cancel(|| apply_patient(ops, roots, trash, &os_trash::delete, patience, &crate::locks::holders))
}

#[cfg(test)]
fn apply_with(ops: Vec<Op>, roots: &Roots, trash: &Trash, delete: Deleter<'_>) -> Vec<OpResult> {
    apply_patient(ops, roots, trash, delete, &crate::locks::Patience::new(crate::locks::PATIENCE), &crate::locks::holders)
}

/// Sperrende Programme eines Pfads (im Test ersetzt)
type Holders<'a> = &'a dyn Fn(&Path) -> Vec<String>;

fn apply_patient(ops: Vec<Op>, roots: &Roots, trash: &Trash, delete: Deleter<'_>, patience: &crate::locks::Patience, holders: Holders<'_>) -> Vec<OpResult> {
    let unconfirmed = ops.iter().filter(|op| matches!(op, Op::Trash { confirmed: false, .. } | Op::Purge { confirmed: false, .. })).count();
    let mass = unconfirmed > DELETE_ASK;
    let mut log = DeleteLog::default();
    let mut lookups = 0;
    let results = ops
        .into_iter()
        .map(|op| {
            let kind = log.kind_of(&op, roots);
            let mut purged = false;
            let result = run_op(op, roots, trash, mass, delete, patience, &mut purged);
            log.count(if purged { Logged::Purge } else { kind }, &result);
            match result {
                Ok(stamp) => OpResult::done(stamp, purged),
                Err(Fail { text, locked: Some(path) }) => {
                    lookups += 1;
                    let locked_by = if lookups <= LOCK_LOOKUPS { holders(&path) } else { Vec::new() };
                    OpResult { locked: true, locked_by, ..OpResult::failed(text) }
                }
                Err(Fail { text, locked: None }) => OpResult::failed(text),
            }
        })
        .collect();
    log.write();
    results
}

/// Protokoll der Lösch- und Verschiebevorgänge eines Aufrufs: Anzahl und Bereich (Wurzel-ID), keine Namen
#[derive(Default)]
struct DeleteLog {
    trashed: usize,
    folders: usize,
    purged: usize,
    moved: usize,
    refused: Vec<String>,
    areas: std::collections::BTreeSet<String>,
}

#[derive(Clone, Copy)]
enum Logged {
    Trash { folder: bool },
    Purge,
    Move,
    Other,
}

impl DeleteLog {
    fn kind_of(&mut self, op: &Op, roots: &Roots) -> Logged {
        match op {
            Op::Trash { path, .. } => {
                self.areas.insert(roots.area_of(path));
                Logged::Trash { folder: path.is_dir() }
            }
            Op::Move { from, .. } => {
                self.areas.insert(roots.area_of(from));
                Logged::Move
            }
            Op::Purge { .. } => Logged::Purge,
            _ => Logged::Other,
        }
    }

    fn count(&mut self, kind: Logged, result: &Result<Option<Stamp>, Fail>) {
        match (kind, result) {
            (Logged::Other, _) => {}
            (Logged::Trash { folder }, Ok(_)) => {
                self.trashed += 1;
                self.folders += usize::from(folder);
            }
            (Logged::Purge, Ok(_)) => self.purged += 1,
            (Logged::Move, Ok(_)) => self.moved += 1,
            (Logged::Trash { .. } | Logged::Purge, Err(error)) => self.refused.push(error.text.clone()),
            (Logged::Move, Err(_)) => {}
        }
    }

    fn write(&self) {
        if self.trashed + self.purged + self.moved + self.refused.len() == 0 {
            return;
        }
        let areas = self.areas.iter().cloned().collect::<Vec<_>>().join(", ");
        crate::applog::write("info", &format!("[ablage] Papierkorb {} (davon {} Ordner), endgültig gelöscht {}, verschoben {}, abgelehnt {}; Bereich {areas}", self.trashed, self.folders, self.purged, self.moved, self.refused.len()));
        if let Some(first) = self.refused.first() {
            crate::applog::write("warn", &format!("[ablage] Löschen abgelehnt: {first}"));
        }
    }
}

fn run_op(op: Op, roots: &Roots, trash: &Trash, mass: bool, delete: Deleter<'_>, patience: &crate::locks::Patience, purged: &mut bool) -> Result<Option<Stamp>, Fail> {
    let io = |e: std::io::Error| e.to_string();
    match op {
        Op::Mkdir { path } => {
            roots.check(&path)?;
            roots.check_present(&path)?;
            std::fs::create_dir_all(&path).map_err(io)?;
            Ok(None)
        }
        Op::Copy { from, to } => {
            roots.check(&from)?;
            roots.check(&to)?;
            roots.check_present(&to)?;
            copy_tree(&from, &to).map_err(io)?;
            Ok(stamp_of(&to).ok())
        }
        Op::Move { from, to } => {
            roots.check(&from)?;
            roots.check(&to)?;
            roots.check_present(&to)?;
            if roots.move_blocked(&from) || sync_roots().iter().any(|root| inside(root, &from)) {
                return Err(tr("Ablage-Ordner werden nicht verschoben.", "Storage folders aren't moved.").into());
            }
            // ein Projektordner bleibt verschiebbar, aber nicht aus OneDrive heraus (dort wäre es eine Löschung)
            if takes_storage_out(&from, &to, roots.holds_root(&from), sync_roots()) {
                return Err(tr("Ablage- und OneDrive-Ordner werden nicht aus OneDrive heraus verschoben.", "Storage and OneDrive folders aren't moved out of OneDrive.").into());
            }
            move_path_patient(&from, &to, patience).map_err(|e| Fail::io(&e, &from))?;
            Ok(None)
        }
        Op::Trash { id, path, members, confirmed, permanent } => {
            roots.check(&path)?;
            disk_delete_allowed()?;
            if roots.holds_root(&path) || sync_roots().iter().any(|root| inside(root, &path)) {
                return Err(tr("Ablage-Ordner werden nicht gelöscht.", "Storage folders aren't deleted.").into());
            }
            if !path.exists() {
                return Ok(None);
            }
            if !confirmed && mass {
                return Err(trf!("Mehr als {} Einträge werden nur nach Rückfrage gelöscht.", "More than {} items are only deleted after confirmation.", DELETE_ASK).into());
            }
            if !confirmed && path.is_dir() && std::fs::read_dir(&path).map_err(io)?.next().is_some() {
                return Err(tr("Ordner mit Inhalt werden nur nach Rückfrage gelöscht.", "Folders with content are only deleted after confirmation.").into());
            }
            match patience.retry(|r: &Refused| matches!(r, Refused::Locked(_)), || delete(&path)) {
                Ok(()) => {}
                // kein Papierkorb und „Endgültig löschen“ bestätigt: wie der Explorer endgültig (nichts kommt in den
                // Papierkorb der App, es gibt keinen Rückweg)
                Err(Refused::NoBin(_)) if confirmed && permanent => {
                    remove_any(&path).map_err(io)?;
                    *purged = true;
                    return Ok(None);
                }
                Err(Refused::Locked(text)) => return Err(Fail { text, locked: Some(path) }),
                Err(refused) => return Err(refused.text().into()),
            }
            trash.insert(id, TrashEntry { path, members, at: millis(Ok(std::time::SystemTime::now())) });
            Ok(None)
        }
        Op::Restore { id, to } => {
            roots.check(&to)?;
            roots.check_present(&to)?;
            let entry = trash.get(&id).ok_or(tr("Nicht im Papierkorb.", "Not in the trash."))?;
            os_trash::restore(&entry.path, entry.at)?;
            if !same_path(&entry.path, &to) {
                move_path(&entry.path, &to).map_err(io)?;
            }
            trash.take(&id);
            Ok(None)
        }
        Op::Purge { id, confirmed } => {
            disk_delete_allowed()?;
            if !confirmed && mass {
                return Err(trf!("Mehr als {} Einträge werden nur nach Rückfrage gelöscht.", "More than {} items are only deleted after confirmation.", DELETE_ASK).into());
            }
            if let Some(entry) = trash.take(&id) {
                os_trash::purge(&entry.path, entry.at)?;
            }
            Ok(None)
        }
    }
}

/// Not-Schalter (23.11.2026): `BERGWORK_NO_DISK_DELETE=1` – nichts auf der Platte in den Papierkorb legen oder
/// endgültig löschen; die App liest den Ordner danach neu ein, das Gelöschte erscheint wieder.
fn disk_delete_allowed() -> Result<(), String> {
    if switched_off(std::env::var("BERGWORK_NO_DISK_DELETE").ok().as_deref()) {
        Err(tr("Löschen auf der Platte ist abgeschaltet (BERGWORK_NO_DISK_DELETE).", "Deleting on disk is switched off (BERGWORK_NO_DISK_DELETE).").into())
    } else {
        Ok(())
    }
}

fn switched_off(value: Option<&str>) -> bool {
    value.is_some_and(|v| !v.trim().is_empty() && v.trim() != "0")
}

/// Verschieben, das einen Sync-Ordner selbst oder einen Ordner mit Ablage darin aus seinem Sync-Ordner herausträgt
/// (Sicherheitsprüfung 0.1.20): OneDrive gäbe das als Löschung der ganzen Ablage an SharePoint weiter. Seit „Dieser PC“
/// liegen Sync-Ordner und Ablagen als gewöhnliche Ordner unter C:\ – ein Ziehen dort verschiebt auf demselben Laufwerk.
/// Innerhalb desselben Sync-Ordners bleibt Verschieben erlaubt (in der Cloud ein Verschieben, nichts gelöscht).
fn takes_storage_out(from: &Path, to: &Path, holds_root: bool, sync: &[PathBuf]) -> bool {
    if sync.iter().any(|s| inside(s, from)) {
        return true;
    }
    holds_root && sync.iter().any(|s| inside(from, s) && !inside(to, s))
}

/// Vom OneDrive-Client synchronisierte Ordner (einmal je Start gelesen): nie in den Papierkorb
fn sync_roots() -> &'static [PathBuf] {
    static ROOTS: std::sync::OnceLock<Vec<PathBuf>> = std::sync::OnceLock::new();
    ROOTS.get_or_init(|| crate::onedrive::sync_roots().into_iter().map(|r| PathBuf::from(r.path)).collect())
}

/// Zweite Sicherung neben `os_trash::has_bin`: Windows meldet „dieses Laufwerk hat keinen Papierkorb“
/// (`COPYENGINE_E_RECYCLE_FORCE_NUKE`, das Element wurde übersprungen). Nicht dazu zählen Papierkorb nicht gefunden/zu klein (`…_BIN_NOT_FOUND`, `…_SIZE_TOO_BIG`) und alle
/// anderen Fehler: dort wird nie endgültig gelöscht.
#[cfg_attr(not(windows), allow(dead_code))]
fn no_recycle_bin(code: i32) -> bool {
    cfg!(windows) && code as u32 == 0x8027_0036
}

fn same_path(a: &Path, b: &Path) -> bool {
    a.components().count() == b.components().count() && a.components().zip(b.components()).all(|(x, y)| x.as_os_str() == y.as_os_str())
}

/// Papierkorb des Betriebssystems (`trash`-Crate). Wiederherstellen und Leeren einzelner Einträge gibt es unter
/// Windows und Linux (freedesktop); auf anderen Systemen bleibt nur das Löschen in den Papierkorb.
mod os_trash {
    use crate::i18n::tr;
    use std::path::Path;

    #[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
    fn find(path: &Path, at_ms: u64) -> Result<trash::TrashItem, String> {
        let name = path.file_name().ok_or(tr("Kein Dateiname.", "No file name."))?.to_string_lossy().into_owned();
        let parent = path.parent().ok_or(tr("Kein Elternordner.", "No parent folder."))?;
        let at_s = i64::try_from(at_ms / 1000).unwrap_or(i64::MAX);
        trash::os_limited::list()
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|item| item.name.to_string_lossy() == name && super::same_path(&item.original_parent, parent))
            // der zuletzt um diese Zeit gelöschte Eintrag (Uhren auf Sekunden genau)
            .min_by_key(|item| (item.time_deleted - at_s).abs())
            .ok_or_else(|| tr("Im Papierkorb des Systems nicht mehr vorhanden.", "No longer in the system trash.").to_string())
    }

    /// Hat der Ort einen Papierkorb? Windows: nur feste Laufwerke. Auf USB-Stick, Netzlaufwerk, UNC-Freigabe, CD und
    /// RAM-Disk löscht die Shell trotz „in den Papierkorb“ endgültig und meldet Erfolg (Windows-Prüfung 23.11.2026:
    /// Freigabe `\\localhost\…` und verbundenes Laufwerk – Datei weg, nicht im Papierkorb). Ein in einen Ordner
    /// eingehängtes Volume zählt mit seinem eigenen Typ (`GetVolumePathNameW`). Unbekannt: kein Papierkorb.
    #[cfg(windows)]
    pub fn has_bin(path: &Path) -> bool {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW};
        const DRIVE_FIXED: u32 = 3;
        let wide: Vec<u16> = path.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
        let mut volume = vec![0u16; 1024];
        // SAFETY: nullterminierter Pfad, Puffer mit Länge; beide leben bis nach dem Aufruf
        if unsafe { GetVolumePathNameW(PCWSTR(wide.as_ptr()), &mut volume) }.is_err() {
            return false;
        }
        // SAFETY: GetVolumePathNameW hat einen nullterminierten Pfad in den Puffer geschrieben
        unsafe { GetDriveTypeW(PCWSTR(volume.as_ptr())) == DRIVE_FIXED }
    }

    /// Linux/macOS: Papierkorb je Einhängepunkt (freedesktop `.Trash-<uid>`); geht er nicht, meldet die Crate einen Fehler
    #[cfg(not(windows))]
    pub fn has_bin(_path: &Path) -> bool {
        true
    }

    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    pub fn delete(path: &Path) -> Result<(), super::Refused> {
        if !has_bin(path) {
            return Err(super::Refused::NoBin(String::new()));
        }
        trash::delete(path).map_err(|e| match e {
            trash::Error::Os { code, description } if super::no_recycle_bin(code) => super::Refused::NoBin(description),
            trash::Error::Os { code, description } if crate::locks::hresult_locked(code) => super::Refused::Locked(description),
            e => super::Refused::Failed(e.to_string()),
        })
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    pub fn delete(_path: &Path) -> Result<(), super::Refused> {
        Err(super::Refused::Failed(tr("Papierkorb wird auf diesem Gerät nicht unterstützt.", "Trash isn't supported on this device.").into()))
    }

    #[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
    pub fn restore(path: &Path, at_ms: u64) -> Result<(), String> {
        let item = find(path, at_ms)?;
        trash::os_limited::restore_all([item]).map_err(|e| e.to_string())
    }

    #[cfg(not(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android")))))]
    pub fn restore(_path: &Path, _at_ms: u64) -> Result<(), String> {
        Err(tr("Wiederherstellen bitte im Papierkorb des Systems.", "Please restore from the system trash.").into())
    }

    #[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
    pub fn purge(path: &Path, at_ms: u64) -> Result<(), String> {
        match find(path, at_ms) {
            Ok(item) => trash::os_limited::purge_all([item]).map_err(|e| e.to_string()),
            Err(_) => Ok(()),
        }
    }

    #[cfg(not(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android")))))]
    pub fn purge(_path: &Path, _at_ms: u64) -> Result<(), String> {
        Ok(())
    }
}

// ---------------------------------------------------------------- Projekt löschen (#135)

/// Ergebnis von [`trash_project_folder`]
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrashed {
    /// Endgültig gelöscht (Laufwerk ohne Papierkorb, „Endgültig löschen“ im Dialog angekreuzt)
    pub purged: bool,
}

/// Darf dieser Projektordner über „Projekt löschen…“ weg? `None` = ja, sonst der Grund.
///
/// Ablage-Wurzeln gehen über `Op::Trash` nie in den Papierkorb (23.11.2026). Ein Projektordner ist selbst eine Wurzel
/// (`root:<Projekt-ID>`), deshalb dieser eigene Weg, nur aus dem Dialog und nie aus Abgleich, Automation oder
/// Schnittstelle: genau eine angemeldete Projektwurzel, keine Unternehmens- oder persönliche Ablage, kein Laufwerk und
/// keine Freigabe selbst, keine weitere Wurzel darin (anderes Projekt, „Als Projekt“ tiefer, Ablage) und nichts in
/// oder über einem OneDrive-Ordner (dort löscht Microsoft 365 in den Papierkorb der Bibliothek).
pub fn project_folder_refusal(path: &Path, roots: &Roots, sync: &[PathBuf]) -> Option<String> {
    let no = |de: &'static str, en: &'static str| Some(tr(de, en).to_string());
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) || path.file_name().is_none() {
        return no("Kein Projektordner.", "Not a project folder.");
    }
    let inner = roots.inner.lock().expect("roots poisoned");
    let browse = roots.browse.lock().expect("roots poisoned");
    let is_project = |id: &str| id.starts_with("root:") && id != "root:company" && !id.starts_with("root:personal");
    let here: Vec<&String> = inner.iter().filter(|(_, root)| inside(path, root) && inside(root, path)).map(|(id, _)| id).collect();
    if here.is_empty() || !here.iter().all(|id| is_project(id) && !browse.contains(*id)) {
        return no("Nur Projektordner werden so gelöscht.", "Only project folders are deleted this way.");
    }
    if inner.values().any(|root| inside(root, path) && !inside(path, root)) {
        return no("Im Projektordner liegt eine weitere Ablage. Nichts gelöscht.", "The project folder contains another storage location. Nothing was deleted.");
    }
    if sync.iter().any(|s| inside(path, s) || inside(s, path)) {
        return no("Der Ordner liegt in OneDrive. Nichts gelöscht.", "The folder is in OneDrive. Nothing was deleted.");
    }
    None
}

/// Projektordner in den Papierkorb bzw. – nur ohne Papierkorb und mit `permanent` – endgültig (wie der Explorer).
/// Lösch-Bremse wie bei `Op::Trash`: Not-Schalter, Papierkorb voll oder Fehler löschen nie, Protokollzeile ohne Namen.
pub fn trash_project_folder(path: &Path, permanent: bool, roots: &Roots) -> Result<ProjectTrashed, String> {
    trash_project_folder_with(path, permanent, roots, sync_roots(), &os_trash::delete)
}

fn trash_project_folder_with(path: &Path, permanent: bool, roots: &Roots, sync: &[PathBuf], delete: Deleter<'_>) -> Result<ProjectTrashed, String> {
    let area = roots.area_of(path);
    let result = (|| {
        disk_delete_allowed()?;
        if let Some(why) = project_folder_refusal(path, roots, sync) {
            return Err(why);
        }
        if !path.is_dir() {
            return Err(tr("Den Projektordner gibt es nicht mehr.", "The project folder no longer exists.").into());
        }
        match delete(path) {
            Ok(()) => Ok(ProjectTrashed { purged: false }),
            Err(Refused::NoBin(_)) if permanent => {
                remove_any(path).map_err(|e| e.to_string())?;
                Ok(ProjectTrashed { purged: true })
            }
            Err(refused) => Err(refused.text()),
        }
    })();
    match &result {
        Ok(done) => crate::applog::write("info", &format!("[ablage] Projekt löschen: Projektordner {}; Bereich {area}", if done.purged { "endgültig gelöscht (kein Papierkorb)" } else { "in den Papierkorb" })),
        Err(error) => crate::applog::write("warn", &format!("[ablage] Projekt löschen: Projektordner nicht gelöscht: {error}; Bereich {area}")),
    }
    result
}

/// Was im Dialog „Projekt löschen…“ über den Ordner steht
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderStats {
    pub files: u64,
    pub bytes: u64,
    /// mehr als gezählt (abgebrochen bei `STATS_CAP` Einträgen)
    pub capped: bool,
    /// Ort hat einen Papierkorb (sonst ginge der Ordner endgültig weg)
    pub has_bin: bool,
}

const STATS_CAP: u64 = 200_000;

/// Dateien und Größe eines Ordners (nur lesen, innerhalb der Ablage)
pub fn folder_stats(path: &Path, roots: &Roots) -> Result<FolderStats, String> {
    roots.check(path)?;
    let mut out = FolderStats { files: 0, bytes: 0, capped: false, has_bin: os_trash::has_bin(path) };
    let mut stack = vec![path.to_path_buf()];
    let mut seen = 0u64;
    while let Some(dir) = stack.pop() {
        let Ok(list) = std::fs::read_dir(&dir) else { continue };
        for entry in list.flatten() {
            seen += 1;
            if seen > STATS_CAP {
                out.capped = true;
                return Ok(out);
            }
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                stack.push(entry.path());
            } else if kind.is_file() {
                out.files += 1;
                out.bytes += entry.metadata().map_or(0, |m| m.len());
            }
        }
    }
    Ok(out)
}

/// Feste Kennung eines Ordners, die Umbenennen und Verschieben auf demselben Laufwerk übersteht (lokal umbenannte
/// Projektordner verfolgen, #135). Windows: Volume-Seriennummer + Datei-ID (`FileIdInfo`, 128 Bit, ReFS; sonst der
/// 64-Bit-Index), auch auf Netzfreigaben (die ID des Servers). Unix: Gerät + Inode. `None` = nicht bestimmbar.
#[cfg(windows)]
pub fn dir_id(path: &Path, _meta: &std::fs::Metadata) -> Option<String> {
    use std::fmt::Write as _;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Storage::FileSystem::{CreateFileW, FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: nullterminierter Pfad; nur Attribute lesen, alles teilen (blockiert niemanden); Griff wird unten geschlossen
    let handle = unsafe { CreateFileW(PCWSTR(wide.as_ptr()), FILE_READ_ATTRIBUTES.0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, None, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, None) }.ok()?;
    let mut info = FILE_ID_INFO::default();
    // SAFETY: gültiger Griff, Puffer passender Größe lebt bis nach dem Aufruf
    let ex = unsafe { GetFileInformationByHandleEx(handle, FileIdInfo, (&raw mut info).cast(), u32::try_from(std::mem::size_of::<FILE_ID_INFO>()).unwrap_or(0)) };
    let id = if ex.is_ok() && info.FileId.Identifier.iter().any(|b| *b != 0) {
        let mut hex = String::with_capacity(32);
        for b in info.FileId.Identifier.iter().rev() {
            let _ = write!(hex, "{b:02x}");
        }
        Some(format!("w{:x}-{hex}", info.VolumeSerialNumber))
    } else {
        let mut by = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: gültiger Griff, Zeiger auf lokale Struktur
        unsafe { GetFileInformationByHandle(handle, &raw mut by) }.ok().filter(|()| by.nFileIndexHigh != 0 || by.nFileIndexLow != 0).map(|()| format!("w{:x}-{:x}{:08x}", by.dwVolumeSerialNumber, by.nFileIndexHigh, by.nFileIndexLow))
    };
    // SAFETY: Griff aus CreateFileW
    let _ = unsafe { CloseHandle(handle) };
    id
}

#[cfg(unix)]
pub fn dir_id(_path: &Path, meta: &std::fs::Metadata) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    (meta.ino() != 0).then(|| format!("u{:x}-{:x}", meta.dev(), meta.ino()))
}

#[cfg(not(any(windows, unix)))]
pub fn dir_id(_path: &Path, _meta: &std::fs::Metadata) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-projects-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// „Dieser PC“: ein Laufwerk wird nur beim Öffnen gelesen – erlaubt, aber ohne Ort (kein Index, kein Wächter) und
    /// ohne die Ablage darauf zu schlucken
    #[test]
    fn browse_roots_are_allowed_but_not_places() {
        let dir = temp("browse");
        std::fs::create_dir_all(dir.join("Benutzer/OneDrive/Ablage")).unwrap();
        let roots = Roots::default();
        roots.set_with(
            HashMap::from([("drive".to_string(), dir.clone()), ("company".to_string(), dir.join("Benutzer/OneDrive/Ablage"))]),
            std::collections::HashSet::from(["drive".to_string()]),
        );
        let layout = roots.layout();
        assert_eq!(layout.places().len(), 1, "nur die Ablage ist ein Ort");
        assert!(layout.role("drive").is_none());
        assert_eq!(layout.role("company").unwrap().prefix, "", "die Ablage bleibt ihr eigener Ort, nicht Unterordner des Laufwerks");
        assert!(roots.check(&dir.join("Fotos/a.jpg")).is_ok(), "auf dem Laufwerk darf gearbeitet werden");
        assert!(roots.is_browse(&dir));
        assert!(!roots.is_browse(&dir.join("Benutzer/OneDrive/Ablage")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Kopieren auf den Stick zählt mit und überschreibt nie
    #[test]
    fn copies_count_bytes_and_never_overwrite() {
        use std::sync::atomic::Ordering;
        let dir = temp("counted");
        std::fs::create_dir_all(dir.join("quelle/Pläne")).unwrap();
        std::fs::write(dir.join("quelle/Pläne/a.pdf"), [1u8; 1000]).unwrap();
        std::fs::write(dir.join("quelle/b.txt"), [2u8; 24]).unwrap();
        let before = COPIED.load(Ordering::Relaxed);
        copy_recursive(&dir.join("quelle"), &dir.join("stick/quelle")).unwrap();
        assert!(COPIED.load(Ordering::Relaxed) - before >= 1024);
        assert_eq!(std::fs::read(dir.join("stick/quelle/Pläne/a.pdf")).unwrap().len(), 1000);
        std::fs::write(dir.join("stick/b.txt"), "vorhanden").unwrap();
        assert!(copy_recursive(&dir.join("quelle/b.txt"), &dir.join("stick/b.txt")).is_err());
        assert_eq!(std::fs::read_to_string(dir.join("stick/b.txt")).unwrap(), "vorhanden");
        // in Stücken (große Datei): gleicher Inhalt, Änderungszeit bleibt, Vorhandenes bleibt unangetastet
        copy_file_chunked_from(&dir.join("quelle/Pläne/a.pdf"), &dir.join("stick/gross.pdf"), 10).unwrap();
        assert_eq!(std::fs::read(dir.join("stick/gross.pdf")).unwrap(), vec![1u8; 1000]);
        let m = |p: &Path| std::fs::metadata(p).unwrap().modified().unwrap();
        assert_eq!(m(&dir.join("stick/gross.pdf")), m(&dir.join("quelle/Pläne/a.pdf")));
        assert!(copy_file_chunked_from(&dir.join("quelle/b.txt"), &dir.join("stick/b.txt"), 1).is_err());
        assert_eq!(std::fs::read_to_string(dir.join("stick/b.txt")).unwrap(), "vorhanden");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Abbrechen: keine halbe Datei, kein halber Ordner am Ziel, die Quelle eines Verschiebens bleibt; fertige Kopien
    /// hinterlassen keine Zwischendatei
    #[test]
    fn cancelled_copies_leave_nothing_behind() {
        let dir = temp("cancelled");
        std::fs::create_dir_all(dir.join("quelle/Pläne")).unwrap();
        std::fs::write(dir.join("quelle/Pläne/a.pdf"), [1u8; 1000]).unwrap();
        std::fs::write(dir.join("quelle/b.txt"), [2u8; 24]).unwrap();
        let parts = |p: &Path| std::fs::read_dir(p).map(|r| r.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".bergwork-part")).count()).unwrap_or(0);
        with_cancel(|| {
            TOKEN.with(|t| t.borrow().as_ref().unwrap().store(true, std::sync::atomic::Ordering::Relaxed));
            let error = copy_tree(&dir.join("quelle"), &dir.join("stick/quelle")).unwrap_err();
            assert_eq!(error.to_string(), CANCELLED);
            assert!(!dir.join("stick/quelle").exists(), "halber Ordner entfernt");
            assert!(copy_file_chunked_from(&dir.join("quelle/Pläne/a.pdf"), &dir.join("stick/a.pdf"), 10).is_err());
            assert!(!dir.join("stick/a.pdf").exists());
            assert_eq!(parts(&dir.join("stick")), 0);
            std::fs::create_dir_all(dir.join("stick")).unwrap();
            assert!(copy_tree(&dir.join("quelle"), &dir.join("stick/quelle")).is_err());
            assert!(dir.join("quelle/Pläne/a.pdf").exists(), "Quelle bleibt");
        });
        // ohne Abbruch: fertig, ohne Zwischendatei; ein Fehler mitten im Ordner entfernt die halbe Kopie
        copy_tree(&dir.join("quelle"), &dir.join("stick/ok")).unwrap();
        assert_eq!(parts(&dir.join("stick/ok/Pläne")), 0);
        assert_eq!(std::fs::read(dir.join("stick/ok/Pläne/a.pdf")).unwrap().len(), 1000);
        // Ziel existiert schon: nichts angefasst
        std::fs::create_dir_all(dir.join("stick/da")).unwrap();
        std::fs::write(dir.join("stick/da/x.txt"), "bleibt").unwrap();
        assert!(copy_tree(&dir.join("quelle"), &dir.join("stick/da")).is_err());
        assert_eq!(std::fs::read_to_string(dir.join("stick/da/x.txt")).unwrap(), "bleibt");
        // abgebrochenes Abbrechen-Zeichen gilt nur für den eigenen Lauf: danach kopiert apply wieder
        assert!(check_cancel().is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn roots_for(dir: &Path) -> Roots {
        let roots = Roots::default();
        roots.set(HashMap::from([("r".to_string(), dir.to_path_buf())]));
        roots
    }

    #[test]
    fn checks_paths_lexically() {
        let root = if cfg!(windows) { PathBuf::from(r"C:\Ablage\Projekte") } else { PathBuf::from("/ablage/projekte") };
        assert!(inside(&root.join("26-014").join("plan.pdf"), &root));
        assert!(inside(&root, &root));
        assert!(!inside(&root.join("..").join("geheim"), &root));
        assert!(!inside(root.parent().unwrap(), &root));
        assert!(!inside(Path::new("relativ/plan.pdf"), &root));
    }

    #[test]
    fn scans_metadata_only_and_skips_junk() {
        let dir = temp("scan");
        std::fs::create_dir_all(dir.join("01_Eingang/Fotos")).unwrap();
        std::fs::write(dir.join("01_Eingang/notiz.txt"), "hallo").unwrap();
        std::fs::write(dir.join("01_Eingang/Fotos/a.jpg"), [0u8; 10]).unwrap();
        std::fs::write(dir.join("~$plan.docx"), "lock").unwrap();
        std::fs::write(dir.join("desktop.ini"), "x").unwrap();
        let mut entries = scan(&dir, None, None).unwrap().unwrap();
        entries.sort_by(|a, b| a.rel.cmp(&b.rel));
        let rels: Vec<_> = entries.iter().map(|e| (e.rel.as_str(), e.kind)).collect();
        assert_eq!(rels, vec![("01_Eingang", "folder"), ("01_Eingang/Fotos", "folder"), ("01_Eingang/Fotos/a.jpg", "file"), ("01_Eingang/notiz.txt", "file")]);
        assert_eq!(entries[3].size, 5);
        assert_eq!(entries[2].size, 10);
        let json = serde_json::to_string(&entries).unwrap();
        assert!(!json.contains("hallo") && !json.contains("text"), "keine Inhalte im Ergebnis: {json}");
        let sub = scan(&dir, Some("01_Eingang/Fotos"), None).unwrap().unwrap();
        assert_eq!(sub.iter().map(|e| e.rel.as_str()).collect::<Vec<_>>(), vec!["01_Eingang/Fotos/a.jpg"]);
        let shallow = scan(&dir, None, Some(1)).unwrap().unwrap();
        assert_eq!(shallow.len(), 1);
        assert!(scan(&dir.join("fehlt"), None, None).unwrap().is_none());
        assert!(scan(&dir, Some("../x"), None).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #235: Ordner ohne Rechte (Windows `System Volume Information`, os error 5) – Unix mit Rechten 000 simuliert.
    /// Darin wird nicht abgebrochen, der Ordner trägt `denied`; ihn selbst einzulesen ist ein Rechte-Fehler.
    #[cfg(unix)]
    #[test]
    fn denied_folders_are_marked_and_skipped() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp("denied");
        std::fs::create_dir_all(dir.join("Gesperrt/innen")).unwrap();
        std::fs::create_dir_all(dir.join("System")).unwrap();
        std::fs::create_dir_all(dir.join("Offen")).unwrap();
        std::fs::write(dir.join("Offen/a.txt"), "a").unwrap();
        for name in ["Gesperrt", "System"] {
            std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o000)).unwrap();
        }
        // als root wirken Rechte nicht: dann nichts zu prüfen
        if std::fs::read_dir(dir.join("Gesperrt")).is_ok() {
            eprintln!("läuft mit Rechten über allem, übersprungen");
        } else {
            let denied = |all: &[ScanEntry]| all.iter().filter(|e| e.denied).map(|e| e.rel.clone()).collect::<Vec<_>>();
            // ganz einlesen: gesperrte übersprungen und markiert, der Rest vollständig
            let mut all = scan(&dir, None, None).unwrap().unwrap();
            all.sort_by(|a, b| a.rel.cmp(&b.rel));
            assert_eq!(all.iter().map(|e| e.rel.as_str()).collect::<Vec<_>>(), ["Gesperrt", "Offen", "Offen/a.txt", "System"]);
            assert_eq!(denied(&all), ["Gesperrt", "System"]);
            // eine Ebene: nur versteckte/System-Ordner werden vorab geprüft (Windows-Attribute simuliert)
            let system = |p: &Path, _: &std::fs::Metadata| if p.file_name().is_some_and(|n| n == "System") { attr::HIDDEN | attr::SYSTEM } else { 0 };
            let one = scan_with(&dir, None, Some(1), &system).unwrap().unwrap();
            assert_eq!(denied(&one), ["System"]);
            assert!(one.iter().find(|e| e.rel == "System").unwrap().hidden == cfg!(windows));
            // den gesperrten Ordner selbst einlesen: Rechte-Fehler (die Seite zeigt „Kein Zugriff“)
            let err = scan(&dir, Some("Gesperrt"), Some(1)).expect_err("Rechte-Fehler");
            assert!(is_denied(&err), "{err}");
            let json = serde_json::to_string(&one).unwrap();
            assert!(json.contains("\"denied\":true") && json.matches("denied").count() == 1, "{json}");
        }
        for name in ["Gesperrt", "System"] {
            std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #235: unter „Dieser PC“ fallen geschützte Systemdateien (versteckt + System) samt Inhalt weg, nur Versteckte bleiben
    #[test]
    fn protected_system_entries_are_left_out() {
        let e = |rel: &str, hidden: bool, protected: bool| ScanEntry { rel: rel.into(), kind: "folder", size: 0, mtime_ms: 0, birthtime_ms: 0, cloud: None, hidden, denied: false, protected };
        let all = vec![e("$Recycle.Bin", true, true), e("$Recycle.Bin/S-1-5-21", true, true), e("$Recycle.Bin/x", false, false), e("ProgramData", true, false), e("Projekte", false, false), e("pagefile.sys", true, true), e("$Recycle.Binär", false, false)];
        let left: Vec<String> = without_protected(all).into_iter().map(|x| x.rel).collect();
        assert_eq!(left, ["ProgramData", "Projekte", "$Recycle.Binär"]);
        // nichts Geschütztes: unverändert, ohne Kopie
        assert_eq!(without_protected(vec![e("A", false, false)]).len(), 1);
        // Attribute: nur beide zusammen sind geschützt (Windows)
        assert_eq!(is_protected(attr::HIDDEN | attr::SYSTEM), cfg!(windows));
        assert!(!is_protected(attr::HIDDEN) && !is_protected(attr::SYSTEM));
        // nur für Rust: nie an die Seite
        let json = serde_json::to_string(&e("A", false, true)).unwrap();
        assert!(!json.contains("protected"), "{json}");
    }

    /// Windows-Prüfung #235 (ssh win, `--ignored --nocapture`, als eingeschränkter Benutzer): Laufwerk C: wie unter
    /// „Dieser PC“ – nur lesen. Oberste Ebene liest durch und markiert geschützte Systemordner; `System Volume
    /// Information` selbst ist ein Rechte-Fehler; mit `without_protected` sind die geschützten weg.
    #[cfg(windows)]
    #[test]
    #[ignore = "nur unter Windows von Hand: liest C:\\"]
    fn real_protected_system_folders() {
        let c = Path::new("C:\\");
        let top = scan(c, None, Some(1)).unwrap().unwrap();
        for e in top.iter().filter(|e| e.kind == "folder" && (e.hidden || e.denied)) {
            println!("{:<32} hidden={} denied={}", e.rel, e.hidden, e.denied);
        }
        let svi = top.iter().find(|e| e.rel.eq_ignore_ascii_case("System Volume Information")).expect("System Volume Information");
        assert!(svi.denied);
        for rel in ["System Volume Information", "$Recycle.Bin", "Config.Msi", "Recovery"] {
            match scan(c, Some(rel), Some(1)) {
                Ok(Some(list)) => println!("{rel}: lesbar, {} Einträge", list.len()),
                Ok(None) => println!("{rel}: fehlt"),
                Err(e) => println!("{rel}: {e} (denied={})", is_denied(&e)),
            }
        }
        assert!(scan(c, Some("System Volume Information"), Some(1)).is_err_and(|e| is_denied(&e)));
        // wie der Explorer (geschützte Systemdateien ausgeblendet): unter „Dieser PC“ weg, nur Versteckte bleiben
        let shown = without_protected(scan(c, None, Some(1)).unwrap().unwrap());
        let names: Vec<&str> = shown.iter().map(|e| e.rel.as_str()).collect();
        println!("Dieser PC › C:: {names:?}");
        for gone in ["$Recycle.Bin", "System Volume Information", "Recovery", "Config.Msi", "pagefile.sys"] {
            assert!(!names.iter().any(|n| n.eq_ignore_ascii_case(gone)), "{gone} sichtbar");
        }
        assert!(names.iter().any(|n| n.eq_ignore_ascii_case("Windows")) && names.iter().any(|n| n.eq_ignore_ascii_case("Users")));
    }

    /// OneDrive „Dateien bei Bedarf“ simuliert: Attribute je Name. Nicht lesbare Dateien (Rechte 000) beweisen, dass
    /// der Scan keine Datei öffnet; ein nicht befüllter Online-Ordner wird nicht betreten.
    #[test]
    fn marks_placeholders_and_never_opens_files() {
        let dir = temp("placeholder");
        std::fs::create_dir_all(dir.join("Pläne/Archiv")).unwrap();
        std::fs::write(dir.join("Pläne/Archiv/alt.dwg"), "x").unwrap();
        std::fs::write(dir.join("Pläne/online.txt"), "geheimer inhalt").unwrap();
        std::fs::write(dir.join("Pläne/lokal.txt"), "lokal").unwrap();
        std::fs::write(dir.join("Pläne/immer.pdf"), "pdf").unwrap();
        #[cfg(unix)]
        for name in ["online.txt", "lokal.txt", "immer.pdf"] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.join("Pläne").join(name), std::fs::Permissions::from_mode(0o000)).unwrap();
        }
        let simulated = |path: &Path, _: &std::fs::Metadata| -> u32 {
            match path.file_name().and_then(|n| n.to_str()) {
                Some("online.txt") => attr::RECALL_ON_DATA_ACCESS | attr::UNPINNED,
                Some("immer.pdf") => attr::PINNED,
                Some("Archiv") => attr::RECALL_ON_OPEN | attr::OFFLINE,
                _ => 0,
            }
        };
        let mut entries = scan_with(&dir, None, None, &simulated).unwrap().unwrap();
        entries.sort_by(|a, b| a.rel.cmp(&b.rel));
        let got: Vec<_> = entries.iter().map(|e| (e.rel.as_str(), e.cloud)).collect();
        assert_eq!(
            got,
            vec![
                ("Pläne", None),
                ("Pläne/Archiv", Some(Cloud::Online)),
                ("Pläne/immer.pdf", Some(Cloud::Pinned)),
                ("Pläne/lokal.txt", None),
                ("Pläne/online.txt", Some(Cloud::Online)),
            ],
            "Archiv (nicht befüllt) wird nicht betreten"
        );
        let json = serde_json::to_string(&entries).unwrap();
        assert!(json.contains(r#""cloud":"online""#) && !json.contains("geheimer"));
        assert_eq!(is_hidden(attr::HIDDEN), cfg!(windows), "versteckt nur nach Windows-Attribut");
        assert_eq!(is_hidden(attr::SYSTEM | attr::PINNED), cfg!(windows));
        assert!(!is_hidden(attr::PINNED | attr::RECALL_ON_DATA_ACCESS));
        assert_eq!(cloud_of(attr::OFFLINE), Some(Cloud::Online));
        assert_eq!(cloud_of(attr::UNPINNED), None, "freigebbar, aber lokal vorhanden");
        #[cfg(unix)]
        for name in ["online.txt", "lokal.txt", "immer.pdf"] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.join("Pläne").join(name), std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn applies_folder_operations_inside_the_roots_only() {
        let dir = temp("ops");
        let roots = roots_for(&dir);
        let trash = Trash::load(dir.join("trash-index.json.test"));
        let results = apply(
            vec![
                Op::Mkdir { path: dir.join("A/B") },
                Op::Move { from: dir.join("A"), to: dir.join("C") },
                Op::Copy { from: dir.join("C"), to: dir.join("D") },
                Op::Mkdir { path: std::env::temp_dir().join("bergwork-ausserhalb") },
                Op::Move { from: dir.join("C"), to: dir.join("D") },
            ],
            &roots,
            &trash,
        );
        assert!(results[..3].iter().all(|r| r.ok), "{results:?}");
        assert!(dir.join("C/B").is_dir() && dir.join("D/B").is_dir() && !dir.join("A").exists());
        assert!(!results[3].ok && results[3].error.as_deref().unwrap().contains("außerhalb"));
        assert!(!results[4].ok, "vorhandenes Ziel wird nicht überschrieben");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #334: Ordner der Ablage weg (OneDrive hat die Synchronisierung umgehängt) – nichts darin anlegen, auch keinen
    /// Elternordner; die Ablage selbst bleibt weg
    #[test]
    fn folder_state_only_for_entered_folders_and_tells_why() {
        let dir = std::env::temp_dir().join(format!("bw-stand-{}", std::process::id()));
        let (ablage, haupt) = (dir.join("Projekt"), dir.join("Haupt"));
        std::fs::create_dir_all(&ablage).unwrap();
        std::fs::create_dir_all(haupt.join("Innen")).unwrap();
        let roots = Roots::default();
        roots.set(HashMap::from([("root:p".to_string(), ablage.clone())]));
        roots.set_state_only(vec![haupt.clone()]);
        assert!(roots.is_entered(&ablage) && roots.is_entered(&haupt));
        // Grenze: nichts darin, nichts darüber, nichts daneben; der Ordner der Hauptablage bleibt unlesbar
        assert!(!roots.is_entered(&haupt.join("Innen")) && !roots.is_entered(&dir) && !roots.is_entered(&haupt.join("..").join("Projekt")));
        assert!(!roots.contains(&haupt));
        assert_eq!(folder_state(&haupt), FolderState::Da);
        std::fs::remove_dir_all(&haupt).unwrap();
        assert_eq!(folder_state(&haupt), FolderState::Fehlt);
        std::fs::write(&haupt, "x").unwrap();
        assert_eq!(folder_state(&haupt), FolderState::Fehlt, "Datei statt Ordner");
        std::fs::remove_dir_all(&dir).unwrap();
        let away = if cfg!(windows) { r"\\?\Volume{00000000-0000-0000-0000-000000000398}\Projekte" } else { "/run/media/niemand/STICK-398/Projekte" };
        assert_eq!(folder_state(Path::new(away)), FolderState::Laufwerk);
        assert_eq!(state_of_error(&std::io::Error::from(std::io::ErrorKind::PermissionDenied), true), FolderState::Zugriff);
        assert_eq!(state_of_error(&std::io::Error::from(std::io::ErrorKind::TimedOut), true), FolderState::Unbekannt);
    }

    #[test]
    fn creates_nothing_when_the_storage_folder_is_gone() {
        let dir = temp("root-missing");
        let ablage = dir.join("Projekte/P1");
        std::fs::create_dir_all(&ablage).unwrap();
        let roots = Roots::default();
        roots.set(HashMap::from([("company".to_string(), dir.join("Projekte")), ("p1".to_string(), ablage.clone())]));
        let trash = Trash::load(dir.join("trash-index.json.test"));
        std::fs::create_dir_all(dir.join("quelle")).unwrap();
        std::fs::remove_dir_all(&ablage).unwrap();
        let results = apply(
            vec![
                Op::Mkdir { path: ablage.join("Mails/2026-12-17") },
                Op::Copy { from: dir.join("Projekte/x"), to: ablage.join("Kopie") },
                Op::Move { from: dir.join("Projekte/y"), to: ablage.join("y") },
                Op::Mkdir { path: dir.join("Projekte/Neu") },
            ],
            &roots,
            &trash,
        );
        for r in &results[..3] {
            assert!(!r.ok && r.error.as_deref() == Some(ROOT_MISSING), "{r:?}");
        }
        assert!(!ablage.exists(), "die fehlende Ablage entsteht nicht neu");
        assert!(results[3].ok, "in der vorhandenen Ablage darüber geht es weiter: {:?}", results[3]);
        assert!(roots.check_present(&ablage.join("a.pdf")).is_err());
        assert!(roots.check_present(&dir.join("Projekte/a.pdf")).is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn renames_case_only() {
        let dir = temp("case");
        std::fs::write(dir.join("plan.pdf"), "x").unwrap();
        move_path(&dir.join("plan.pdf"), &dir.join("Plan.pdf")).unwrap();
        assert!(std::fs::read_dir(&dir).unwrap().any(|e| e.unwrap().file_name() == "Plan.pdf"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #296: Hineingezogenes behält die Änderungszeit der Quelle; ohne Angabe bleibt es die Zeit des Schreibens
    #[test]
    fn replace_file_keeps_given_modified_time() {
        let dir = temp("mtime296");
        let at = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_764_490_980_000);
        replace_file_at(&dir.join("DFK GK3.dxf"), b"0\nSECTION", Some(at)).unwrap();
        assert_eq!(std::fs::metadata(dir.join("DFK GK3.dxf")).unwrap().modified().unwrap(), at);
        assert_eq!(stamp_of(&dir.join("DFK GK3.dxf")).unwrap().mtime_ms, 1_764_490_980_000);
        replace_file(&dir.join("neu.txt"), b"x").unwrap();
        let age = std::time::SystemTime::now().duration_since(std::fs::metadata(dir.join("neu.txt")).unwrap().modified().unwrap()).unwrap_or_default();
        assert!(age.as_secs() < 60);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #296 (Unterordner machten beim Kopieren Probleme, auch aus dem Explorer heraus): tiefe Ordner mit leeren
    /// Unterordnern, Umlauten, gleichen Namen auf mehreren Ebenen und einem Pfad über 260 Zeichen (Windows MAX_PATH) –
    /// anlegen, kopieren und verschieben bringen den Baum vollständig mit, nichts bleibt halb liegen
    #[test]
    fn deep_trees_with_empty_folders_umlauts_and_long_paths_296() {
        let dir = temp("deep296");
        let roots = roots_for(&dir);
        let trash = Trash::load(dir.join("trash-index.json.test"));
        // Vorlage: 01_Planung/02_Grundlagen/…; ein Zweig lang genug für über 260 Zeichen ab dem Laufwerk
        let long = (1..=9).map(|i| format!("{i:02}_Unterordner mit langem Namen äöü")).collect::<Vec<_>>().join("/");
        let src = dir.join("Quelle 26192");
        let made = apply(
            vec![
                Op::Mkdir { path: src.join("01_Planung/Leer") },
                Op::Mkdir { path: src.join("02_Pläne/Übersicht/Leer") },
                Op::Mkdir { path: src.join(&long) },
                Op::Mkdir { path: src.join("02_Pläne/02_Pläne/02_Pläne") },
            ],
            &roots,
            &trash,
        );
        assert!(made.iter().all(|r| r.ok), "{made:?}");
        assert!(src.join(&long).to_string_lossy().len() > 260 || cfg!(not(windows)), "Pfad über MAX_PATH");
        std::fs::write(src.join(&long).join("Messung ß.dxf"), b"0\nSECTION").unwrap();
        std::fs::write(src.join("02_Pläne/Plan.pdf"), b"%PDF oben").unwrap();
        std::fs::write(src.join("02_Pläne/02_Pläne/Plan.pdf"), b"%PDF mitte").unwrap();
        std::fs::write(src.join("02_Pläne/02_Pläne/02_Pläne/Plan.pdf"), b"%PDF unten").unwrap();
        let tree = |root: &Path| {
            let mut out = Vec::new();
            let mut stack = vec![root.to_path_buf()];
            while let Some(d) = stack.pop() {
                for e in std::fs::read_dir(&d).unwrap() {
                    let e = e.unwrap();
                    let rel = e.path().strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                    if e.file_type().unwrap().is_dir() {
                        out.push(format!("{rel}/"));
                        stack.push(e.path());
                    } else {
                        out.push(format!("{rel}={}", String::from_utf8_lossy(&std::fs::read(e.path()).unwrap())));
                    }
                }
            }
            out.sort();
            out
        };
        let want = tree(&src);
        assert_eq!(want.iter().filter(|x| x.ends_with("Leer/")).count(), 2, "leere Ordner zählen mit");
        // kopieren (in einen Unterordner mit Umlaut) und verschieben (in einen gleichnamigen Elternordner)
        let copy = dir.join("Ziel ä/Quelle 26192");
        let moved = dir.join("Quelle 26192 verschoben/Quelle 26192");
        let r = apply(vec![Op::Copy { from: src.clone(), to: copy.clone() }], &roots, &trash);
        assert!(r[0].ok, "{r:?}");
        assert_eq!(tree(&copy), want);
        let r = apply(vec![Op::Move { from: src.clone(), to: moved.clone() }], &roots, &trash);
        assert!(r[0].ok, "{r:?}");
        assert_eq!(tree(&moved), want);
        assert!(!src.exists());
        // zweite Kopie auf denselben Namen: abgelehnt, die erste bleibt ganz
        let r = apply(vec![Op::Copy { from: moved.clone(), to: copy.clone() }], &roots, &trash);
        assert!(!r[0].ok);
        assert_eq!(tree(&copy), want);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn replaces_files_atomically() {
        let dir = temp("write");
        let file = dir.join("sub/a.txt");
        replace_file(&file, b"eins").unwrap();
        replace_file(&file, b"zwei").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"zwei");
        assert_eq!(std::fs::read_dir(dir.join("sub")).unwrap().count(), 1, "keine Zwischendatei bleibt liegen");
        assert_eq!(stamp_of(&file).unwrap().size, 4);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// „Projekt löschen…“ (#135): nur eine angemeldete Projektwurzel, nie eine Ablage, nichts mit Wurzel darin, nichts in
    /// OneDrive; ohne Papierkorb endgültig nur mit `permanent`, voller Papierkorb nie
    #[test]
    fn project_folder_goes_to_trash_only_on_its_own_path() {
        let dir = temp("projectdel");
        let main = dir.join("Hauptablage");
        for p in ["Alpha/Plan", "Beta/Tief/Als Projekt", "Gamma", "OneDrive/Delta"] {
            std::fs::create_dir_all(main.join(p)).unwrap();
        }
        std::fs::write(main.join("Alpha/Plan/a.pdf"), "x").unwrap();
        let roots = Roots::default();
        roots.set(HashMap::from([
            ("root:company".to_string(), main.clone()),
            ("root:p-alpha".to_string(), main.join("Alpha")),
            ("root:p-beta".to_string(), main.join("Beta")),
            ("root:p-tief".to_string(), main.join("Beta/Tief/Als Projekt")),
            ("root:p-delta".to_string(), main.join("OneDrive/Delta")),
        ]));
        let sync = vec![main.join("OneDrive")];
        let trashed = std::cell::RefCell::new(Vec::<PathBuf>::new());
        let bin = |p: &Path| {
            trashed.borrow_mut().push(p.to_path_buf());
            Ok(())
        };
        let refused = |p: &Path| trash_project_folder_with(p, true, &roots, &sync, &bin).unwrap_err();
        // keine Projektwurzel, Ablage, Laufwerk, Ordner mit weiterer Wurzel, OneDrive
        assert!(refused(&main).contains("Projektordner") || refused(&main).contains("project folder"));
        assert!(!refused(&main.join("Gamma")).is_empty());
        assert!(!refused(&main.join("Beta")).is_empty());
        assert!(!refused(&main.join("OneDrive/Delta")).is_empty());
        assert!(!refused(&main.join("Alpha/Plan")).is_empty());
        assert!(!refused(&main.join("Alpha/../Gamma")).is_empty());
        assert!(trashed.borrow().is_empty());
        // Projektwurzel: in den Papierkorb
        assert_eq!(trash_project_folder_with(&main.join("Alpha"), false, &roots, &sync, &bin), Ok(ProjectTrashed { purged: false }));
        assert_eq!(trashed.borrow().as_slice(), [main.join("Alpha")]);
        // „Als Projekt“ tiefer: eigene Wurzel, nichts darin
        assert!(trash_project_folder_with(&main.join("Beta/Tief/Als Projekt"), false, &roots, &sync, &bin).is_ok());
        // ohne Papierkorb: ohne `permanent` nichts, Grund lesbar; voller Papierkorb nie; mit `permanent` endgültig
        let no_bin = |_: &Path| Err(Refused::NoBin(String::new()));
        let full = |_: &Path| Err(Refused::Failed("Papierkorb voll".into()));
        let e = trash_project_folder_with(&main.join("Alpha"), false, &roots, &sync, &no_bin).unwrap_err();
        assert!(e.contains("Papierkorb") || e.contains("recycle bin"), "{e}");
        assert!(main.join("Alpha/Plan/a.pdf").exists());
        assert_eq!(trash_project_folder_with(&main.join("Alpha"), true, &roots, &sync, &full).unwrap_err(), "Papierkorb voll");
        assert!(main.join("Alpha/Plan/a.pdf").exists());
        assert_eq!(trash_project_folder_with(&main.join("Alpha"), true, &roots, &sync, &no_bin), Ok(ProjectTrashed { purged: true }));
        assert!(!main.join("Alpha").exists() && main.join("Gamma").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Umbenennen und Verschieben auf demselben Laufwerk behält die Kennung, ein neuer Ordner bekommt eine andere
    #[test]
    fn dir_id_survives_rename() {
        let dir = temp("dirid");
        std::fs::create_dir_all(dir.join("A/Unter")).unwrap();
        std::fs::create_dir_all(dir.join("B")).unwrap();
        let id = |p: &Path| dir_id(p, &std::fs::metadata(p).unwrap());
        let a = id(&dir.join("A")).expect("Kennung");
        assert_ne!(Some(a.clone()), id(&dir.join("B")));
        std::fs::rename(dir.join("A"), dir.join("A neu")).unwrap();
        assert_eq!(id(&dir.join("A neu")), Some(a.clone()));
        std::fs::rename(dir.join("A neu"), dir.join("B/A")).unwrap();
        assert_eq!(id(&dir.join("B/A")), Some(a));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Echtes Laufwerk (von Hand unter Windows, #135): `BW_PROJ_DIR` = Ort mit Papierkorb (festes Laufwerk),
    /// `BW_PROJ_NOBIN_DIR` = Ort ohne (Netzfreigabe, verbundenes Laufwerk). Prüft: Ordner-ID übersteht Umbenennen und
    /// Verschieben; Projektordner in den Papierkorb (wiederherstellbar) bzw. ohne Papierkorb nur mit `permanent`; nie
    /// die Hauptablage. Ohne die Variablen tut der Test nichts.
    #[test]
    #[ignore = "von Hand: BW_PROJ_DIR bzw. BW_PROJ_NOBIN_DIR setzen"]
    fn real_drive_project_folder() {
        let run = |dir: PathBuf, bin: bool| {
            let main = dir.join(format!("bw-proj-{}", std::process::id()));
            std::fs::create_dir_all(main.join("Alpha/Plan")).unwrap();
            std::fs::create_dir_all(main.join("Gruppe")).unwrap();
            std::fs::write(main.join("Alpha/Plan/a.txt"), "x").unwrap();
            let id = |p: &Path| dir_id(p, &std::fs::metadata(p).unwrap());
            let before = id(&main.join("Alpha")).expect("Ordner-ID");
            std::fs::rename(main.join("Alpha"), main.join("Alpha umbenannt")).unwrap();
            let renamed = id(&main.join("Alpha umbenannt"));
            std::fs::rename(main.join("Alpha umbenannt"), main.join("Gruppe/Alpha")).unwrap();
            let moved = id(&main.join("Gruppe/Alpha"));
            println!("{}: Ordner-ID {before} → umbenannt {renamed:?} → verschoben {moved:?}; has_bin {}", dir.display(), os_trash::has_bin(&main));
            assert_eq!(renamed.as_deref(), Some(before.as_str()));
            assert_eq!(moved.as_deref(), Some(before.as_str()));
            assert_eq!(os_trash::has_bin(&main), bin);
            let project = main.join("Gruppe/Alpha");
            let roots = Roots::default();
            roots.set(HashMap::from([("root:company".to_string(), main.clone()), ("root:p-alpha".to_string(), project.clone())]));
            // nie die Hauptablage
            assert!(trash_project_folder(&main, true, &roots).is_err());
            assert!(main.exists());
            if bin {
                let r = trash_project_folder(&project, false, &roots);
                println!("mit Papierkorb: {r:?}");
                assert_eq!(r, Ok(ProjectTrashed { purged: false }));
                assert!(!project.exists());
                let listed = trash::os_limited::list().unwrap().into_iter().any(|i| i.name.to_string_lossy() == "Alpha" && same_path(&i.original_parent, &main.join("Gruppe")));
                println!("im Papierkorb: {listed}");
                assert!(listed);
            } else {
                let r = trash_project_folder(&project, false, &roots);
                println!("ohne Papierkorb, nicht endgültig: {r:?}");
                assert!(r.is_err() && project.join("Plan/a.txt").exists());
                let r = trash_project_folder(&project, true, &roots);
                println!("ohne Papierkorb, endgültig: {r:?}");
                assert_eq!(r, Ok(ProjectTrashed { purged: true }));
                assert!(!project.exists());
            }
            std::fs::remove_dir_all(&main).unwrap();
        };
        if let Some(dir) = std::env::var_os("BW_PROJ_DIR").map(PathBuf::from) {
            run(dir, true);
        }
        if let Some(dir) = std::env::var_os("BW_PROJ_NOBIN_DIR").map(PathBuf::from) {
            run(dir, false);
        }
    }

    #[test]
    fn folder_stats_counts_files() {
        let dir = temp("stats");
        std::fs::create_dir_all(dir.join("P/a/b")).unwrap();
        std::fs::write(dir.join("P/a/b/x.txt"), "12345").unwrap();
        std::fs::write(dir.join("P/y.txt"), "123").unwrap();
        let roots = roots_for(&dir);
        let st = folder_stats(&dir.join("P"), &roots).unwrap();
        assert_eq!((st.files, st.bytes, st.capped), (2, 8, false));
        assert!(folder_stats(Path::new("/elsewhere"), &roots).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// „Als Projekt“ (23.11.2026): eine Wurzel und was eine enthält, geht nie in den Papierkorb
    #[test]
    fn never_trashes_a_root() {
        let dir = temp("rootguard");
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("Projekt/Plan")).unwrap();
        let roots = Roots::default();
        roots.set(HashMap::from([("r".to_string(), root.clone()), ("p".to_string(), root.join("Projekt"))]));
        let trash = Trash::load(dir.join("trash-index.json"));
        let r = apply(vec![Op::Trash { id: "f1".into(), path: root.join("Projekt"), members: vec![], confirmed: true, permanent: false }], &roots, &trash);
        assert!(!r[0].ok, "{r:?}");
        assert!(root.join("Projekt/Plan").exists());
        let r = apply(vec![Op::Trash { id: "f0".into(), path: root.clone(), members: vec![], confirmed: true, permanent: false }], &roots, &trash);
        assert!(!r[0].ok, "{r:?}");
        assert!(root.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Unternehmensablage = Bibliothek (0.1.20): ihre Wurzel und die Hauptablage darin werden nie verschoben; ein
    /// Projektordner schon, ein gewöhnlicher Ordner auch
    #[test]
    fn never_moves_a_storage_root() {
        let dir = temp("moveguard");
        let lib = dir.join("bibliothek");
        std::fs::create_dir_all(lib.join("Extern/Projekte/26-014/Plan")).unwrap();
        std::fs::create_dir_all(lib.join("Intern/Alt")).unwrap();
        let roots = Roots::default();
        roots.set(HashMap::from([("root:company".to_string(), lib.clone()), ("root:p-26-014".to_string(), lib.join("Extern/Projekte/26-014"))]));
        let trash = Trash::load(dir.join("trash-index.json"));
        let mv = |from: PathBuf, to: PathBuf| apply(vec![Op::Move { from, to }], &roots, &trash);
        // die Hauptablage (enthält Projektordner) und ihr Elternordner
        assert!(!mv(lib.join("Extern/Projekte"), lib.join("Intern/Projekte"))[0].ok);
        assert!(!mv(lib.join("Extern"), lib.join("Intern/Extern"))[0].ok);
        assert!(lib.join("Extern/Projekte/26-014/Plan").exists());
        // die Bibliothekswurzel selbst (Pfad liegt in keiner Wurzel außerhalb → schon die Prüfung lehnt ab)
        assert!(!mv(lib.clone(), dir.join("weg"))[0].ok);
        assert!(lib.exists());
        // Projektordner und gewöhnliche Ordner: wie bisher
        assert!(mv(lib.join("Intern/Alt"), lib.join("Intern/Archiv"))[0].ok);
        let r = mv(lib.join("Extern/Projekte/26-014"), lib.join("Extern/Projekte/26-014 Neubau"));
        assert!(r[0].ok, "{r:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// „Dieser PC“ (Sicherheitsprüfung 0.1.20): ein Ordner mit Ablage darin bzw. der Sync-Ordner selbst verlässt
    /// OneDrive nicht (dort wäre es eine Massenlöschung in SharePoint); innerhalb von OneDrive und ohne Ablage geht es
    #[test]
    fn storage_never_moved_out_of_onedrive() {
        let u = std::env::temp_dir().join("bw-move-out");
        let sync = [u.join("OneDrive - VBP")];
        let one = |p: &str| sync[0].join(p);
        // Sync-Ordner selbst, auch umbenannt an derselben Stelle
        assert!(takes_storage_out(&sync[0], &u.join("Desktop/OneDrive - VBP"), false, &sync));
        assert!(takes_storage_out(&u, &u.with_file_name("anders"), false, &sync));
        // Ablage bzw. Ordner mit Ablage darin (auch ein einzelner Projektordner): hinaus nein, innerhalb ja
        assert!(takes_storage_out(&one("Projekte"), &u.join("Desktop/Projekte"), true, &sync));
        assert!(!takes_storage_out(&one("Projekte"), &one("Archiv/Projekte"), true, &sync));
        assert!(takes_storage_out(&one("Projekte/26001"), &u.join("Desktop/26001"), true, &sync));
        assert!(!takes_storage_out(&one("Projekte/26001"), &one("Archiv/26001"), true, &sync));
        // ohne Ablage darin: wie im Explorer
        assert!(!takes_storage_out(&one("Projekte/26001/Pläne"), &u.join("Desktop/Pläne"), false, &sync));
        // lokale Ablage ohne OneDrive: unverändert
        assert!(!takes_storage_out(&u.join("daten/2025"), &u.join("daten/Archiv/2025"), true, &sync));

        // Ablage unter einem Laufwerk (nur beim Öffnen gelesen): der Ordner darüber hält sie, ihr Inhalt nicht
        let dir = temp("move-out");
        std::fs::create_dir_all(dir.join("Projekte/26001")).unwrap();
        let roots = Roots::default();
        roots.set_with(
            HashMap::from([("drive".to_string(), dir.clone()), ("p".to_string(), dir.join("Projekte/26001"))]),
            std::collections::HashSet::from(["drive".to_string()]),
        );
        assert!(roots.holds_root(&dir.join("Projekte")));
        assert!(!roots.holds_root(&dir.join("Projekte/26001/Pläne")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Laufwerk ohne Papierkorb (USB-Stick, Netzlaufwerk; Sicherheitsprüfung 0.1.20): endgültig nur, was der Nutzer als
    /// „Endgültig löschen“ bestätigt hat, und nur bei „kein Papierkorb“ – voller Papierkorb oder andere Fehler löschen nie
    #[test]
    fn no_recycle_bin_deletes_only_what_was_confirmed_for_good() {
        let dir = temp("nobin");
        let root = dir.join("stick");
        std::fs::create_dir_all(root.join("Ordner/Unter")).unwrap();
        std::fs::write(root.join("Ordner/Unter/plan.pdf"), "x").unwrap();
        std::fs::write(root.join("a.txt"), "x").unwrap();
        let roots = roots_for(&root);
        let trash = Trash::load(dir.join("trash-index.json"));
        let no_bin = |_: &Path| Err(Refused::NoBin("kein Papierkorb".into()));
        let full = |_: &Path| Err(Refused::Failed("Papierkorb voll".into()));
        let op = |id: &str, rel: &str, confirmed: bool, permanent: bool| Op::Trash { id: id.into(), path: root.join(rel), members: vec![], confirmed, permanent };
        // ohne „Endgültig löschen“ (Papierkorb erwartet, Abgleich, Automation): nichts, Grund lesbar
        let r = apply_with(vec![op("a", "a.txt", true, false)], &roots, &trash, &no_bin);
        assert!(!r[0].ok && r[0].error.as_deref().unwrap_or_default().contains("keinen Papierkorb"), "{r:?}");
        assert!(root.join("a.txt").exists());
        // „Endgültig“ ohne Bestätigung zählt nicht; die Bremse greift vorher (Ordner mit Inhalt)
        let r = apply_with(vec![op("o", "Ordner", false, true)], &roots, &trash, &no_bin);
        assert!(!r[0].ok && root.join("Ordner/Unter/plan.pdf").exists(), "{r:?}");
        let r = apply_with(vec![op("a", "a.txt", false, true)], &roots, &trash, &no_bin);
        assert!(!r[0].ok && root.join("a.txt").exists(), "{r:?}");
        // Papierkorb voll bzw. Fehler: auch bestätigt nie endgültig
        let r = apply_with(vec![op("o", "Ordner", true, true)], &roots, &trash, &full);
        assert!(!r[0].ok && r[0].error.as_deref() == Some("Papierkorb voll"), "{r:?}");
        assert!(root.join("Ordner/Unter/plan.pdf").exists());
        // bestätigt und kein Papierkorb: endgültig, samt Inhalt, nicht im Papierkorb der App
        let r = apply_with(vec![op("o", "Ordner", true, true), op("a", "a.txt", true, true)], &roots, &trash, &no_bin);
        assert!(r.iter().all(|x| x.ok && x.purged), "{r:?}");
        assert!(!root.join("Ordner").exists() && !root.join("a.txt").exists());
        assert!(trash.members().is_empty());
        // nie eine Ablage, auch nicht endgültig
        let r = apply_with(vec![Op::Trash { id: "r".into(), path: root.clone(), members: vec![], confirmed: true, permanent: true }], &roots, &trash, &no_bin);
        assert!(!r[0].ok && root.exists(), "{r:?}");
        // nur Windows' „kein Papierkorb“ zählt (nicht „nicht gefunden“, nicht „zu groß“)
        assert_eq!(no_recycle_bin(0x8027_0036_u32 as i32), cfg!(windows));
        assert!(!no_recycle_bin(0x8027_003A_u32 as i32) && !no_recycle_bin(0x8027_0037_u32 as i32));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #173: gesperrt (Datei im Ordner offen) wird wiederholt, solange die Geduld reicht; bleibt es gesperrt, kommt
    /// `locked` mit den Programmen zurück – nie endgültig gelöscht, höchstens wenige Programmsuchen je Aufruf
    #[test]
    fn locked_trash_is_retried_then_reported_with_the_program() {
        let dir = temp("locked");
        std::fs::create_dir_all(dir.join("Ordner")).unwrap();
        std::fs::write(dir.join("Ordner/plan.pdf"), "x").unwrap();
        let roots = roots_for(&dir);
        let trash = Trash::load(dir.join("trash-index.json"));
        let op = |id: &str| Op::Trash { id: id.into(), path: dir.join("Ordner"), members: vec![], confirmed: true, permanent: true };
        let tries = std::cell::Cell::new(0);
        let asked = std::cell::Cell::new(0);
        let holders = |_: &Path| {
            asked.set(asked.get() + 1);
            vec!["Acrobat".to_string()]
        };
        // kurz gesperrt: der dritte Versuch geht
        let brief = |_: &Path| {
            tries.set(tries.get() + 1);
            if tries.get() < 3 { Err(Refused::Locked("in use (os error 32)".into())) } else { Ok(()) }
        };
        let r = apply_patient(vec![op("a")], &roots, &trash, &brief, &crate::locks::Patience::new(std::time::Duration::from_secs(3)), &holders);
        assert!(r[0].ok && !r[0].locked, "{r:?}");
        assert_eq!((tries.get(), asked.get()), (3, 0));
        // bleibt gesperrt: Meldung mit Programm, nichts endgültig gelöscht, nur die ersten Vorgänge werden durchsucht
        let stuck = |_: &Path| Err(Refused::Locked("in use (os error 32)".into()));
        let ops = (0..5).map(|i| op(&format!("s{i}"))).collect();
        let r = apply_patient(ops, &roots, &trash, &stuck, &crate::locks::Patience::none(), &holders);
        assert!(r.iter().all(|x| !x.ok && x.locked && !x.purged), "{r:?}");
        assert_eq!(r[0].locked_by, vec!["Acrobat".to_string()]);
        assert!(r[4].locked_by.is_empty());
        assert_eq!(asked.get(), LOCK_LOOKUPS);
        assert!(dir.join("Ordner/plan.pdf").exists());
        let json = serde_json::to_value(&r[0]).unwrap();
        assert_eq!(json["lockedBy"][0], "Acrobat");
        assert!(serde_json::to_value(OpResult::done(None, false)).unwrap().get("locked").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Windows-Prüfung (ssh win, `--ignored`): Datei im Ordner von PowerShell offen gehalten. Lange gesperrt → nicht
    /// umbenannt, `lockedBy` nennt PowerShell; nach 2 s freigegeben → das Wiederholen benennt ihn doch um.
    #[cfg(windows)]
    #[test]
    #[ignore = "nur unter Windows von Hand: startet PowerShell"]
    fn real_locked_folder_rename() {
        let dir = temp("locked-real");
        std::fs::create_dir_all(dir.join("Ordner")).unwrap();
        let file = dir.join("Ordner").join("plan.txt");
        std::fs::write(&file, "x").unwrap();
        let roots = roots_for(&dir);
        let trash = Trash::load(dir.join("trash-index.json"));
        let mv = |from: &str, to: &str| apply(vec![Op::Move { from: dir.join(from), to: dir.join(to) }], &roots, &trash);

        let mut child = crate::locks::tests::hold(&file, 12);
        let started = std::time::Instant::now();
        let r = mv("Ordner", "Ordner neu");
        println!("gesperrt: {:?} nach {} ms", r[0], started.elapsed().as_millis());
        assert!(!r[0].ok && r[0].locked, "{r:?}");
        assert!(r[0].locked_by.iter().any(|n| n.to_lowercase().contains("powershell")), "{r:?}");
        assert!(dir.join("Ordner").exists());
        let _ = child.kill();
        let _ = child.wait();

        let mut child = crate::locks::tests::hold(&file, 2);
        let started = std::time::Instant::now();
        let r = mv("Ordner", "Ordner neu");
        println!("kurz gesperrt: {:?} nach {} ms", r[0], started.elapsed().as_millis());
        assert!(r[0].ok, "{r:?}");
        assert!(dir.join("Ordner neu/plan.txt").exists());
        let _ = child.wait();

        // Papierkorb: gesperrt → nicht gelöscht, Programm genannt (nichts landet im Papierkorb)
        let file = dir.join("Ordner neu").join("plan.txt");
        let mut child = crate::locks::tests::hold(&file, 12);
        let r = apply(vec![Op::Trash { id: "t".into(), path: dir.join("Ordner neu"), members: vec![], confirmed: true, permanent: false }], &roots, &trash);
        println!("Papierkorb gesperrt: {:?}", r[0]);
        assert!(!r[0].ok && r[0].locked && dir.join("Ordner neu/plan.txt").exists(), "{r:?}");
        assert!(r[0].locked_by.iter().any(|n| n.to_lowercase().contains("powershell")), "{r:?}");
        let _ = child.kill();
        let _ = child.wait();
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Echtes Laufwerk (von Hand unter Windows): `BW_NOBIN_DIR` = Ort ohne Papierkorb (Netzfreigabe, Wechseldatenträger),
    /// `BW_BIN_DIR` = Ort mit Papierkorb (festes Laufwerk). Ohne die Variablen tut der Test nichts.
    #[test]
    #[ignore = "von Hand: BW_NOBIN_DIR bzw. BW_BIN_DIR setzen"]
    fn real_drive_recycle_bin_or_not() {
        let state = temp("real-bin");
        let trash = Trash::load(state.join("trash-index.json"));
        let prepare = |dir: &Path| {
            let root = dir.join(format!("bw-bin-{}", std::process::id()));
            std::fs::create_dir_all(root.join("Ordner")).unwrap();
            std::fs::write(root.join("Ordner/plan.txt"), "x").unwrap();
            std::fs::write(root.join("a.txt"), "x").unwrap();
            root
        };
        let op = |root: &Path, id: &str, rel: &str, permanent: bool| Op::Trash { id: id.into(), path: root.join(rel), members: vec![], confirmed: true, permanent };
        if let Some(dir) = std::env::var_os("BW_NOBIN_DIR").map(PathBuf::from) {
            let root = prepare(&dir);
            let roots = roots_for(&root);
            assert!(!os_trash::has_bin(&root));
            let r = apply(vec![op(&root, "a", "a.txt", false)], &roots, &trash);
            println!("ohne Papierkorb, nicht endgültig: {r:?}");
            assert!(!r[0].ok && r[0].error.as_deref().unwrap_or_default().contains("keinen Papierkorb"), "{r:?}");
            assert!(root.join("a.txt").exists());
            let r = apply(vec![op(&root, "o", "Ordner", true), op(&root, "a", "a.txt", true)], &roots, &trash);
            println!("ohne Papierkorb, endgültig: {r:?}");
            assert!(r.iter().all(|x| x.ok && x.purged), "{r:?}");
            assert!(!root.join("Ordner").exists() && !root.join("a.txt").exists());
            std::fs::remove_dir_all(&root).unwrap();
        }
        if let Some(dir) = std::env::var_os("BW_BIN_DIR").map(PathBuf::from) {
            let root = prepare(&dir);
            let roots = roots_for(&root);
            assert!(os_trash::has_bin(&root));
            // „endgültig“ bestätigt, aber es gibt einen Papierkorb: dorthin, nicht endgültig
            let r = apply(vec![op(&root, "o", "Ordner", true)], &roots, &trash);
            println!("mit Papierkorb: {r:?}");
            assert!(r[0].ok && !r[0].purged, "{r:?}");
            assert!(!root.join("Ordner").exists() && trash.members().contains_key("o"));
            let r = apply(vec![Op::Purge { id: "o".into(), confirmed: true }], &roots, &trash);
            assert!(r[0].ok, "{r:?}");
            std::fs::remove_dir_all(&root).unwrap();
        }
        std::fs::remove_dir_all(state).unwrap();
    }

    /// Ohne Rückfrage: kein Ordner mit Inhalt, nicht mehr als 20 auf einmal (geprüft, bevor etwas gelöscht wird)
    #[test]
    fn unconfirmed_deletes_stay_small() {
        let dir = temp("unasked");
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("Voll")).unwrap();
        std::fs::write(root.join("Voll/plan.txt"), "x").unwrap();
        for i in 0..=DELETE_ASK {
            std::fs::write(root.join(format!("f{i}.txt")), "x").unwrap();
        }
        let roots = roots_for(&root);
        let trash = Trash::load(dir.join("trash-index.json"));
        let r = apply(vec![Op::Trash { id: "d".into(), path: root.join("Voll"), members: vec![], confirmed: false, permanent: false }], &roots, &trash);
        assert!(!r[0].ok && r[0].error.as_deref().unwrap_or_default().contains("Rückfrage"), "{r:?}");
        assert!(root.join("Voll/plan.txt").exists());
        let many = (0..=DELETE_ASK).map(|i| Op::Trash { id: format!("f{i}"), path: root.join(format!("f{i}.txt")), members: vec![], confirmed: false, permanent: false }).collect();
        let r = apply(many, &roots, &trash);
        assert!(r.iter().all(|x| !x.ok), "{r:?}");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), DELETE_ASK + 2, "nichts gelöscht");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Leerer Ordner geht ohne Rückfrage (wie im Explorer); versteckte und Systemdateien zählen als Inhalt, auch wenn die
    /// App sie nicht zeigt
    #[test]
    fn unconfirmed_empty_folder_only_when_really_empty() {
        let dir = temp("empty-folder");
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("Leer")).unwrap();
        for (folder, file) in [("Punkt", ".versteckt"), ("System", "desktop.ini"), ("Thumbs", "Thumbs.db")] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
            std::fs::write(root.join(folder).join(file), "x").unwrap();
        }
        let roots = roots_for(&root);
        let trash = Trash::load(dir.join("trash-index.json"));
        for folder in ["Punkt", "System", "Thumbs"] {
            let r = apply(vec![Op::Trash { id: folder.into(), path: root.join(folder), members: vec![], confirmed: false, permanent: false }], &roots, &trash);
            assert!(!r[0].ok && r[0].error.as_deref().unwrap_or_default().contains("Rückfrage"), "{folder}: {r:?}");
            assert!(root.join(folder).exists(), "{folder} bleibt");
        }
        let r = apply(vec![Op::Trash { id: "leer".into(), path: root.join("Leer"), members: vec![], confirmed: false, permanent: false }], &roots, &trash);
        assert!(r[0].ok, "{r:?}");
        assert!(!root.join("Leer").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn emergency_switch_values() {
        assert!(!switched_off(None));
        assert!(!switched_off(Some("")));
        assert!(!switched_off(Some("0")));
        assert!(switched_off(Some("1")));
        assert!(switched_off(Some("ja")));
    }

    /// Papierkorb des Systems, mit eigenem XDG_DATA_HOME (nicht der echte Papierkorb des Benutzers)
    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn trashes_and_restores_through_the_system_trash() {
        let dir = temp("trash");
        std::env::set_var("XDG_DATA_HOME", dir.join("data"));
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("Alt")).unwrap();
        std::fs::write(root.join("Alt/plan.txt"), "x").unwrap();
        let roots = roots_for(&root);
        let trash = Trash::load(dir.join("trash-index.json"));
        let r = apply(vec![Op::Trash { id: "f1".into(), path: root.join("Alt"), members: vec!["f2".into()], confirmed: true, permanent: false }], &roots, &trash);
        assert!(r[0].ok, "{r:?}");
        assert!(!root.join("Alt").exists());
        assert_eq!(trash.members().get("f1"), Some(&vec!["f2".to_string()]));
        let r = apply(vec![Op::Restore { id: "f1".into(), to: root.join("Alt (2)") }], &roots, &trash);
        assert!(r[0].ok, "{r:?}");
        assert_eq!(std::fs::read_to_string(root.join("Alt (2)/plan.txt")).unwrap(), "x");
        assert!(trash.members().is_empty());
        let r = apply(vec![Op::Trash { id: "f1".into(), path: root.join("Alt (2)"), members: vec![], confirmed: true, permanent: false }, Op::Purge { id: "f1".into(), confirmed: true }], &roots, &trash);
        assert!(r.iter().all(|x| x.ok), "{r:?}");
        assert!(trash::os_limited::list().unwrap().is_empty() || trash::os_limited::list().unwrap().iter().all(|i| i.name != "Alt (2)"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
