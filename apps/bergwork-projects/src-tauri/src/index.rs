//! Datei-Index: alle Namen und Metadaten der angemeldeten Ablage-Wurzeln im Speicher (wie Everything: kompakte
//! Namensliste mit Elternzeigern), damit Ordner öffnen, Sortieren und Namenssuche nicht mehr vom Dateisystem abhängen.
//!
//! - Aufbau: parallele Aufzählung (nur Metadaten aus der Aufzählung, nie Inhalte; nicht befüllte Online-Ordner werden
//!   nicht betreten), danach über den Watcher ordnerweise nachgeführt ([`FileIndex::refresh`]).
//! - Persistenz: kompakte Binärdatei im Cache-Ordner; beim Start sofort geladen, dann im Hintergrund neu abgeglichen.
//! - Abfragen: Ordnerinhalt seitenweise und sortiert (natürliche Sortierung wie der Explorer, Ordner zuerst),
//!   Namenssuche über alle Wurzeln (Präfix, Teilwort, unscharf als Teilfolge), mehrere Threads ab vielen Einträgen.

use crate::i18n::tr;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};

use crate::fsops::{attr, cloud_of, list_dir, AttrFn, Cloud, Listed};
use crate::places::{join, Layout};
use crate::scope::Scope;

// ---------------------------------------------------------------- Namen falten

/// Für Suche und Sortierung: klein, gängige Akzente entfernt (ä → a, ß → ss), damit „plane“ auch „Pläne“ findet.
pub fn fold(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        match ch {
            'ä' | 'Ä' | 'á' | 'à' | 'â' | 'Á' | 'À' | 'Â' | 'å' | 'Å' | 'ã' => out.push('a'),
            'ö' | 'Ö' | 'ó' | 'ò' | 'ô' | 'Ó' | 'Ò' | 'Ô' | 'õ' | 'ø' => out.push('o'),
            'ü' | 'Ü' | 'ú' | 'ù' | 'û' | 'Ú' | 'Ù' | 'Û' => out.push('u'),
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => out.push('e'),
            'í' | 'ì' | 'î' | 'ï' | 'Í' | 'Ì' | 'Î' | 'Ï' => out.push('i'),
            'ç' | 'Ç' => out.push('c'),
            'ñ' | 'Ñ' => out.push('n'),
            'ß' => out.push_str("ss"),
            c if c.is_ascii() => out.push(c.to_ascii_lowercase()),
            c => out.extend(c.to_lowercase()),
        }
    }
    out
}

/// Natürliche Reihenfolge wie der Explorer (`StrCmpLogicalW`): „Plan 2“ vor „Plan 10“.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        if a[i].is_ascii_digit() && b[j].is_ascii_digit() {
            let (si, sj) = (i, j);
            while i < a.len() && a[i].is_ascii_digit() {
                i += 1;
            }
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            let (x, y) = (trim_zeros(&a[si..i]), trim_zeros(&b[sj..j]));
            let ord = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
            if ord != Ordering::Equal {
                return ord;
            }
        } else {
            let ord = a[i].cmp(&b[j]);
            if ord != Ordering::Equal {
                return ord;
            }
            i += 1;
            j += 1;
        }
    }
    (a.len() - i).cmp(&(b.len() - j))
}

fn trim_zeros(digits: &[u8]) -> &[u8] {
    let start = digits.iter().position(|d| *d != b'0').unwrap_or(digits.len());
    &digits[start..]
}

// ---------------------------------------------------------------- Baum einer Wurzel

#[derive(Debug, Clone)]
struct Node {
    name: Box<str>,
    /// gefalteter Name (Suche, Sortierung)
    key: Box<str>,
    parent: u32,
    dir: bool,
    alive: bool,
    attrs: u32,
    size: u64,
    mtime_ms: u64,
    /// Anlegezeit (für Einlesen aus dem Index statt von der Platte, `files_scan`)
    birth_ms: u64,
    /// [`EXCLUDED`], [`LISTED`] (Suchbereich, `crate::scope`)
    flags: u8,
}

/// Ordner außerhalb des Suchbereichs (Programm-, Cache-, Systemordner): nur beim Öffnen gelesen, nie Inhaltssuche
const EXCLUDED: u8 = 1;
/// Ausgenommener Ordner, dessen Einträge im Baum stehen (geöffnet bzw. auf dem Weg zu einem aufgenommenen Ordner)
const LISTED: u8 = 2;

impl Node {
    fn from_listed(l: Listed, parent: u32) -> Self {
        Self { key: fold(&l.name).into(), name: l.name.into(), parent, dir: l.is_dir, alive: true, attrs: l.attrs, size: l.size, mtime_ms: l.mtime_ms, birth_ms: l.birthtime_ms, flags: 0 }
    }
    /// Ausgenommener Ordner, dessen Inhalt noch nicht gelesen ist
    fn shallow(&self) -> bool {
        self.dir && self.flags & EXCLUDED != 0 && self.flags & LISTED == 0
    }
    /// Ordner, in den Aufbau, Abgleich und Einlesen nicht hineingehen
    fn unentered(&self) -> bool {
        self.unpopulated() || self.shallow()
    }
    /// Ordner, dessen Inhalt erst beim Öffnen aus der Cloud geholt würde
    fn unpopulated(&self) -> bool {
        self.dir && self.attrs & attr::RECALL_ON_OPEN != 0
    }
}

/// Alle Einträge einer Ablage-Wurzel; Knoten 0 ist die Wurzel selbst.
#[derive(Debug, Clone)]
pub struct Tree {
    path: PathBuf,
    nodes: Vec<Node>,
    kids: Vec<Vec<u32>>,
    free: Vec<u32>,
    /// Zählt jede Änderung (Sortier-Zwischenspeicher, Seite fragt neu)
    generation: u64,
    /// Suchbereich des Orts (ausgenommene Ordner werden nicht betreten)
    scope: Arc<Scope>,
}

const ROOT: u32 = 0;

impl Tree {
    fn new(path: PathBuf) -> Self {
        Self::scoped(path, Arc::new(Scope::default()))
    }

    fn scoped(path: PathBuf, scope: Arc<Scope>) -> Self {
        let root = Node { name: "".into(), key: "".into(), parent: ROOT, dir: true, alive: true, attrs: 0, size: 0, mtime_ms: 0, birth_ms: 0, flags: 0 };
        Self { path, nodes: vec![root], kids: vec![Vec::new()], free: Vec::new(), generation: 1, scope }
    }

    /// Knoten für einen Eintrag unter `parent`: Suchbereich entscheiden; liefert ihn und ob hineingegangen wird
    fn decide(&self, l: Listed, parent: u32) -> (Node, bool) {
        let mut node = Node::from_listed(l, parent);
        if !node.dir {
            return (node, false);
        }
        let rel = if parent == ROOT { node.name.to_string() } else { format!("{}/{}", self.rel(parent), node.name) };
        let d = self.scope.dir(&rel, &node.name, node.attrs, self.nodes[parent as usize].flags & EXCLUDED != 0);
        if d.excluded {
            node.flags = EXCLUDED | if d.descend { LISTED } else { 0 };
        }
        let descend = d.descend && !node.unpopulated();
        (node, descend)
    }

    /// Ausgenommenen Ordner beim Öffnen einlesen (eine Ebene; Unterordner bleiben ungelesen). Liefert, ob sich etwas
    /// änderte.
    fn open(&mut self, rel: &str, attrs: AttrFn<'_>) -> bool {
        let Some(dir) = self.find(rel).filter(|d| self.nodes[*d as usize].shallow()) else { return false };
        let Ok(entries) = list_dir(&self.path.join(self.rel(dir)), attrs) else { return false };
        self.nodes[dir as usize].flags |= LISTED;
        for l in entries {
            let (node, descend) = self.decide(l, dir);
            let idx = self.add(node);
            if descend {
                self.fill(idx, attrs);
            }
        }
        let nodes = &self.nodes;
        self.kids[dir as usize].sort_unstable_by(|a, b| by_name(nodes, *a, *b));
        self.generation += 1;
        true
    }

    /// Datei außerhalb des Suchbereichs (in einem ausgenommenen Ordner bzw. Programmdatei)
    fn out_of_scope(&self, idx: u32) -> bool {
        let n = &self.nodes[idx as usize];
        self.nodes[n.parent as usize].flags & EXCLUDED != 0 || crate::scope::executable(&n.name)
    }

    fn add(&mut self, node: Node) -> u32 {
        let parent = node.parent;
        let idx = if let Some(slot) = self.free.pop() {
            self.nodes[slot as usize] = node;
            self.kids[slot as usize].clear();
            slot
        } else {
            self.nodes.push(node);
            self.kids.push(Vec::new());
            u32::try_from(self.nodes.len() - 1).expect("Index zu groß")
        };
        self.kids[parent as usize].push(idx);
        idx
    }

    /// Wie `add`, aber an der richtigen Stelle der (nach Namen sortierten) Geschwister
    fn add_sorted(&mut self, node: Node) -> u32 {
        let idx = self.add(node);
        let parent = self.nodes[idx as usize].parent as usize;
        let kids = &mut self.kids[parent];
        kids.pop();
        let nodes = &self.nodes;
        let at = kids.partition_point(|k| by_name(nodes, *k, idx) == Ordering::Less);
        kids.insert(at, idx);
        idx
    }

    /// Geschwister aller Ordner nach Namen sortieren (nach dem Aufbau, parallel)
    fn sort_all(&mut self) {
        let nodes = &self.nodes;
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
        let chunk = self.kids.len().div_ceil(threads).max(1);
        std::thread::scope(|scope| {
            for part in self.kids.chunks_mut(chunk) {
                scope.spawn(move || {
                    for kids in part.iter_mut().filter(|k| k.len() > 1) {
                        kids.sort_unstable_by(|a, b| by_name(nodes, *a, *b));
                    }
                });
            }
        });
    }

    fn remove(&mut self, idx: u32) {
        let parent = self.nodes[idx as usize].parent;
        self.kids[parent as usize].retain(|k| *k != idx);
        let mut stack = vec![idx];
        while let Some(i) = stack.pop() {
            stack.append(&mut self.kids[i as usize]);
            self.nodes[i as usize].alive = false;
            self.nodes[i as usize].name = "".into();
            self.nodes[i as usize].key = "".into();
            self.free.push(i);
        }
    }

    pub fn counts(&self) -> (usize, usize) {
        let alive = self.nodes.iter().skip(1).filter(|n| n.alive);
        alive.fold((0, 0), |(files, dirs), n| if n.dir { (files, dirs + 1) } else { (files + 1, dirs) })
    }

    /// (Dateien, Ordner) unterhalb von `dir` (ohne `dir` selbst)
    fn counts_under(&self, dir: u32) -> (usize, usize) {
        if dir == ROOT {
            return self.counts();
        }
        let (mut files, mut dirs) = (0, 0);
        let mut stack: Vec<u32> = self.kids[dir as usize].clone();
        while let Some(i) = stack.pop() {
            if self.nodes[i as usize].dir {
                dirs += 1;
                stack.extend_from_slice(&self.kids[i as usize]);
            } else {
                files += 1;
            }
        }
        (files, dirs)
    }

    /// Nächster Vorfahre von `idx` (ausschließlich `idx`), der in `bases` steht
    fn owner<T: Copy>(&self, idx: u32, bases: &HashMap<u32, T>) -> Option<(u32, T)> {
        let mut cur = idx;
        while cur != ROOT {
            cur = self.nodes[cur as usize].parent;
            if let Some(t) = bases.get(&cur) {
                return Some((cur, *t));
            }
        }
        None
    }

    fn rel(&self, idx: u32) -> String {
        self.rel_from(idx, ROOT)
    }

    /// Pfad von `base` (ausschließlich) bis `idx` mit „/“; `idx` muss unter `base` liegen
    fn rel_from(&self, idx: u32, base: u32) -> String {
        let mut parts = Vec::new();
        let mut cur = idx;
        while cur != base && cur != ROOT {
            let n = &self.nodes[cur as usize];
            parts.push(&*n.name);
            cur = n.parent;
        }
        parts.reverse();
        parts.join("/")
    }


    fn child(&self, dir: u32, name: &str) -> Option<u32> {
        let kids = &self.kids[dir as usize];
        kids.iter().copied().find(|k| &*self.nodes[*k as usize].name == name).or_else(|| {
            // Windows/macOS: Groß-/Kleinschreibung egal
            let lower = name.to_lowercase();
            kids.iter().copied().find(|k| self.nodes[*k as usize].name.to_lowercase() == lower)
        })
    }

    /// Ordner bzw. Datei unter `rel` („a/b“, "" = Wurzel)
    fn find(&self, rel: &str) -> Option<u32> {
        self.find_from(ROOT, rel)
    }

    /// Wie `find`, ab dem Ordner `start`
    fn find_from(&self, start: u32, rel: &str) -> Option<u32> {
        let mut cur = start;
        for seg in rel.split('/').filter(|s| !s.is_empty()) {
            cur = self.child(cur, seg)?;
        }
        Some(cur)
    }

    /// Unterbaum ab `dir` vollständig einlesen (nach dem Anlegen eines neuen Ordners)
    fn fill(&mut self, dir: u32, attrs: AttrFn<'_>) {
        let mut stack = vec![dir];
        let mut filled = Vec::new();
        while let Some(d) = stack.pop() {
            filled.push(d);
            let Ok(entries) = list_dir(&self.path.join(self.rel(d)), attrs) else { continue };
            for l in entries {
                let (node, descend) = self.decide(l, d);
                let idx = self.add(node);
                if descend {
                    stack.push(idx);
                }
            }
        }
        let nodes = &self.nodes;
        for d in filled {
            self.kids[d as usize].sort_unstable_by(|a, b| by_name(nodes, *a, *b));
        }
    }

    /// Einen Ordner mit der Platte abgleichen (nicht rekursiv; neue Unterordner ganz). Liefert, ob sich etwas änderte.
    fn refresh_dir(&mut self, rel: &str, attrs: AttrFn<'_>) -> bool {
        // Ordner weg (gelöscht/umbenannt) bzw. unbekannt: beim nächsten vorhandenen und bekannten Vorfahren anfangen
        let parent_of = |rel: &str| rel.rsplit_once('/').map_or(String::new(), |(p, _)| p.to_string());
        let mut rel = rel.trim_matches('/').to_string();
        let dir = loop {
            if !rel.is_empty() && !self.path.join(&rel).is_dir() {
                rel = parent_of(&rel);
                continue;
            }
            match self.find(&rel) {
                Some(idx) if self.nodes[idx as usize].dir => break idx,
                _ if rel.is_empty() => return false,
                _ => rel = parent_of(&rel),
            }
        };
        // ausgenommen und nie geöffnet: Änderungen darin (Kartencache) lesen nichts ein
        if self.nodes[dir as usize].shallow() {
            return false;
        }
        let Ok(entries) = list_dir(&self.path.join(&rel), attrs) else { return false };
        let mut existing: HashMap<Box<str>, u32> = self.kids[dir as usize].iter().map(|k| (self.nodes[*k as usize].name.clone(), *k)).collect();
        let mut changed = false;
        for l in entries {
            match existing.remove(l.name.as_str()) {
                Some(idx) if self.nodes[idx as usize].dir == l.is_dir => {
                    let n = &mut self.nodes[idx as usize];
                    let was_unpopulated = n.unpopulated();
                    if n.size != l.size || n.mtime_ms != l.mtime_ms || n.attrs != l.attrs || n.birth_ms != l.birthtime_ms {
                        n.size = l.size;
                        n.mtime_ms = l.mtime_ms;
                        n.attrs = l.attrs;
                        n.birth_ms = l.birthtime_ms;
                        changed = true;
                    }
                    // Online-Ordner wurde befüllt: jetzt einlesen
                    if was_unpopulated && !self.nodes[idx as usize].unentered() {
                        self.fill(idx, attrs);
                    }
                }
                other => {
                    if let Some(idx) = other {
                        self.remove(idx);
                    }
                    let (node, descend) = self.decide(l, dir);
                    let idx = self.add_sorted(node);
                    if descend {
                        self.fill(idx, attrs);
                    }
                    changed = true;
                }
            }
        }
        for (_, idx) in existing {
            self.remove(idx);
            changed = true;
        }
        if changed {
            self.generation += 1;
        }
        changed
    }
}

/// Ganze Wurzel parallel einlesen: die oberen Ebenen der Reihe nach, darunter je Unterordner ein Auftrag. Ausgenommene
/// Ordner (`scope`) stehen im Baum, ihr Inhalt wird nicht gelesen. `background`: gedrosselt (halb so viele Threads,
/// höchstens vier, niedrige CPU- und E/A-Priorität) – laufende Arbeit soll das Einlesen nicht spüren.
#[cfg(test)]
pub fn build(path: &Path, attrs: AttrFn<'_>, scope: Arc<Scope>, background: bool) -> std::io::Result<Tree> {
    build_counted(path, attrs, scope, background, &AtomicUsize::new(0))
}

/// Wie [`build`]; `seen` zählt die gelesenen Dateien mit (Fortschritt im Aktivitäten-Knopf)
pub fn build_counted(path: &Path, attrs: AttrFn<'_>, scope: Arc<Scope>, background: bool, seen: &AtomicUsize) -> std::io::Result<Tree> {
    let mut tree = Tree::scoped(path.to_path_buf(), scope);
    let mut frontier = vec![ROOT];
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    let threads = if background { (cores / 2).clamp(1, 4) } else { cores.clamp(2, 8) };
    // So lange Ebene für Ebene, bis genug Aufträge für alle Threads da sind
    for level in 0..3 {
        let mut next = Vec::new();
        for dir in frontier {
            let entries = match list_dir(&tree.path.join(tree.rel(dir)), attrs) {
                Ok(e) => e,
                Err(e) if dir == ROOT => return Err(e),
                Err(_) => continue,
            };
            seen.fetch_add(entries.iter().filter(|l| !l.is_dir).count(), AtomicOrdering::Relaxed);
            for l in entries {
                let (node, descend) = tree.decide(l, dir);
                let idx = tree.add(node);
                if descend {
                    next.push(idx);
                }
            }
        }
        frontier = next;
        if frontier.len() >= threads * 4 || level == 2 {
            break;
        }
    }
    let jobs: Vec<(u32, PathBuf, String, bool)> = frontier.iter().map(|d| (*d, tree.path.join(tree.rel(*d)), tree.rel(*d), tree.nodes[*d as usize].flags & EXCLUDED != 0)).collect();
    let cursor = AtomicUsize::new(0);
    let results: Mutex<Vec<(u32, Subtree)>> = Mutex::new(Vec::with_capacity(jobs.len()));
    let scope = Arc::clone(&tree.scope);
    std::thread::scope(|threads_scope| {
        for _ in 0..threads.min(jobs.len()) {
            threads_scope.spawn(|| {
                if background {
                    crate::load::background_thread();
                }
                loop {
                    let i = cursor.fetch_add(1, AtomicOrdering::Relaxed);
                    let Some((dir, path, rel, excluded)) = jobs.get(i) else { break };
                    let local = walk_local(path, rel, *excluded, &scope, attrs, seen);
                    results.lock().expect("index poisoned").push((*dir, local));
                }
            });
        }
    });
    for (dir, local) in results.into_inner().expect("index poisoned") {
        let base = u32::try_from(tree.nodes.len()).expect("Index zu groß");
        for (lp, l, flags) in local {
            let parent = if lp == 0 { dir } else { base + lp - 1 };
            let mut node = Node::from_listed(l, parent);
            node.flags = flags;
            tree.add(node);
        }
    }
    tree.sort_all();
    Ok(tree)
}

/// Unterbaum der Reihe nach: (lokaler Elternindex, 0 = `dir` selbst, Eintrag i hat Index i + 1; Eintrag; Flags)
type Subtree = Vec<(u32, Listed, u8)>;

fn walk_local(dir: &Path, rel: &str, excluded: bool, scope: &Scope, attrs: AttrFn<'_>, seen: &AtomicUsize) -> Subtree {
    let mut out: Subtree = Vec::new();
    let mut stack: Vec<(u32, PathBuf, String, bool)> = vec![(0, dir.to_path_buf(), rel.to_string(), excluded)];
    while let Some((local, path, rel, excluded)) = stack.pop() {
        let Ok(entries) = list_dir(&path, attrs) else { continue };
        seen.fetch_add(entries.iter().filter(|l| !l.is_dir).count(), AtomicOrdering::Relaxed);
        for l in entries {
            let mut flags = 0;
            let mut next = None;
            if l.is_dir {
                let child_rel = if rel.is_empty() { l.name.clone() } else { format!("{rel}/{}", l.name) };
                let d = scope.dir(&child_rel, &l.name, l.attrs, excluded);
                if d.excluded {
                    flags = EXCLUDED | if d.descend { LISTED } else { 0 };
                }
                if d.descend && l.attrs & attr::RECALL_ON_OPEN == 0 {
                    next = Some((path.join(&l.name), child_rel, d.excluded));
                }
            }
            out.push((local, l, flags));
            if let Some((child, child_rel, child_excluded)) = next {
                stack.push((u32::try_from(out.len()).expect("Index zu groß"), child, child_rel, child_excluded));
            }
        }
    }
    out
}

// ---------------------------------------------------------------- Abfragen

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "lowercase")]
pub enum SortKey {
    #[default]
    Name,
    Modified,
    Size,
    Type,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub root_id: String,
    pub rel: String,
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud: Option<Cloud>,
    /// Ordner: Anzahl Einträge
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// versteckt/System wie beim Scan (`fsops::is_hidden`) – ein Suchtreffer im Downloads-Ordner zählt sonst als offen
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub total: usize,
    pub offset: usize,
    pub generation: u64,
    pub items: Vec<Item>,
    /// gruppiert ([`ListOrder::groups`]): Einträge je Gruppe in Reihenfolge (eine mehr als Grenzen, die letzte = älter)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<usize>>,
}

/// Reihenfolge einer Ordnerliste. Standard wie im Explorer: Ordner zuerst. `mixed`: Ordner zwischen den Dateien
/// (Downloads nach Datum). `groups`: Untergrenzen von Datumsgruppen (ms, in Rangfolge, TS `dateBounds`) – die Liste
/// steht dann Gruppe für Gruppe (neueste zuerst), Ordner gemischt, innerhalb der Gruppe nach `sort`.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", default)]
pub struct ListOrder {
    pub sort: SortKey,
    pub desc: bool,
    pub mixed: bool,
    pub groups: Vec<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hits {
    /// alle Treffer (geliefert werden höchstens `limit`)
    pub total: usize,
    pub items: Vec<Item>,
    pub micros: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootStatus {
    pub root_id: String,
    pub path: PathBuf,
    pub ready: bool,
    pub building: bool,
    pub files: usize,
    pub folders: usize,
    pub generation: u64,
}

fn ext(name: &str) -> &str {
    name.rsplit_once('.').map_or("", |(_, e)| e)
}

fn item(root_id: &str, tree: &Tree, idx: u32, rel: String) -> Item {
    let n = &tree.nodes[idx as usize];
    Item {
        root_id: root_id.to_string(),
        rel,
        name: n.name.to_string(),
        kind: if n.dir { "folder" } else { "file" },
        size: n.size,
        mtime_ms: n.mtime_ms,
        cloud: cloud_of(n.attrs),
        count: n.dir.then(|| u32::try_from(tree.kids[idx as usize].len()).unwrap_or(u32::MAX)),
        hidden: crate::fsops::is_hidden(n.attrs),
    }
}

/// Reihenfolge der Geschwister im Baum: natürlich nach gefaltetem Namen (wie der Explorer)
fn by_name(nodes: &[Node], a: u32, b: u32) -> Ordering {
    let (x, y) = (&nodes[a as usize], &nodes[b as usize]);
    natural_cmp(&x.key, &y.key).then_with(|| x.name.cmp(&y.name))
}

/// Bewertung eines Namens für die Suchbegriffe (0 = kein Treffer)
fn score(key: &str, tokens: &[(String, memchr::memmem::Finder<'static>)], fuzzy: bool) -> u32 {
    let bytes = key.as_bytes();
    let mut total = 0u32;
    let mut all = true;
    for (token, finder) in tokens {
        match finder.find(bytes) {
            Some(0) if key.len() == token.len() => total += 1000,
            Some(0) => total += 600,
            Some(pos) => {
                let boundary = !bytes[pos - 1].is_ascii_alphanumeric();
                total += if boundary { 400 } else { 200 };
            }
            None => {
                all = false;
                break;
            }
        }
    }
    if all {
        // kürzere Namen zuerst (näher am Suchbegriff)
        return total + 100u32.saturating_sub(u32::try_from(key.len()).unwrap_or(100));
    }
    if !fuzzy {
        return 0;
    }
    // Unscharf: alle Zeichen der Begriffe in Reihenfolge (Teilfolge), zusammenhängende Läufe zählen mehr
    let mut points = 0u32;
    let mut pos = 0;
    for (token, _) in tokens {
        let mut run = 0u32;
        for ch in token.bytes() {
            match bytes[pos..].iter().position(|b| *b == ch) {
                Some(0) if pos > 0 => {
                    run += 1;
                    points += 1 + run;
                    pos += 1;
                }
                Some(p) => {
                    run = 0;
                    points += 1;
                    pos += p + 1;
                }
                None => return 0,
            }
        }
    }
    points.min(150)
}

#[derive(PartialEq, Eq)]
struct Ranked {
    score: u32,
    /// kleinere Pfade/Indizes bei Gleichstand zuerst
    root: usize,
    idx: u32,
}

impl Ord for Ranked {
    fn cmp(&self, other: &Self) -> Ordering {
        // umgekehrt: BinaryHeap als Min-Heap der besten `limit`
        other.score.cmp(&self.score).then_with(|| self.root.cmp(&other.root)).then_with(|| self.idx.cmp(&other.idx))
    }
}
impl PartialOrd for Ranked {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn top_k(heap: &mut BinaryHeap<Ranked>, entry: Ranked, limit: usize) {
    if heap.len() < limit {
        heap.push(entry);
    } else if heap.peek().is_some_and(|worst| entry.score > worst.score) {
        heap.pop();
        heap.push(entry);
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchScope {
    /// nur diese Wurzeln (leer = alle)
    #[serde(default)]
    pub roots: Vec<String>,
    /// nur unterhalb dieses Ordners einer Wurzel
    pub root_id: Option<String>,
    pub rel: Option<String>,
    /// nur Dateien bzw. nur Ordner
    pub kind: Option<String>,
}

// ---------------------------------------------------------------- Index aller Orte

struct Entry {
    tree: Tree,
    ready: bool,
}

type Listener = Box<dyn Fn(&str) + Send + Sync>;
/// Rolle, hinzugekommene Dateien (Pfade relativ zur Rolle)
type AddedListener = Box<dyn Fn(&str, Vec<String>) + Send + Sync>;

/// Höchstens so viele hinzugekommene Dateien je Ort und Neuaufbau (mehr fragt die Seite ohnehin nach)
const ADDED_LIMIT: usize = 5000;

/// Dateien in `new`, die `old` nicht kannte (Pfade im Ort; Vergleich ohne Groß-/Kleinschreibung). Grundlage für
/// „Datei dazu“ nach einem Neustart bzw. nach „alles neu“: was bei geschlossener App kopiert, verschoben oder angelegt
/// wurde, egal welche Zeitstempel es mitbringt (Explorer-Kopie behält die Änderungszeit, Verschieben die Anlegezeit).
fn added_files(old: &Tree, new: &Tree, limit: usize) -> Vec<String> {
    let known: std::collections::HashSet<String> = live_files(old).map(|i| fold(&old.rel(i))).collect();
    live_files(new).map(|i| new.rel(i)).filter(|rel| !known.contains(&fold(rel))).take(limit).collect()
}

/// Lebende Dateien (keine Ordner) eines Baums als Knotennummern
fn live_files(t: &Tree) -> impl Iterator<Item = u32> + '_ {
    (1..t.nodes.len()).filter(move |&i| t.nodes[i].alive && !t.nodes[i].dir).filter_map(|i| u32::try_from(i).ok()).filter(move |&i| !t.out_of_scope(i))
}
/// je Ort, Ordner und Reihenfolge: (Generation, Reihenfolge, Einträge je Datumsgruppe)
type SortCache = HashMap<(String, u32, ListOrder), (u64, Arc<Vec<u32>>, Arc<Vec<usize>>)>;
/// Suche je Ort: gesuchter Ordner → (Rolle, Ordner der Rolle)
type Bases = HashMap<u32, (usize, u32)>;

/// Ein Baum je physischem Ort ([`crate::places`]), Rollen (Projektordner, Unternehmensablage …) sind Unterordner
/// darin. Alle Abfragen nehmen weiter die Rollen-ID und Pfade relativ zur Rolle.
pub struct FileIndex {
    /// Ort (kanonischer Schlüssel) → Baum
    places: RwLock<HashMap<String, Entry>>,
    layout: RwLock<Arc<Layout>>,
    /// Ort → Pfad, der gerade eingelesen wird
    building: Mutex<HashMap<String, PathBuf>>,
    file: Option<PathBuf>,
    dirty: AtomicBool,
    sorted: Mutex<SortCache>,
    listener: Mutex<Option<Arc<Listener>>>,
    added: Mutex<Option<Arc<AddedListener>>>,
    attrs: &'static (dyn Fn(&Path, &std::fs::Metadata) -> u32 + Sync),
    /// Zählt vollständige Einlesevorgänge (Tests, Messung)
    builds: AtomicUsize,
    /// Je Rolle ausdrücklich aufgenommene bzw. ausgenommene Ordner (Pfade relativ zur Rolle, „In Suche aufnehmen“)
    overrides: RwLock<HashMap<String, Overrides>>,
    /// Ort → bisher gelesene Dateien des laufenden Einlesens (Fortschritt, [`FileIndex::status`])
    seen: Mutex<HashMap<String, Arc<AtomicUsize>>>,
}

/// Einstellungen einer Rolle zum Suchbereich: (aufgenommen, ausgenommen), Pfade relativ zur Rolle
pub type Overrides = (Vec<String>, Vec<String>);

impl FileIndex {
    /// `file`: Persistenz (None = nur im Speicher)
    pub fn new(file: Option<PathBuf>) -> Self {
        Self::with_attrs(file, &crate::fsops::real_attributes)
    }

    pub fn with_attrs(file: Option<PathBuf>, attrs: &'static (dyn Fn(&Path, &std::fs::Metadata) -> u32 + Sync)) -> Self {
        Self {
            places: RwLock::new(HashMap::new()),
            layout: RwLock::new(Arc::new(Layout::default())),
            building: Mutex::new(HashMap::new()),
            file,
            dirty: AtomicBool::new(false),
            sorted: Mutex::new(HashMap::new()),
            listener: Mutex::new(None),
            added: Mutex::new(None),
            attrs,
            builds: AtomicUsize::new(0),
            overrides: RwLock::new(HashMap::new()),
            seen: Mutex::new(HashMap::new()),
        }
    }

    /// Wird nach jeder Änderung je betroffener Rolle aufgerufen (App: Ereignis `files-index`)
    pub fn on_change(&self, listener: impl Fn(&str) + Send + Sync + 'static) {
        *self.listener.lock().expect("index poisoned") = Some(Arc::new(Box::new(listener)));
    }

    /// Nach einem Neuaufbau gegenüber dem gespeicherten bzw. vorigen Stand hinzugekommene Dateien (App: `files-added`)
    pub fn on_added(&self, listener: impl Fn(&str, Vec<String>) + Send + Sync + 'static) {
        *self.added.lock().expect("index poisoned") = Some(Arc::new(Box::new(listener)));
    }

    /// Hinzugekommene Dateien eines Orts je tiefster Rolle melden
    fn report_added(&self, place: &str, rels: Vec<String>) {
        let Some(listener) = self.added.lock().expect("index poisoned").clone() else { return };
        let layout = self.layout();
        let roles: Vec<(&str, &str)> = layout.roles_in(place).collect();
        let mut by_role: HashMap<&str, Vec<String>> = HashMap::new();
        for rel in rels {
            let best = roles.iter().filter_map(|(id, prefix)| layout.strip(&rel, prefix).map(|inner| (*id, prefix.len(), inner.to_string()))).max_by_key(|(_, len, _)| *len);
            if let Some((id, _, inner)) = best {
                by_role.entry(id).or_default().push(inner);
            }
        }
        for (role, list) in by_role {
            listener(role, list);
        }
    }

    fn changed<'a>(&self, roles: impl IntoIterator<Item = &'a str>) {
        self.dirty.store(true, AtomicOrdering::Relaxed);
        let listener = self.listener.lock().expect("index poisoned").clone();
        if let Some(l) = listener {
            for role in roles {
                l(role);
            }
        }
    }

    pub fn layout(&self) -> Arc<Layout> {
        Arc::clone(&self.layout.read().expect("index poisoned"))
    }

    /// Anzahl geführter Bäume (= Orte)
    #[cfg(test)]
    pub fn place_count(&self) -> usize {
        self.places.read().expect("index poisoned").len()
    }

    /// Anzahl vollständiger Einlesevorgänge seit dem Start
    #[cfg(test)]
    pub fn build_count(&self) -> usize {
        self.builds.load(AtomicOrdering::Relaxed)
    }

    /// Genau diese Rollen führen (Orte werden hier bestimmt). Siehe [`FileIndex::set_layout`].
    #[cfg(test)]
    pub fn set_roots(self: &Arc<Self>, wanted: &[(String, PathBuf)], background: bool) {
        self.set_layout(Arc::new(Layout::of(wanted)), background);
    }

    /// Genau diese Orte führen. Neue/umgezogene: gespeicherten Stand sofort nutzen (falls vorhanden), dann im
    /// Hintergrund neu einlesen. `background: false` (Tests, Messung) baut sofort. Neue Rollen auf einem schon
    /// geführten Ort lesen nichts ein.
    pub fn set_layout(self: &Arc<Self>, layout: Arc<Layout>, background: bool) {
        let old = std::mem::replace(&mut *self.layout.write().expect("index poisoned"), Arc::clone(&layout));
        let mut stale = Vec::new();
        {
            let mut places = self.places.write().expect("index poisoned");
            places.retain(|key, e| layout.place(key).is_some_and(|p| p.path == e.tree.path));
            for p in layout.places() {
                if !places.contains_key(&p.key) {
                    places.insert(p.key.clone(), Entry { tree: Tree::scoped(p.path.clone(), self.scope_for(&layout, &p.key)), ready: false });
                    stale.push((p.key.clone(), p.path.clone()));
                }
            }
        }
        // neue Rollen auf einem vorhandenen, fertigen Ort: Seite fragt neu
        let fresh: Vec<&str> = {
            let places = self.places.read().expect("index poisoned");
            layout
                .role_ids()
                .filter(|id| old.role(id) != layout.role(id))
                .filter(|id| layout.role(id).is_some_and(|r| places.get(&r.place).is_some_and(|e| e.ready)))
                .map(String::as_str)
                .collect()
        };
        if !fresh.is_empty() {
            self.changed(fresh);
        }
        if stale.is_empty() {
            return;
        }
        // gespeicherter Stand (je Ort nach Pfad)
        if let Some(saved) = self.file.as_deref().and_then(|f| load(f).ok()) {
            let mut places = self.places.write().expect("index poisoned");
            for (_, tree) in saved {
                if let Some(e) = places.values_mut().find(|e| !e.ready && e.tree.path == tree.path) {
                    let scope = Arc::clone(&e.tree.scope);
                    e.tree = tree;
                    e.tree.scope = scope;
                    e.ready = true;
                }
            }
        }
        for (key, path) in stale {
            self.rebuild(&key, &path, background);
        }
    }

    /// Suchbereich eines Orts: jede Rolle darauf aufgenommen, dazu ihre Einstellungen („In Suche aufnehmen“)
    fn scope_for(&self, layout: &Layout, place: &str) -> Arc<Scope> {
        let overrides = self.overrides.read().expect("index poisoned");
        let (mut include, mut exclude) = (Vec::new(), Vec::new());
        for (id, prefix) in layout.roles_in(place) {
            include.push(prefix.to_string());
            if let Some((inc, exc)) = overrides.get(id) {
                include.extend(inc.iter().map(|r| join(prefix, r)));
                exclude.extend(exc.iter().map(|r| join(prefix, r)));
            }
        }
        Arc::new(Scope::new(include, exclude, layout.folds()))
    }

    /// Einstellungen der Rollen zum Suchbereich setzen; Orte, deren Bereich sich ändert, werden im Hintergrund neu
    /// eingelesen
    pub fn set_overrides(self: &Arc<Self>, overrides: HashMap<String, Overrides>) {
        if *self.overrides.read().expect("index poisoned") == overrides {
            return;
        }
        *self.overrides.write().expect("index poisoned") = overrides;
        let layout = self.layout();
        let stale: Vec<(String, PathBuf)> = {
            let mut places = self.places.write().expect("index poisoned");
            let mut out = Vec::new();
            for (key, e) in places.iter_mut() {
                let scope = self.scope_for(&layout, key);
                if *scope != *e.tree.scope {
                    e.tree.scope = scope;
                    if e.ready {
                        out.push((key.clone(), e.tree.path.clone()));
                    }
                }
            }
            out
        };
        for (key, path) in stale {
            self.rebuild(&key, &path, true);
        }
    }

    /// Ausgenommenen Ordner einer Rolle beim Öffnen einlesen (eine Ebene). Liefert, ob sich etwas änderte.
    pub fn open_dir(&self, root_id: &str, rel: &str) -> bool {
        let layout = self.layout();
        let Some(role) = layout.role(root_id) else { return false };
        let at = join(&role.prefix, rel);
        {
            let places = self.places.read().expect("index poisoned");
            let Some(e) = places.get(&role.place).filter(|e| e.ready) else { return false };
            if !e.tree.find(&at).is_some_and(|d| e.tree.nodes[d as usize].shallow()) {
                return false;
            }
        }
        let changed = {
            let mut places = self.places.write().expect("index poisoned");
            places.get_mut(&role.place).is_some_and(|e| e.tree.open(&at, self.attrs))
        };
        if changed {
            self.dirty.store(true, AtomicOrdering::Relaxed);
        }
        changed
    }

    /// Ort neu einlesen (bei `background` in eigenem Thread; läuft schon einer, wird er nicht verdoppelt)
    pub fn rebuild(self: &Arc<Self>, place: &str, path: &Path, background: bool) {
        {
            let mut building = self.building.lock().expect("index poisoned");
            if building.get(place).is_some_and(|p| p == path) {
                return;
            }
            building.insert(place.to_string(), path.to_path_buf());
        }
        let this = Arc::clone(self);
        let (key, path) = (place.to_string(), path.to_path_buf());
        let layout = self.layout();
        let scope = self.scope_for(&layout, place);
        let seen = Arc::new(AtomicUsize::new(0));
        self.seen.lock().expect("index poisoned").insert(place.to_string(), Arc::clone(&seen));
        // Einlesen beginnt: die Seite sieht nach (Aktivitäten-Knopf) – nur die äußerste Rolle, nicht jedes Projekt darin
        if let Some((outer, _)) = layout.roles_in(place).min_by_key(|(id, prefix)| (prefix.len(), *id)) {
            let listener = self.listener.lock().expect("index poisoned").clone();
            if let Some(l) = listener {
                l(outer);
            }
        }
        let job = move || {
            if background {
                crate::load::background_thread();
            }
            this.builds.fetch_add(1, AtomicOrdering::Relaxed);
            let built = build_counted(&path, this.attrs, Arc::clone(&scope), background, &seen);
            this.building.lock().expect("index poisoned").remove(&key);
            this.seen.lock().expect("index poisoned").remove(&key);
            let mut places = this.places.write().expect("index poisoned");
            let Some(entry) = places.get_mut(&key).filter(|e| e.tree.path == path) else { return };
            let mut added = Vec::new();
            match built {
                Ok(mut tree) => {
                    tree.generation = entry.tree.generation + 1;
                    // nur gegen einen echten früheren Stand (gespeichert oder vorher gelesen), nie beim allerersten Lesen
                    if entry.ready {
                        added = added_files(&entry.tree, &tree, ADDED_LIMIT);
                    }
                    entry.tree = tree;
                    entry.ready = true;
                }
                // Ort fehlt (noch): leer, aber bereit
                Err(_) => {
                    entry.tree = Tree::scoped(path.clone(), Arc::clone(&scope));
                    entry.ready = true;
                }
            }
            drop(places);
            // Suchbereich hat sich während des Einlesens geändert: noch einmal mit dem neuen
            if *this.scope_for(&this.layout(), &key) != *scope {
                this.rebuild(&key, &path, background);
            }
            if !added.is_empty() {
                this.report_added(&key, added);
            }
            let layout = this.layout();
            this.changed(layout.roles_in(&key).map(|(id, _)| id));
        };
        if background {
            std::thread::Builder::new().name("bergwork-index".into()).spawn(job).expect("Thread");
        } else {
            job();
        }
    }

    /// Geänderte Ordner einer Rolle abgleichen (Pfade relativ zur Rolle); `None` = ganzen Ort neu
    #[cfg(test)]
    pub fn refresh(self: &Arc<Self>, root_id: &str, dirs: Option<&[String]>) {
        let layout = self.layout();
        let Some(role) = layout.role(root_id) else { return };
        let dirs: Option<Vec<String>> = dirs.map(|d| d.iter().map(|rel| join(&role.prefix, rel)).collect());
        self.refresh_place(&role.place, dirs.as_deref());
    }

    /// Geänderte Ordner eines Orts (vom Watcher, Pfade relativ zum Ort) abgleichen; `None` = ganzen Ort neu.
    /// Benachrichtigt jede Rolle, in deren Bereich sich etwas änderte – auch die äußeren (Unternehmensablage).
    pub fn refresh_place(self: &Arc<Self>, place: &str, dirs: Option<&[String]>) {
        let Some(dirs) = dirs else {
            let path = self.places.read().expect("index poisoned").get(place).map(|e| e.tree.path.clone());
            if let Some(path) = path {
                self.rebuild(place, &path, true);
            }
            return;
        };
        let layout = self.layout();
        let roles: Vec<(&str, &str)> = layout.roles_in(place).collect();
        let notify: Vec<&str> = {
            let mut places = self.places.write().expect("index poisoned");
            let Some(entry) = places.get_mut(place) else { return };
            // Rollen unterhalb eines geänderten Ordners: zählt nur, wenn ihr eigener Ordner kam, ging oder umzog
            let below = |prefix: &str| dirs.iter().any(|d| layout.strip(prefix, d).is_some_and(|rest| !rest.is_empty()));
            let before: Vec<Option<u32>> = roles.iter().map(|(_, p)| if below(p) { entry.tree.find(p) } else { None }).collect();
            let mut touched = Vec::new();
            for dir in dirs {
                if entry.tree.refresh_dir(dir, self.attrs) {
                    touched.push(dir.as_str());
                }
            }
            if touched.is_empty() {
                return;
            }
            roles
                .iter()
                .zip(before)
                .filter(|((_, prefix), was)| touched.iter().any(|d| layout.strip(d, prefix).is_some()) || (below(prefix) && entry.tree.find(prefix) != *was))
                .map(|((id, _), _)| *id)
                .collect()
        };
        self.dirty.store(true, AtomicOrdering::Relaxed);
        if !notify.is_empty() {
            self.changed(notify);
        }
    }

    /// Je Rolle wie bisher; Zahlen nur unterhalb der Rolle
    pub fn status(&self) -> Vec<RootStatus> {
        let building = self.building.lock().expect("index poisoned").clone();
        let seen: HashMap<String, usize> = self.seen.lock().expect("index poisoned").iter().map(|(k, v)| (k.clone(), v.load(AtomicOrdering::Relaxed))).collect();
        let layout = self.layout();
        let places = self.places.read().expect("index poisoned");
        let mut out: Vec<RootStatus> = layout
            .role_ids()
            .filter_map(|id| {
                let role = layout.role(id)?;
                let e = places.get(&role.place)?;
                let (mut files, folders) = e.tree.find(&role.prefix).map_or((0, 0), |base| e.tree.counts_under(base));
                let building = building.contains_key(&role.place);
                // beim Einlesen: bisher gelesene Dateien des ganzen Orts (der alte Stand bzw. 0 stünde sonst still)
                if building {
                    files = files.max(seen.get(&role.place).copied().unwrap_or(0));
                }
                Some(RootStatus { root_id: id.clone(), path: role.path.clone(), ready: e.ready, building, files, folders, generation: e.tree.generation })
            })
            .collect();
        out.sort_by(|a, b| a.root_id.cmp(&b.root_id));
        out
    }

    /// Baum und Ordner der Rolle (im Ort)
    fn base<'a>(layout: &'a Layout, places: &'a HashMap<String, Entry>, root_id: &str) -> Option<(&'a str, &'a Tree, u32)> {
        let role = layout.role(root_id)?;
        let tree = &places.get(&role.place)?.tree;
        let base = tree.find(&role.prefix).filter(|b| tree.nodes[*b as usize].dir)?;
        Some((role.place.as_str(), tree, base))
    }

    /// Ordnerinhalt sortiert (Ordner zuerst), seitenweise. `None`, wenn Rolle oder Ordner unbekannt.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn list(&self, root_id: &str, rel: &str, sort: SortKey, desc: bool, offset: usize, limit: usize) -> Option<Page> {
        self.list_ordered(root_id, rel, &ListOrder { sort, desc, ..ListOrder::default() }, offset, limit)
    }

    /// Ordnerinhalt in der Reihenfolge `order` (gemischt, nach Datum gruppiert), seitenweise.
    pub fn list_ordered(&self, root_id: &str, rel: &str, order: &ListOrder, offset: usize, limit: usize) -> Option<Page> {
        let layout = self.layout();
        let places = self.places.read().expect("index poisoned");
        let (place, tree, base) = Self::base(&layout, &places, root_id)?;
        let dir = tree.find_from(base, rel).filter(|d| tree.nodes[*d as usize].dir)?;
        // je Ort und Ordner: Unternehmens- und Projektansicht teilen sich die Sortierung
        let key = (place.to_string(), dir, order.clone());
        let (list, counts) = {
            let mut cache = self.sorted.lock().expect("index poisoned");
            match cache.get(&key) {
                Some((generation, list, counts)) if *generation == tree.generation => (Arc::clone(list), Arc::clone(counts)),
                _ => {
                    let (list, counts) = Self::order_kids(&tree.nodes, &tree.kids[dir as usize], order);
                    let (list, counts) = (Arc::new(list), Arc::new(counts));
                    if cache.len() > 32 {
                        cache.clear();
                    }
                    cache.insert(key, (tree.generation, Arc::clone(&list), Arc::clone(&counts)));
                    (list, counts)
                }
            }
        };
        let total = list.len();
        let prefix = tree.rel_from(dir, base);
        let items = (offset..total.min(offset.saturating_add(limit)))
            .map(|i| {
                let idx = list[i];
                let name = &tree.nodes[idx as usize].name;
                item(root_id, tree, idx, if prefix.is_empty() { name.to_string() } else { format!("{prefix}/{name}") })
            })
            .collect();
        let groups = (!order.groups.is_empty()).then(|| counts.to_vec());
        Some(Page { total, offset, generation: tree.generation, items, groups })
    }

    /// Geschwister liegen schon nach Namen sortiert: andere Schlüssel stabil darüber (gleiche Werte bleiben nach Namen
    /// geordnet) – ohne einen einzigen Namensvergleich. Ordner zuerst, außer gemischt oder gruppiert.
    fn order_kids(n: &[Node], kids: &[u32], order: &ListOrder) -> (Vec<u32>, Vec<usize>) {
        let sort_part = |part: &mut Vec<u32>| {
            match order.sort {
                SortKey::Name => {}
                SortKey::Modified => part.sort_by_key(|k| n[*k as usize].mtime_ms),
                SortKey::Size => part.sort_by_key(|k| n[*k as usize].size),
                SortKey::Type => part.sort_by(|a, b| ext(&n[*a as usize].key).cmp(ext(&n[*b as usize].key))),
            }
            if order.desc {
                part.reverse();
            }
        };
        if !order.mixed && order.groups.is_empty() {
            // absteigend: Ordner bleiben trotzdem oben
            let (mut folders, mut files): (Vec<u32>, Vec<u32>) = kids.iter().partition(|k| n[**k as usize].dir);
            sort_part(&mut folders);
            sort_part(&mut files);
            folders.append(&mut files);
            return (folders, Vec::new());
        }
        let mut all = kids.to_vec();
        sort_part(&mut all);
        if order.groups.is_empty() {
            return (all, Vec::new());
        }
        let bucket = |k: &u32| {
            let m = n[*k as usize].mtime_ms;
            order.groups.iter().position(|b| m >= *b).unwrap_or(order.groups.len())
        };
        all.sort_by_key(bucket);
        let mut counts = vec![0; order.groups.len() + 1];
        for k in &all {
            counts[bucket(k)] += 1;
        }
        (all, counts)
    }

    /// Einzelner Eintrag
    pub fn stat(&self, root_id: &str, rel: &str) -> Option<Item> {
        let layout = self.layout();
        let places = self.places.read().expect("index poisoned");
        let (_, tree, base) = Self::base(&layout, &places, root_id)?;
        let idx = tree.find_from(base, rel)?;
        Some(item(root_id, tree, idx, tree.rel_from(idx, base)))
    }

    /// Mehrere Einträge einer Rolle auf einmal (ein Aufruf statt vieler)
    pub fn stats(&self, root_id: &str, rels: &[String]) -> Vec<Option<Item>> {
        let layout = self.layout();
        let places = self.places.read().expect("index poisoned");
        let Some((_, tree, base)) = Self::base(&layout, &places, root_id) else { return vec![None; rels.len()] };
        rels.iter().map(|rel| tree.find_from(base, rel).map(|idx| item(root_id, tree, idx, tree.rel_from(idx, base)))).collect()
    }

    /// Namenssuche über alle (bzw. die gewählten) Rollen. Jeder Ort wird einmal durchsucht, jede Datei zählt einmal
    /// und gehört der innersten gewählten Rolle (Projekt vor Unternehmensablage).
    pub fn search(&self, query: &str, scope: &SearchScope, limit: usize) -> Hits {
        let started = std::time::Instant::now();
        let folded = fold(query);
        let tokens: Vec<(String, memchr::memmem::Finder<'static>)> = folded.split_whitespace().map(|t| (t.to_string(), memchr::memmem::Finder::new(t.as_bytes()).into_owned())).collect();
        if tokens.is_empty() || limit == 0 {
            return Hits { total: 0, items: Vec::new(), micros: 0 };
        }
        let layout = self.layout();
        let places = self.places.read().expect("index poisoned");
        // gewählte Bereiche: (Rolle, Ort, Ordner im Ort)
        let mut ids: Vec<&String> = match &scope.root_id {
            Some(r) => layout.role_ids().filter(|id| *id == r).collect(),
            None => layout.role_ids().filter(|id| scope.roots.is_empty() || scope.roots.contains(id)).collect(),
        };
        ids.sort();
        // je Ort: gesuchter Ordner → (Rolle, Ordner der Rolle)
        let mut by_place: std::collections::BTreeMap<&str, Bases> = std::collections::BTreeMap::new();
        for (ri, id) in ids.iter().enumerate() {
            let Some(role) = layout.role(id) else { continue };
            let Some(entry) = places.get(&role.place) else { continue };
            let is_dir = |b: &u32| entry.tree.nodes[*b as usize].dir;
            let Some(role_base) = entry.tree.find(&role.prefix).filter(is_dir) else { continue };
            let base = match (&scope.root_id, &scope.rel) {
                (Some(_), Some(rel)) => match entry.tree.find_from(role_base, rel).filter(is_dir) {
                    Some(b) => b,
                    None => continue,
                },
                _ => role_base,
            };
            // gleiche Stelle zweimal gewählt (zwei Rollen, ein Ordner): die erste nach ID
            by_place.entry(role.place.as_str()).or_default().entry(base).or_insert((ri, role_base));
        }
        // unscharf erst ab 3 Zeichen, sonst trifft fast alles
        let fuzzy = folded.chars().filter(|c| !c.is_whitespace()).count() >= 3;
        let (mut exact, mut loose) = (BinaryHeap::new(), BinaryHeap::new());
        let (mut exact_total, mut loose_total) = (0usize, 0usize);
        let order: Vec<(&str, &Bases)> = by_place.iter().map(|(k, v)| (*k, v)).collect();
        for (pi, (place, bases)) in order.iter().enumerate() {
            let tree = &places[*place].tree;
            let want = |idx: u32, n: &Node| {
                let kind = match scope.kind.as_deref() {
                    Some("file") => !n.dir,
                    Some("folder") => n.dir,
                    _ => true,
                };
                kind && tree.owner(idx, bases).is_some()
            };
            let ((ne, found_exact), (nl, found_loose)) = search_tree(tree, &tokens, fuzzy, limit, &want);
            exact_total += ne;
            loose_total += nl;
            for (score, idx) in found_exact {
                top_k(&mut exact, Ranked { score, root: pi, idx }, limit);
            }
            for (score, idx) in found_loose {
                top_k(&mut loose, Ranked { score, root: pi, idx }, limit);
            }
        }
        // Unscharfe Treffer nur, wenn die genauen nicht reichen
        let mut ranked = exact.into_sorted_vec();
        let mut total = exact_total;
        if ranked.len() < limit {
            let mut more = loose.into_sorted_vec();
            more.truncate(limit - ranked.len());
            total += loose_total;
            ranked.extend(more);
        }
        let items = ranked
            .into_iter()
            .filter_map(|r| {
                let (place, bases) = order[r.root];
                let tree = &places[place].tree;
                let (_, (ri, role_base)) = tree.owner(r.idx, bases)?;
                Some(item(ids[ri], tree, r.idx, tree.rel_from(r.idx, role_base)))
            })
            .collect();
        Hits { total, items, micros: u64::try_from(started.elapsed().as_micros()).unwrap_or(u64::MAX) }
    }

    /// Lokal vorhandene Dateien im Suchbereich (für Inhaltssuche und Texterkennung), je Ort einmal: (Ort, Pfad des Orts, Pfad im Ort, Größe, Änderungszeit)
    pub fn local_files(&self, accept: impl Fn(&str, u64) -> bool) -> Vec<(String, PathBuf, String, u64, u64)> {
        let places = self.places.read().expect("index poisoned");
        let mut out = Vec::new();
        for (key, e) in places.iter() {
            for (i, n) in e.tree.nodes.iter().enumerate().skip(1) {
                let idx = u32::try_from(i).unwrap_or(u32::MAX);
                // nie aus ausgenommenen Ordnern (Programm, Cache, System) und keine Programmdateien
                if n.alive && !n.dir && n.attrs & attr::REMOTE == 0 && !e.tree.out_of_scope(idx) && accept(&n.name, n.size) {
                    out.push((key.clone(), e.tree.path.clone(), e.tree.rel(idx), n.size, n.mtime_ms));
                }
            }
        }
        out
    }

    /// Datei `rel` im Ort `place` → (innerste Rolle, Pfad relativ zur Rolle); nur unter `roles` (leer = alle)
    pub fn owner_of(&self, place: &str, rel: &str, roles: &[String]) -> Option<(String, String)> {
        let layout = self.layout();
        layout
            .roles_in(place)
            .filter(|(id, _)| roles.is_empty() || roles.iter().any(|r| r == id))
            .filter_map(|(id, prefix)| layout.strip(rel, prefix).filter(|rest| !rest.is_empty()).map(|rest| (prefix.len(), id, rest)))
            .max_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(a.1)))
            .map(|(_, id, rest)| (id.to_string(), rest.to_string()))
    }

    /// Ordner einer Rolle wie `fsops::scan` (Pfade relativ zur Rolle, `max_depth` 1 = nur direkte Einträge), aber aus
    /// dem Index statt von der Platte. `None`, wenn der Index hier nicht sicher aktuell ist (Ort noch nicht oder gerade
    /// neu eingelesen, `current` verneint – etwa ohne laufenden Dateiwächter – oder Ordner unbekannt): dann liest der
    /// Aufrufer von der Platte.
    pub fn scan(&self, root_id: &str, rel: &str, max_depth: Option<u32>, current: impl Fn(&str) -> bool) -> Option<Vec<crate::fsops::ScanEntry>> {
        let layout = self.layout();
        let role = layout.role(root_id)?;
        // Ordner der Rolle nicht mehr auf der Platte (#338, Windows-Abnahme 0.1.78: lokaler Projektordner umbenannt, der
        // Wächter hängt am umbenannten Ordner, der Index kennt den alten noch): nicht aus dem Index, der Aufrufer liest von
        // der Platte (`fsops::scan` → None = fehlt) – dieselbe Prüfung wie beim Schreiben (`Roots::check_present`)
        if !role.path.is_dir() {
            return None;
        }
        if self.building.lock().expect("index poisoned").contains_key(&role.place) || !current(&role.place) {
            return None;
        }
        let places = self.places.read().expect("index poisoned");
        let entry = places.get(&role.place).filter(|e| e.ready)?;
        let tree = &entry.tree;
        let base = tree.find(&role.prefix).filter(|b| tree.nodes[*b as usize].dir)?;
        let start = tree.find_from(base, rel.trim_matches('/')).filter(|d| tree.nodes[*d as usize].dir)?;
        let max_depth = max_depth.unwrap_or(u32::MAX);
        let mut out = Vec::new();
        let mut stack: Vec<(u32, u32)> = tree.kids[start as usize].iter().rev().map(|k| (*k, 0)).collect();
        while let Some((idx, depth)) = stack.pop() {
            let n = &tree.nodes[idx as usize];
            out.push(crate::fsops::ScanEntry {
                rel: tree.rel_from(idx, base),
                kind: if n.dir { "folder" } else { "file" },
                size: n.size,
                mtime_ms: n.mtime_ms,
                birthtime_ms: n.birth_ms,
                cloud: cloud_of(n.attrs),
                // wie die Platte (fsops::walk): versteckt/System aus denselben Attributen – zählt nie als Download
                hidden: crate::fsops::is_hidden(n.attrs),
                denied: false,
                protected: crate::fsops::is_protected(n.attrs),
            });
            // wie die Platte: nicht befüllte Online-Ordner nicht betreten; ausgenommene erst nach dem Öffnen
            if n.dir && depth + 1 < max_depth && !n.unentered() {
                stack.extend(tree.kids[idx as usize].iter().rev().map(|k| (*k, depth + 1)));
            }
        }
        Some(out)
    }

    /// Für die Nachprüfung ohne Wächter-Meldung (`watch::sweep`): Pfad des Orts und je Ordner im Index (relativ, "" =
    /// Ort selbst) die zuletzt gesehene Änderungszeit. `None`, wenn der Ort (noch) nicht eingelesen ist.
    pub fn dir_stamps(&self, place: &str) -> Option<(PathBuf, Vec<(String, u64)>)> {
        if self.building.lock().expect("index poisoned").contains_key(place) {
            return None;
        }
        let places = self.places.read().expect("index poisoned");
        let e = places.get(place).filter(|e| e.ready)?;
        let t = &e.tree;
        let mut out = vec![(String::new(), t.nodes[ROOT as usize].mtime_ms)];
        let mut stack: Vec<u32> = t.kids[ROOT as usize].clone();
        while let Some(i) = stack.pop() {
            let n = &t.nodes[i as usize];
            // nicht befüllte Online-Ordner: nicht betreten (Aufzählen würde sie aus der Cloud holen); ausgenommene, nie
            // geöffnete auch nicht (ein Kartencache ändert sich ständig)
            if !n.dir || !n.alive || n.unentered() {
                continue;
            }
            out.push((t.rel(i), n.mtime_ms));
            stack.extend_from_slice(&t.kids[i as usize]);
        }
        Some((t.path.clone(), out))
    }

    /// Änderungszeiten von Ordnern nach der Nachprüfung übernehmen (sonst gälten sie beim nächsten Mal wieder als
    /// geändert; die eigene Zeit eines Ordners steht sonst nur in der Aufzählung seines Elternordners)
    pub fn set_dir_mtimes(&self, place: &str, stamps: &[(String, u64)]) {
        let mut places = self.places.write().expect("index poisoned");
        let Some(e) = places.get_mut(place) else { return };
        for (rel, ms) in stamps {
            if let Some(i) = e.tree.find(rel).filter(|i| e.tree.nodes[*i as usize].dir) {
                e.tree.nodes[i as usize].mtime_ms = *ms;
            }
        }
    }

    /// Nach eigenen Dateioperationen (anlegen, schreiben, verschieben …): die Elternordner der Pfade sofort abgleichen,
    /// damit Einlesen aus dem Index nicht auf den Dateiwächter warten muss
    pub fn touch_paths(self: &Arc<Self>, paths: &[PathBuf]) {
        let layout = self.layout();
        let mut by_place: HashMap<&str, Vec<String>> = HashMap::new();
        for path in paths {
            let Some(place) = layout.places().iter().find(|p| crate::fsops::inside(path, &p.path)) else { continue };
            let parts: Vec<String> = path.components().skip(place.path.components().count()).map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
            if parts.is_empty() {
                continue;
            }
            let parent = parts[..parts.len() - 1].join("/");
            let dirs = by_place.entry(place.key.as_str()).or_default();
            if !dirs.contains(&parent) {
                dirs.push(parent);
            }
        }
        for (place, dirs) in by_place {
            self.refresh_place(place, Some(&dirs));
        }
    }

    /// Speichern, falls seit dem letzten Mal geändert
    pub fn save_if_dirty(&self) -> std::io::Result<()> {
        let Some(file) = &self.file else { return Ok(()) };
        if !self.dirty.swap(false, AtomicOrdering::Relaxed) {
            return Ok(());
        }
        let bytes = {
            let places = self.places.read().expect("index poisoned");
            encode(places.iter().filter(|(_, e)| e.ready).map(|(key, e)| (key.as_str(), &e.tree)))
        };
        crate::fsops::replace_file(file, &bytes)
    }
}

type Found = (usize, Vec<(u32, u32)>);

/// (genaue Treffer, unscharfe Treffer) je mit Gesamtzahl und den besten `limit`; ab 40 000 Einträgen parallel
fn search_tree(tree: &Tree, tokens: &[(String, memchr::memmem::Finder<'static>)], fuzzy: bool, limit: usize, want: &(dyn Fn(u32, &Node) -> bool + Sync)) -> (Found, Found) {
    let scan = |range: std::ops::Range<usize>| -> (Found, Found) {
        let (mut exact, mut loose) = (BinaryHeap::new(), BinaryHeap::new());
        let (mut ne, mut nl) = (0, 0);
        for i in range {
            let n = &tree.nodes[i];
            let idx = u32::try_from(i).unwrap_or(u32::MAX);
            if i == 0 || !n.alive {
                continue;
            }
            let s = score(&n.key, tokens, fuzzy);
            if s == 0 || !want(idx, n) {
                continue;
            }
            if s >= 200 {
                ne += 1;
                top_k(&mut exact, Ranked { score: s, root: 0, idx }, limit);
            } else {
                nl += 1;
                top_k(&mut loose, Ranked { score: s, root: 0, idx }, limit);
            }
        }
        let flat = |h: BinaryHeap<Ranked>| h.into_iter().map(|r| (r.score, r.idx)).collect::<Vec<_>>();
        ((ne, flat(exact)), (nl, flat(loose)))
    };
    let len = tree.nodes.len();
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
    if len < 40_000 || threads == 1 {
        return scan(0..len);
    }
    let chunk = len.div_ceil(threads);
    let parts: Vec<(Found, Found)> = std::thread::scope(|s| {
        let handles: Vec<_> = (0..threads).map(|t| s.spawn(move || scan(t * chunk..((t + 1) * chunk).min(len)))).collect();
        handles.into_iter().map(|h| h.join().expect("Suche")).collect()
    });
    let mut out: (Found, Found) = ((0, Vec::new()), (0, Vec::new()));
    for (e, l) in parts {
        out.0 .0 += e.0;
        out.0 .1.extend(e.1);
        out.1 .0 += l.0;
        out.1 .1.extend(l.1);
    }
    out
}

// ---------------------------------------------------------------- Persistenz (kompakt, binär)

/// Version 2: mit Anlegezeit (ältere Dateien werden verworfen und neu eingelesen)
const MAGIC: &[u8; 8] = b"BWINDEX2";

fn put_str(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&u32::try_from(s.len()).unwrap_or(u32::MAX).to_le_bytes());
    out.extend_from_slice(s.as_bytes());
}

fn encode<'a>(trees: impl Iterator<Item = (&'a str, &'a Tree)>) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 << 20);
    out.extend_from_slice(MAGIC);
    let trees: Vec<_> = trees.collect();
    out.extend_from_slice(&u32::try_from(trees.len()).unwrap_or(0).to_le_bytes());
    for (id, tree) in trees {
        put_str(&mut out, id);
        put_str(&mut out, &tree.path.to_string_lossy());
        // nur lebende Knoten, Eltern vor Kindern (Tiefensuche), Indizes neu vergeben
        let mut order: Vec<(u32, u32)> = Vec::new(); // (alter Index, neuer Elternindex)
        let mut stack = vec![(ROOT, 0u32)];
        let mut next = 0u32;
        while let Some((idx, parent)) = stack.pop() {
            let mine = next;
            next += 1;
            order.push((idx, parent));
            for k in tree.kids[idx as usize].iter().rev() {
                stack.push((*k, mine));
            }
        }
        out.extend_from_slice(&u32::try_from(order.len()).unwrap_or(0).to_le_bytes());
        for (idx, parent) in order.into_iter().skip(1) {
            let n = &tree.nodes[idx as usize];
            out.extend_from_slice(&parent.to_le_bytes());
            // Bit 0 Ordner, darüber die Flags des Suchbereichs (ältere Dateien: nur 0/1)
            out.push(u8::from(n.dir) | (n.flags << 1));
            out.extend_from_slice(&n.attrs.to_le_bytes());
            out.extend_from_slice(&n.size.to_le_bytes());
            out.extend_from_slice(&n.mtime_ms.to_le_bytes());
            out.extend_from_slice(&n.birth_ms.to_le_bytes());
            out.extend_from_slice(&u16::try_from(n.name.len()).unwrap_or(0).to_le_bytes());
            out.extend_from_slice(n.name.as_bytes());
        }
    }
    out
}

struct Reader<'a>(&'a [u8]);
impl Reader<'_> {
    fn take(&mut self, n: usize) -> std::io::Result<&[u8]> {
        if self.0.len() < n {
            return Err(std::io::Error::other(tr("Index-Datei unvollständig", "Index file incomplete")));
        }
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }
    fn u16(&mut self) -> std::io::Result<u16> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().expect("2")))
    }
    fn u32(&mut self) -> std::io::Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().expect("4")))
    }
    fn u64(&mut self) -> std::io::Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().expect("8")))
    }
    fn string(&mut self, len: usize) -> std::io::Result<String> {
        String::from_utf8(self.take(len)?.to_vec()).map_err(std::io::Error::other)
    }
}

pub fn load(file: &Path) -> std::io::Result<Vec<(String, Tree)>> {
    let mut bytes = Vec::new();
    std::fs::File::open(file)?.read_to_end(&mut bytes)?;
    decode(&bytes)
}

fn decode(bytes: &[u8]) -> std::io::Result<Vec<(String, Tree)>> {
    let mut r = Reader(bytes);
    if r.take(8)? != MAGIC {
        return Err(std::io::Error::other(tr("keine Index-Datei", "no index file")));
    }
    let count = r.u32()?;
    let mut out = Vec::new();
    for _ in 0..count {
        let len = r.u32()? as usize;
        let id = r.string(len)?;
        let len = r.u32()? as usize;
        let mut tree = Tree::new(PathBuf::from(r.string(len)?));
        let nodes = r.u32()? as usize;
        tree.nodes.reserve(nodes);
        tree.kids.reserve(nodes);
        for _ in 1..nodes {
            let parent = r.u32()?;
            if parent as usize >= tree.nodes.len() {
                return Err(std::io::Error::other(tr("Index-Datei beschädigt", "Index file damaged")));
            }
            let kind = r.take(1)?[0];
            let (dir, flags) = (kind & 1 == 1, kind >> 1);
            let attrs = r.u32()?;
            let size = r.u64()?;
            let mtime_ms = r.u64()?;
            let birth_ms = r.u64()?;
            let len = r.u16()? as usize;
            let name = r.string(len)?;
            tree.add(Node { key: fold(&name).into(), name: name.into(), parent, dir, alive: true, attrs, size, mtime_ms, birth_ms, flags });
        }
        out.push((id, tree));
    }
    Ok(out)
}

/// Schreibt den Index regelmäßig (alle 15 s, wenn geändert) – kein Sicherungsgegenstand, jederzeit neu aufbaubar.
pub fn start_saver(index: Arc<FileIndex>) {
    let _ = std::thread::Builder::new().name("bergwork-index-save".into()).spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(15));
        let _ = index.save_if_dirty();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-index-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample(dir: &Path) {
        for p in ["26-014 Neubau/01_Eingang", "26-014 Neubau/02_Pläne/Archiv", "26-015 Umbau/01_Eingang"] {
            std::fs::create_dir_all(dir.join(p)).unwrap();
        }
        for (p, n) in [
            ("26-014 Neubau/02_Pläne/Plan 10.pdf", 10),
            ("26-014 Neubau/02_Pläne/Plan 2.pdf", 2),
            ("26-014 Neubau/02_Pläne/Lageplan.dwg", 30),
            ("26-014 Neubau/01_Eingang/angebot.docx", 5),
            ("26-015 Umbau/01_Eingang/Angebot Statik.pdf", 7),
            ("26-014 Neubau/02_Pläne/Archiv/alt.txt", 1),
        ] {
            std::fs::write(dir.join(p), vec![b'x'; n]).unwrap();
        }
    }

    fn index_for(dir: &Path) -> Arc<FileIndex> {
        let index = Arc::new(FileIndex::new(None));
        index.set_roots(&[("lib".into(), dir.to_path_buf())], false);
        index
    }

    #[test]
    fn meldet_bei_geschlossener_app_hinzugekommene_dateien_auch_500_nach_dem_urlaub() {
        let dir = temp("added");
        sample(&dir);
        let file = dir.with_extension("bin");
        let _ = std::fs::remove_file(&file);
        // erster Start: gelesen und gespeichert, nichts gilt als hinzugekommen
        let first = Arc::new(FileIndex::new(Some(file.clone())));
        let seen = Arc::new(Mutex::new(Vec::<(String, Vec<String>)>::new()));
        let s = Arc::clone(&seen);
        first.on_added(move |role, rels| s.lock().unwrap().push((role.to_string(), rels)));
        first.set_roots(&[("company".into(), dir.clone()), ("p14".into(), dir.join("26-014 Neubau"))], false);
        first.save_if_dirty().unwrap();
        assert!(seen.lock().unwrap().is_empty());
        // App zu: Explorer-Kopie (alte Zeitstempel), Scan, 500 Dateien aus dem Urlaub
        std::fs::write(dir.join("26-014 Neubau/01_Eingang/scan.pdf"), b"x").unwrap();
        std::fs::write(dir.join("26-015 Umbau/01_Eingang/kopie.pdf"), b"x").unwrap();
        std::fs::create_dir_all(dir.join("26-014 Neubau/Urlaub")).unwrap();
        for i in 0..500 {
            std::fs::write(dir.join(format!("26-014 Neubau/Urlaub/f{i}.txt")), b"x").unwrap();
        }
        // nächster Start: gespeicherter Stand gegen die Platte
        let second = Arc::new(FileIndex::new(Some(file.clone())));
        let s = Arc::clone(&seen);
        second.on_added(move |role, rels| s.lock().unwrap().push((role.to_string(), rels)));
        second.set_roots(&[("company".into(), dir.clone()), ("p14".into(), dir.join("26-014 Neubau"))], false);
        let got = seen.lock().unwrap().clone();
        let of = |role: &str| got.iter().filter(|(r, _)| r == role).flat_map(|(_, l)| l.clone()).collect::<Vec<_>>();
        let p14 = of("p14");
        // je tiefster Rolle: Projekt-Dateien unter dem Projekt, die andere unter der Ablage
        assert_eq!(p14.len(), 501);
        assert!(p14.contains(&"01_Eingang/scan.pdf".to_string()));
        assert!(p14.contains(&"Urlaub/f499.txt".to_string()));
        assert_eq!(of("company"), vec!["26-015 Umbau/01_Eingang/kopie.pdf".to_string()]);
        // ein dritter Start ohne Änderung meldet nichts mehr (nach dem Speichern)
        second.save_if_dirty().unwrap();
        seen.lock().unwrap().clear();
        let third = Arc::new(FileIndex::new(Some(file.clone())));
        let s = Arc::clone(&seen);
        third.on_added(move |role, rels| s.lock().unwrap().push((role.to_string(), rels)));
        third.set_roots(&[("company".into(), dir.clone()), ("p14".into(), dir.join("26-014 Neubau"))], false);
        assert!(seen.lock().unwrap().is_empty());
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn natural_order_and_folding() {
        assert_eq!(natural_cmp("plan 2.pdf", "plan 10.pdf"), Ordering::Less);
        assert_eq!(natural_cmp("a02", "a2"), Ordering::Equal);
        assert_eq!(fold("Pläne Straße"), "plane strasse");
    }

    #[test]
    fn builds_lists_sorted_pages_and_searches() {
        let dir = temp("build");
        sample(&dir);
        let index = index_for(&dir);
        let st = &index.status()[0];
        assert!(st.ready);
        assert_eq!((st.files, st.folders), (6, 6));
        let page = index.list("lib", "26-014 Neubau/02_Pläne", SortKey::Name, false, 0, 10).unwrap();
        let names: Vec<_> = page.items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, vec!["Archiv", "Lageplan.dwg", "Plan 2.pdf", "Plan 10.pdf"], "Ordner zuerst, natürlich sortiert");
        assert_eq!(page.items[0].count, Some(1));
        assert_eq!(page.items[1].rel, "26-014 Neubau/02_Pläne/Lageplan.dwg");
        let desc = index.list("lib", "26-014 Neubau/02_Pläne", SortKey::Size, true, 1, 2).unwrap();
        assert_eq!(desc.total, 4);
        assert_eq!(desc.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), vec!["Lageplan.dwg", "Plan 10.pdf"]);
        assert!(index.list("lib", "fehlt", SortKey::Name, false, 0, 10).is_none());

        let hits = index.search("angebot", &SearchScope::default(), 10);
        assert_eq!(hits.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), vec!["angebot.docx", "Angebot Statik.pdf"]);
        assert_eq!(index.search("plane", &SearchScope::default(), 10).items[0].name, "02_Pläne", "ä gefaltet");
        let fuzzy = index.search("lgpln", &SearchScope::default(), 10);
        assert_eq!(fuzzy.items.first().map(|i| i.name.as_str()), Some("Lageplan.dwg"), "unscharf als Teilfolge");
        let scoped = index.search("angebot", &SearchScope { root_id: Some("lib".into()), rel: Some("26-015 Umbau".into()), ..Default::default() }, 10);
        assert_eq!(scoped.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), vec!["Angebot Statik.pdf"]);
        let two = index.search("plan pdf", &SearchScope { kind: Some("file".into()), ..Default::default() }, 10);
        assert_eq!(two.total, 2);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn downloads_nach_datum_ordner_gemischt_und_gruppiert() {
        use std::time::{Duration, SystemTime, UNIX_EPOCH};
        let dir = temp("groups");
        std::fs::create_dir_all(dir.join("Ordner")).unwrap();
        let now = SystemTime::now();
        for (name, at) in [("alt.pdf", UNIX_EPOCH + Duration::from_secs(1_600_000_000)), ("neu.pdf", now + Duration::from_secs(3600))] {
            let f = std::fs::File::create(dir.join(name)).unwrap();
            f.set_modified(at).unwrap();
        }
        let index = index_for(&dir);
        let names = |p: Page| p.items.into_iter().map(|i| i.name).collect::<Vec<_>>();
        let by = |mixed, groups: Vec<u64>, sort| ListOrder { sort, desc: sort == SortKey::Modified, mixed, groups };
        assert_eq!(names(index.list("lib", "", SortKey::Modified, true, 0, 10).unwrap()), vec!["Ordner", "neu.pdf", "alt.pdf"], "Explorer: Ordner zuerst");
        let mixed = index.list_ordered("lib", "", &by(true, vec![], SortKey::Modified), 0, 10).unwrap();
        assert_eq!(mixed.groups, None);
        assert_eq!(names(mixed), vec!["neu.pdf", "Ordner", "alt.pdf"], "gemischt: nur nach Änderung");
        let day = u64::try_from(now.duration_since(UNIX_EPOCH).unwrap().as_millis()).unwrap() - 86_400_000;
        let grouped = index.list_ordered("lib", "", &by(false, vec![day], SortKey::Name), 0, 10).unwrap();
        assert_eq!(grouped.groups, Some(vec![2, 1]));
        assert_eq!(names(grouped), vec!["neu.pdf", "Ordner", "alt.pdf"], "neue Gruppe zuerst, darin nach Namen, Ordner gemischt");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refreshes_changed_folders_incrementally() {
        let dir = temp("refresh");
        sample(&dir);
        let index = index_for(&dir);
        let before = index.status()[0].generation;
        std::fs::create_dir_all(dir.join("26-015 Umbau/03_Neu/Tief")).unwrap();
        std::fs::write(dir.join("26-015 Umbau/03_Neu/Tief/x.pdf"), "x").unwrap();
        std::fs::remove_file(dir.join("26-015 Umbau/01_Eingang/Angebot Statik.pdf")).unwrap();
        std::fs::remove_dir_all(dir.join("26-014 Neubau/02_Pläne/Archiv")).unwrap();
        std::fs::write(dir.join("26-014 Neubau/02_Pläne/Plan 3.pdf"), "x").unwrap();
        index.refresh("lib", Some(&["26-015 Umbau".into(), "26-015 Umbau/01_Eingang".into(), "26-014 Neubau/02_Pläne".into()]));
        assert!(index.status()[0].generation > before);
        assert!(index.stat("lib", "26-015 Umbau/03_Neu/Tief/x.pdf").is_some(), "neuer Ordner ganz eingelesen");
        assert!(index.search("statik", &SearchScope::default(), 5).items.is_empty());
        assert!(index.search("alt.txt", &SearchScope::default(), 5).items.is_empty());
        let names: Vec<_> = index.list("lib", "26-014 Neubau/02_Pläne", SortKey::Name, false, 0, 10).unwrap().items.into_iter().map(|i| i.name).collect();
        assert_eq!(names, vec!["Lageplan.dwg", "Plan 2.pdf", "Plan 3.pdf", "Plan 10.pdf"], "neu eingefügt an der richtigen Stelle");
        // unbekannter Unterordner → nächster bekannter Vorfahre
        std::fs::create_dir_all(dir.join("Neu/A/B")).unwrap();
        index.refresh("lib", Some(&["Neu/A/B".into()]));
        assert!(index.stat("lib", "Neu/A/B").is_some());
        // gelöschter Ordner selbst gemeldet
        std::fs::remove_dir_all(dir.join("Neu")).unwrap();
        index.refresh("lib", Some(&["Neu/A".into()]));
        assert!(index.stat("lib", "Neu").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn persists_and_reloads() {
        let dir = temp("persist");
        let root = dir.join("ablage");
        sample(&root);
        let file = dir.join("index.bin");
        let index = Arc::new(FileIndex::new(Some(file.clone())));
        index.set_roots(&[("lib".into(), root.clone())], false);
        index.save_if_dirty().unwrap();
        let trees = load(&file).unwrap();
        assert_eq!(trees.len(), 1);
        assert_eq!(trees[0].1.counts(), (6, 6));
        assert_eq!(trees[0].1.rel(trees[0].1.find("26-014 Neubau/02_Pläne/Plan 2.pdf").unwrap()), "26-014 Neubau/02_Pläne/Plan 2.pdf");
        assert!(decode(b"BWINDEX2\x01\x00\x00\x00").is_err());
        assert!(decode(b"BWINDEX1\x00\x00\x00\x00").is_err(), "alte Fassung ohne Anlegezeit wird neu eingelesen");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Rückmeldung 23.11.2026: die ganze Firmenbibliothek ist die Unternehmensablage; ein VermCAD-Kartencache darin
    /// (`Intern/Programme/VermCad/resource/.maps`) wird gezeigt, aber erst beim Öffnen und nur eine Ebene gelesen.
    #[test]
    fn programm_und_cacheordner_erst_beim_oeffnen() {
        let dir = temp("scope");
        sample(&dir.join("Extern/Projekte"));
        let maps = dir.join("Intern/Programme/VermCad/resource/.maps/12/34");
        std::fs::create_dir_all(&maps).unwrap();
        for i in 0..50 {
            std::fs::write(maps.join(format!("tile{i}.png")), b"x").unwrap();
        }
        std::fs::write(dir.join("Intern/Programme/VermCad/VermCad.exe"), b"x").unwrap();
        std::fs::create_dir_all(dir.join("Intern/Vorlagen/.git/objects")).unwrap();
        std::fs::write(dir.join("Intern/Vorlagen/.git/objects/a"), b"x").unwrap();
        std::fs::write(dir.join("Intern/Vorlagen/Brief.docx"), b"x").unwrap();
        std::fs::write(dir.join("Intern/setup.exe"), b"x").unwrap();
        let index = Arc::new(FileIndex::new(None));
        index.set_roots(&roles(&[("company", dir.clone()), ("main", dir.join("Extern/Projekte"))]), false);
        let names = |rel: &str| index.list("company", rel, SortKey::Name, false, 0, 100).map(|p| p.items.into_iter().map(|i| i.name).collect::<Vec<_>>());
        // sichtbar, Inhalt nicht gelesen
        assert_eq!(names("Intern").unwrap(), vec!["Programme", "Vorlagen", "setup.exe"]);
        let (files, _) = index.places.read().unwrap().values().next().unwrap().tree.counts();
        assert_eq!(files, 6 + 2, "Projekte, Brief.docx, setup.exe; .git und Programme ungelesen – nicht 50 Kacheln");
        // Inhaltssuche: nie aus ausgenommenen Ordnern, nie Programmdateien
        let ft: Vec<String> = index.local_files(|_, _| true).into_iter().map(|f| f.2).collect();
        assert!(ft.contains(&"Intern/Vorlagen/Brief.docx".to_string()));
        assert!(!ft.iter().any(|f| f.ends_with(".exe") || f.contains("/.git/") || f.contains("Programme")));
        // Einlesen aus dem Index betritt sie nicht, die Seite liest dann von der Platte
        let scan = index.scan("company", "Intern", None, |_| true).unwrap();
        assert!(!scan.iter().any(|e| e.rel.starts_with("Intern/Programme/")));
        // Änderung im Cache: kein Einlesen
        std::fs::write(maps.join("neu.png"), b"x").unwrap();
        index.refresh("company", Some(&["Intern/Programme/VermCad/resource/.maps/12/34".to_string()]));
        assert_eq!(index.places.read().unwrap().values().next().unwrap().tree.counts().0, 8);
        // Öffnen: eine Ebene
        assert!(index.open_dir("company", "Intern/Programme"));
        assert_eq!(names("Intern/Programme").unwrap(), vec!["VermCad"]);
        assert!(!index.open_dir("company", "Intern/Programme"), "schon gelesen");
        assert!(index.open_dir("company", "Intern/Programme/VermCad"));
        assert_eq!(names("Intern/Programme/VermCad").unwrap(), vec!["resource", "VermCad.exe"]);
        assert!(index.local_files(|_, _| true).iter().all(|f| !f.2.contains("Programme")), "geöffnet, aber nicht in der Inhaltssuche");
        // einzeln aufnehmen: der Ordner und sein Inhalt kommen in die Suche (neu eingelesen)
        index.set_overrides(HashMap::from([("company".to_string(), (vec!["Intern/Programme/VermCad/resource/.maps".to_string()], vec!["Intern/Vorlagen".to_string()]))]));
        wait_built(&index);
        let ft: Vec<String> = index.local_files(|_, _| true).into_iter().map(|f| f.2).collect();
        assert_eq!(ft.iter().filter(|f| f.contains("/.maps/")).count(), 51);
        assert!(!ft.iter().any(|f| f.contains("Vorlagen")), "ausdrücklich ausgenommen");
        assert!(ft.iter().any(|f| f.starts_with("Extern/Projekte/")), "die Hauptablage bleibt drin");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Leitstand-Durchsicht 23.11.: Bibliothek als Unternehmensablage, Projekte zwei Ebenen tiefer – ein Ort, einmal
    /// gelesen, jede Datei in Suche und Inhaltssuche genau einmal und beim Projekt
    #[test]
    fn bibliothek_jede_datei_einmal_beim_projekt() {
        let dir = temp("library-once");
        sample(&dir.join("Extern/Projekte"));
        std::fs::create_dir_all(dir.join("Intern/Vorlagen")).unwrap();
        std::fs::write(dir.join("Intern/Vorlagen/Angebot Muster.docx"), b"x").unwrap();
        let index = Arc::new(FileIndex::new(None));
        index.set_roots(&roles(&[("company", dir.clone()), ("p14", dir.join("Extern/Projekte/26-014 Neubau")), ("p15", dir.join("Extern/Projekte/26-015 Umbau"))]), false);
        assert_eq!((index.place_count(), index.build_count()), (1, 1), "ein Ort, einmal eingelesen");
        let hits = index.search("angebot", &SearchScope::default(), 10);
        assert_eq!(hits.total, 3, "nicht doppelt gezählt");
        let mut got: Vec<_> = hits.items.iter().map(|i| (i.root_id.as_str(), i.rel.as_str())).collect();
        got.sort_unstable();
        assert_eq!(got, vec![("company", "Intern/Vorlagen/Angebot Muster.docx"), ("p14", "01_Eingang/angebot.docx"), ("p15", "01_Eingang/Angebot Statik.pdf")]);
        // Inhaltssuche: jede Datei einmal (je Ort), nicht je Rolle
        let ft = index.local_files(|_, _| true);
        let mut rels: Vec<_> = ft.iter().map(|f| f.2.clone()).collect();
        let n = rels.len();
        rels.sort();
        rels.dedup();
        assert_eq!((n, rels.len()), (7, 7));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Aktivitäten-Knopf (0.1.20): ein erstes Einlesen meldet sich beim Start – einmal für den Ort (äußerste Rolle, nicht
    /// jedes Projekt darin) – und zählt die gelesenen Dateien mit, statt bis zum Ende 0 zu zeigen
    #[test]
    fn erstes_einlesen_meldet_sich_und_zaehlt_mit() {
        fn slow(_: &Path, _: &std::fs::Metadata) -> u32 {
            std::thread::sleep(std::time::Duration::from_millis(2));
            0
        }
        let dir = temp("progress");
        for p in 0..4 {
            let leaf = dir.join(format!("Extern/Projekte/P{p}/Plaene"));
            std::fs::create_dir_all(&leaf).unwrap();
            for f in 0..60 {
                std::fs::write(leaf.join(format!("plan{f}.pdf")), b"x").unwrap();
            }
        }
        let index = Arc::new(FileIndex::with_attrs(None, &slow));
        let events = Arc::new(Mutex::new(Vec::<String>::new()));
        let e = Arc::clone(&events);
        index.on_change(move |role| e.lock().unwrap().push(role.to_string()));
        let list = roles(&[("company", dir.clone()), ("p0", dir.join("Extern/Projekte/P0")), ("p1", dir.join("Extern/Projekte/P1"))]);
        index.set_roots(&list, true);
        assert_eq!(*events.lock().unwrap(), vec!["company".to_string()], "beim Start ein Ereignis, für den Ort");
        let mut seen = Vec::new();
        loop {
            let st = index.status();
            let company = st.iter().find(|r| r.root_id == "company").unwrap();
            if !company.building {
                break;
            }
            seen.push(company.files);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(seen.iter().any(|n| *n > 0 && *n < 240), "Zwischenstände während des Einlesens: {seen:?}");
        assert!(seen.windows(2).all(|w| w[0] <= w[1]), "zählt nur hoch");
        assert_eq!(index.status().iter().find(|r| r.root_id == "company").unwrap().files, 240);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn flags_ueberleben_das_speichern() {
        let dir = temp("scope-persist");
        std::fs::create_dir_all(dir.join("ablage/.cache/x")).unwrap();
        std::fs::write(dir.join("ablage/.cache/x/a"), b"x").unwrap();
        let file = dir.join("index.bin");
        let index = Arc::new(FileIndex::new(Some(file.clone())));
        index.set_roots(&[("lib".into(), dir.join("ablage"))], false);
        index.save_if_dirty().unwrap();
        let trees = load(&file).unwrap();
        let t = &trees[0].1;
        let cache = t.find(".cache").unwrap();
        assert!(t.nodes[cache as usize].dir && t.nodes[cache as usize].shallow());
        assert_eq!(t.counts(), (0, 1));
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn wait_built(index: &Arc<FileIndex>) {
        for _ in 0..500 {
            if index.building.lock().unwrap().is_empty() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("Einlesen fertig");
    }

    fn roles(list: &[(&str, PathBuf)]) -> Vec<(String, PathBuf)> {
        list.iter().map(|(id, p)| ((*id).to_string(), p.clone())).collect()
    }

    /// Unternehmensablage = Hauptablage, Projektordner darin (0.1.15): ein Baum, einmal eingelesen, alle Rollen darauf
    #[test]
    fn nested_and_equal_roots_share_one_tree() {
        let dir = temp("nested");
        sample(&dir);
        let index = Arc::new(FileIndex::new(None));
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        {
            let seen = Arc::clone(&seen);
            index.on_change(move |id| seen.lock().unwrap().push(id.to_string()));
        }
        index.set_roots(&roles(&[("company", dir.clone()), ("main", dir.join(".")), ("p14", dir.join("26-014 Neubau")), ("p15", dir.join("26-015 Umbau/"))]), false);
        assert_eq!(index.place_count(), 1, "ein Ort, ein Baum");
        assert_eq!(index.build_count(), 1, "einmal eingelesen");
        // Ansichten wie bisher, je Rolle
        let p = index.list("p14", "02_Pläne", SortKey::Name, false, 0, 10).unwrap();
        assert_eq!(p.items.iter().map(|i| (i.root_id.as_str(), i.rel.as_str())).next(), Some(("p14", "02_Pläne/Archiv")));
        let c = index.list("company", "26-014 Neubau/02_Pläne", SortKey::Name, false, 0, 10).unwrap();
        assert_eq!(c.items[0].rel, "26-014 Neubau/02_Pläne/Archiv");
        assert_eq!(c.items.iter().map(|i| &i.name).collect::<Vec<_>>(), p.items.iter().map(|i| &i.name).collect::<Vec<_>>());
        assert_eq!(index.stat("p15", "01_Eingang/Angebot Statik.pdf").unwrap().size, 7);
        assert!(index.list("p14", "26-015 Umbau", SortKey::Name, false, 0, 10).is_none(), "Projekt sieht nur seinen Ordner");
        let status: HashMap<String, (usize, usize)> = index.status().into_iter().map(|s| (s.root_id, (s.files, s.folders))).collect();
        assert_eq!(status["company"], (6, 6));
        assert_eq!(status["main"], (6, 6));
        assert_eq!(status["p14"], (5, 3));
        assert_eq!(status["p15"], (1, 1));
        // Suche über alles: jede Datei einmal, bei der innersten Rolle
        let hits = index.search("angebot", &SearchScope::default(), 10);
        assert_eq!(hits.total, 2, "nicht doppelt gezählt");
        assert_eq!(hits.items.iter().map(|i| (i.root_id.as_str(), i.rel.as_str())).collect::<Vec<_>>(), vec![("p14", "01_Eingang/angebot.docx"), ("p15", "01_Eingang/Angebot Statik.pdf")]);
        let only_company = index.search("angebot", &SearchScope { roots: vec!["company".into()], ..Default::default() }, 10);
        assert_eq!(only_company.items[0].rel, "26-014 Neubau/01_Eingang/angebot.docx");
        let folder = index.search("neubau", &SearchScope::default(), 10);
        assert_eq!(folder.items.iter().map(|i| (i.root_id.as_str(), i.rel.as_str())).collect::<Vec<_>>(), vec![("company", "26-014 Neubau")], "Projektordner selbst gehört der äußeren Rolle");
        let scoped = index.search("angebot", &SearchScope { root_id: Some("company".into()), rel: Some("26-015 Umbau".into()), ..Default::default() }, 10);
        assert_eq!(scoped.items.iter().map(|i| (i.root_id.as_str(), i.rel.as_str())).collect::<Vec<_>>(), vec![("company", "26-015 Umbau/01_Eingang/Angebot Statik.pdf")]);
        // Änderung im Projekt: Index einmal nachgeführt, Projekt und Ablage benachrichtigt, das andere Projekt nicht
        seen.lock().unwrap().clear();
        std::fs::write(dir.join("26-014 Neubau/01_Eingang/neu.pdf"), "x").unwrap();
        index.refresh("p14", Some(&["01_Eingang".into()]));
        let mut got = seen.lock().unwrap().clone();
        got.sort();
        assert_eq!(got, vec!["company", "main", "p14"]);
        assert!(index.stat("company", "26-014 Neubau/01_Eingang/neu.pdf").is_some(), "Unternehmensansicht sofort aktuell");
        // neuer Projektordner in der Ablage: neue Rolle braucht keinen Einlesevorgang
        std::fs::create_dir_all(dir.join("26-016 Neu/01")).unwrap();
        seen.lock().unwrap().clear();
        index.refresh("company", Some(&["".into()]));
        assert!(seen.lock().unwrap().contains(&"company".to_string()));
        index.set_roots(&roles(&[("company", dir.clone()), ("p14", dir.join("26-014 Neubau")), ("p16", dir.join("26-016 Neu"))]), false);
        assert_eq!((index.place_count(), index.build_count()), (1, 1));
        assert!(index.stat("p16", "01").is_some());
        assert!(seen.lock().unwrap().contains(&"p16".to_string()), "neue Rolle wird gemeldet");
        // Unternehmensablage weg, Projekte bleiben: jedes Projekt bekommt seinen eigenen Ort
        index.set_roots(&roles(&[("p14", dir.join("26-014 Neubau")), ("p16", dir.join("26-016 Neu"))]), false);
        assert_eq!(index.place_count(), 2);
        assert_eq!(index.list("p14", "02_Pläne", SortKey::Name, false, 0, 10).unwrap().total, 4);
        assert!(index.list("company", "", SortKey::Name, false, 0, 10).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Einlesen aus dem Index liefert dasselbe wie die Platte (je Rolle, je Tiefe); nach eigenen Operationen sofort
    #[test]
    fn scans_from_index_like_the_disk() {
        let dir = temp("scan");
        sample(&dir);
        let index = Arc::new(FileIndex::new(None));
        index.set_roots(&roles(&[("company", dir.clone()), ("p14", dir.join("26-014 Neubau"))]), false);
        let key = |e: &crate::fsops::ScanEntry| (e.rel.clone(), e.kind, e.size, e.mtime_ms, e.birthtime_ms, e.hidden);
        let sorted = |mut v: Vec<(String, &'static str, u64, u64, u64, bool)>| {
            v.sort();
            v
        };
        for (role, path, rel, depth) in [("company", dir.clone(), "", Some(1)), ("company", dir.clone(), "", None), ("p14", dir.join("26-014 Neubau"), "02_Pläne", Some(1)), ("p14", dir.join("26-014 Neubau"), "", None)] {
            let disk = crate::fsops::scan(&path, Some(rel), depth).unwrap().unwrap();
            let from_index = index.scan(role, rel, depth, |_| true).expect("Index bereit");
            assert_eq!(sorted(from_index.iter().map(key).collect()), sorted(disk.iter().map(key).collect()), "{role} {rel} {depth:?}");
        }
        assert!(index.scan("p14", "", Some(1), |_| false).is_none(), "ohne Wächter: von der Platte");
        assert!(index.scan("p14", "fehlt", Some(1), |_| true).is_none(), "unbekannter Ordner: von der Platte");
        std::fs::write(dir.join("26-014 Neubau/01_Eingang/neu.txt"), "x").unwrap();
        std::fs::create_dir_all(dir.join("26-014 Neubau/03_Neu/Tief")).unwrap();
        index.touch_paths(&[dir.join("26-014 Neubau/01_Eingang/neu.txt"), dir.join("26-014 Neubau/03_Neu")]);
        let rels: Vec<String> = index.scan("p14", "", None, |_| true).unwrap().into_iter().map(|e| e.rel).collect();
        assert!(rels.contains(&"01_Eingang/neu.txt".to_string()) && rels.contains(&"03_Neu/Tief".to_string()), "{rels:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// #338: Ordner einer Rolle umbenannt, bevor der Index davon erfährt: Einlesen meldet „fehlt“ wie die Platte und das
    /// Schreiben (`Roots::check_present`), nicht den alten Stand aus dem Index
    #[test]
    fn renamed_role_folder_is_missing_not_scanned_from_index() {
        let dir = temp("scan-weg");
        sample(&dir);
        let index = Arc::new(FileIndex::new(None));
        let project = dir.join("26-014 Neubau");
        index.set_roots(&roles(&[("company", dir.clone()), ("p14", project.clone())]), false);
        assert!(index.scan("p14", "", Some(1), |_| true).is_some(), "Index bereit");
        std::fs::rename(&project, dir.join("26-014 Neubau (alt)")).unwrap();
        assert!(index.scan("p14", "", Some(1), |_| true).is_none(), "Ordner fehlt: nicht aus dem Index");
        assert!(crate::fsops::scan(&project, None, Some(1)).unwrap().is_none(), "die Platte meldet „fehlt“");
        assert!(index.scan("company", "", Some(1), |_| true).is_some(), "andere Rolle weiter aus dem Index");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Projekt über eine Verknüpfung angemeldet, die in die Ablage zeigt: derselbe Ort
    #[cfg(unix)]
    #[test]
    fn symlinked_root_is_the_same_place() {
        let dir = temp("symlink");
        let ablage = dir.join("ablage");
        sample(&ablage);
        std::os::unix::fs::symlink(&ablage, dir.join("verknuepfung")).unwrap();
        let index = Arc::new(FileIndex::new(None));
        index.set_roots(&roles(&[("company", ablage.clone()), ("p14", dir.join("verknuepfung/26-014 Neubau"))]), false);
        assert_eq!(index.place_count(), 1);
        assert_eq!(index.list("p14", "", SortKey::Name, false, 0, 10).unwrap().total, 2);
        assert_eq!(index.owner_of(&index.layout().role("p14").unwrap().place.clone(), "26-014 Neubau/01_Eingang/angebot.docx", &[]), Some(("p14".into(), "01_Eingang/angebot.docx".into())));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Gespeicherter Stand je Ort: alte Datei (Bäume je Rolle) wird für den gleichen Ordner weiterverwendet
    #[test]
    fn reloads_saved_place_by_path() {
        let dir = temp("reload");
        let root = dir.join("ablage");
        sample(&root);
        let file = dir.join("index.bin");
        let first = Arc::new(FileIndex::new(Some(file.clone())));
        first.set_roots(&roles(&[("company", root.clone()), ("p14", root.join("26-014 Neubau"))]), false);
        first.save_if_dirty().unwrap();
        assert_eq!(load(&file).unwrap().len(), 1, "ein Baum gespeichert, nicht zwei");
        let second = Arc::new(FileIndex::new(Some(file)));
        second.set_roots(&roles(&[("p14", root.join("26-014 Neubau")), ("company", root.clone())]), true);
        assert!(second.status().iter().all(|s| s.ready), "sofort bereit aus dem gespeicherten Stand");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Platzhalter: nicht befüllte Online-Ordner werden nicht betreten, Online-Dateien markiert, nie geöffnet
    #[test]
    fn keeps_placeholders_unopened() {
        fn simulated(path: &Path, _: &std::fs::Metadata) -> u32 {
            match path.file_name().and_then(|n| n.to_str()) {
                Some("Archiv") => attr::RECALL_ON_OPEN,
                Some(n) if n.ends_with(".pdf") => attr::RECALL_ON_DATA_ACCESS,
                _ => 0,
            }
        }
        let dir = temp("placeholder");
        sample(&dir);
        let index = Arc::new(FileIndex::with_attrs(None, &simulated));
        index.set_roots(&[("lib".into(), dir.clone())], false);
        assert!(index.stat("lib", "26-014 Neubau/02_Pläne/Archiv/alt.txt").is_none());
        assert_eq!(index.stat("lib", "26-014 Neubau/02_Pläne/Archiv").unwrap().cloud, Some(Cloud::Online));
        assert_eq!(index.stat("lib", "26-014 Neubau/02_Pläne/Plan 2.pdf").unwrap().cloud, Some(Cloud::Online));
        let local = index.local_files(|_, _| true);
        assert!(local.iter().all(|(_, _, rel, _, _)| !rel.ends_with(".pdf")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Suchtreffer und Nachschlagen tragen „versteckt“ wie der Scan – sonst zählt ein versteckter Download, der nur
    /// über einen Treffer in die App kommt, bis zum nächsten Einlesen als offen (unter Linux nie versteckt)
    #[test]
    fn hits_carry_hidden_like_the_scan() {
        fn simulated(path: &Path, _: &std::fs::Metadata) -> u32 {
            if path.file_name().and_then(|n| n.to_str()) == Some("angebot.docx") { attr::HIDDEN } else { 0 }
        }
        let dir = temp("hidden");
        sample(&dir);
        let index = Arc::new(FileIndex::with_attrs(None, &simulated));
        index.set_roots(&[("lib".into(), dir.clone())], false);
        let hits = index.search("angebot", &SearchScope::default(), 10);
        let of = |name: &str| hits.items.iter().find(|i| i.name == name).unwrap().hidden;
        assert_eq!(of("angebot.docx"), cfg!(windows));
        assert!(!of("Angebot Statik.pdf"));
        assert_eq!(index.stat("lib", "26-014 Neubau/01_Eingang/angebot.docx").unwrap().hidden, cfg!(windows));
        let json = serde_json::to_value(index.stat("lib", "26-015 Umbau/01_Eingang/Angebot Statik.pdf").unwrap()).unwrap();
        assert!(json.get("hidden").is_none(), "sichtbar: Feld fehlt wie bisher");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
