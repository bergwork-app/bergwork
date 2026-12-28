//! Inhaltssuche (Tantivy) über lokal vorhandene Dateien der Ablagen, im Hintergrund nachgeführt und abschaltbar.
//!
//! Grundlage ist der Datei-Index ([`crate::index`]): Er nennt alle Dateien, die auf diesem Gerät liegen (keine
//! Online-Platzhalter), **je physischem Ort einmal** – eine Datei im Projektordner innerhalb der Unternehmensablage wird
//! einmal gelesen und gespeichert; erst die Suche ordnet sie der innersten gewählten Rolle zu.
//!
//! - Gelesen wird, was nach Text aussieht, dazu PDF, Office, Mails, DWG ([`crate::extract`]); ein Dokument je Seite,
//!   damit Treffer „S. 3 · Z. 14“ zeigen und die Vorschau dorthin springt.
//! - Zwei Stufen: erst die Textschichten (schnell), dann die Texterkennung für Scans und Bilder ([`crate::ocr`]).
//! - Last: ein Thread mit Hintergrund-Priorität, nach 2 min Leerlauf zwei, Pause bei Akku/Vollbild/viel CPU
//!   ([`crate::load`]).
//! - Vor dem Öffnen wird das Platzhalter-Attribut noch einmal geprüft: nie wird etwas aus der Cloud nachgeladen.
//! - Der Index liegt im Cache-Ordner dieses Geräts (kein Sicherungsgegenstand, nichts wird hochgeladen); Ausschalten
//!   löscht ihn.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tantivy::collector::TopDocs;
use tantivy::query::{BooleanQuery, Occur, Query, RegexQuery, TermQuery};
use tantivy::schema::{Field, IndexRecordOption, Schema, TextFieldIndexing, TextOptions, Value, STORED, STRING};
use tantivy::tokenizer::TextAnalyzer;
use tantivy::{doc, Index, IndexReader, IndexWriter, ReloadPolicy, TantivyDocument, Term};

use crate::coords::{self, Acc, GeoBox, Reading};
use crate::extract::{self, Unit};
use crate::index::FileIndex;
use crate::load::{Load, Pause};
use crate::tokenize::{self, Needle, Spot};

/// Aufbau des Index; ändert er sich, wird neu gelesen
const VERSION: &str = "2";

#[derive(Clone, Copy)]
struct Fields {
    /// Datei: „Ort\u{1f}Pfad im Ort“ (alle Seiten einer Datei)
    key: Field,
    /// Ort (kanonischer Schlüssel, siehe `places`), nicht Rolle
    root: Field,
    rel: Field,
    name: Field,
    /// Seite/Folie/Blatt ab 1, 0 = ohne Seiten
    page: Field,
    /// 0 ohne, 1 Seite, 2 Folie, 3 Blatt
    unit: Field,
    /// 1 = aus der Texterkennung
    ocr: Field,
    body: Field,
}

/// Lesen (Suche) und Schreiben (Abgleich) getrennt gesperrt: Suchen warten nie auf einen laufenden Abgleich
#[derive(Clone)]
struct Reader {
    reader: IndexReader,
    fields: Fields,
}

/// Stand einer gelesenen Datei
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Stamp {
    s: u64,
    m: u64,
    /// noch zu erkennen: PDF-Seiten (ab 1) bzw. `[0]` = ganzes Bild
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    o: Vec<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    unit_page: bool,
    /// grobe Boxen gefundener Koordinaten (src/coords.rs, #181)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    b: Vec<GeoBox>,
    /// Koordinaten gesucht (Stände von vor #181 holen es einmal aus dem gespeicherten Text nach)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    c: bool,
}

struct Writer {
    writer: IndexWriter,
    stamps: HashMap<String, Stamp>,
    saved: Instant,
    dirty: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    /// gelesene Dateien
    pub documents: usize,
    /// Dateien, die noch auf das erste Lesen warten (bekannt nach dem ersten Durchgang)
    pub pending: usize,
    /// Seiten/Bilder, die noch auf die Texterkennung warten
    pub ocr_pending: usize,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<Pause>,
    /// Platz des Index auf der Platte
    pub bytes: u64,
    /// PDF-Leser da (pdfium)
    pub pdf: bool,
    /// Texterkennung da; sonst Grund
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ocr_missing: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub root_id: String,
    pub rel: String,
    pub name: String,
    pub score: f32,
    pub unit: Unit,
    /// Fundstellen (Zeile mit Markierung, Seite, Zeile), beste Seiten zuerst
    pub spots: Vec<Spot>,
    /// weitere Fundstellen, die nicht in `spots` stehen
    pub more: usize,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub hits: Vec<Hit>,
    /// Dateien mit Treffer (gezählt bis zur Grenze)
    pub total: usize,
    /// mehr Treffer, als gezählt wurden
    pub capped: bool,
    pub micros: u64,
}

/// Datei mit Koordinaten am gesuchten Punkt (#181)
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoordHit {
    pub root_id: String,
    pub rel: String,
    pub name: String,
    /// System der Koordinaten in der Datei („gk3“, „utm32“ …)
    pub system: String,
    /// Zone der Datei geraten (Rechtswerte ohne Zonenvorsatz)
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub zone_guessed: bool,
    /// Abstand zur Box (m, 0 = innen)
    pub distance: f64,
    pub points: u32,
    /// Box der Datei in ETRS89 [Süd, West, Nord, Ost] für die Karte der Suche (#246)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[f64; 4]>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoordFound {
    /// alle Deutungen der Eingabe (leer = keine Koordinate)
    pub readings: Vec<Reading>,
    /// gezeigte Deutung (Index in `readings`)
    pub chosen: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading: Option<Reading>,
    pub hits: Vec<CoordHit>,
    pub total: usize,
    pub micros: u64,
}

type OnCommit = Box<dyn Fn() + Send + Sync>;

/// Schreiber geordnet schließen: Zusammenführungen im Hintergrund abwarten. Sonst hält Tantivy die Sperrdatei noch
/// kurz, und ein neues Öffnen (Neustart der Suche, Ein-/Ausschalten) scheitert mit `LockBusy`.
fn close(writer: Option<Writer>) {
    if let Some(w) = writer {
        let _ = w.writer.wait_merging_threads();
    }
}

impl Drop for Fulltext {
    fn drop(&mut self) {
        close(self.writer.get_mut().ok().and_then(Option::take));
    }
}

pub struct Fulltext {
    dir: PathBuf,
    enabled: AtomicBool,
    reader: Mutex<Option<Reader>>,
    writer: Mutex<Option<Writer>>,
    wake: (Mutex<bool>, Condvar),
    status: Mutex<Status>,
    load: Load,
    on_commit: Mutex<Option<OnCommit>>,
    /// Abbild der Koordinaten-Boxen je Datei für die Suche (die Stände hält der Schreiber; Suchen warten nie auf ihn)
    geo: Mutex<HashMap<String, Vec<GeoBox>>>,
}

fn schema() -> (Schema, Fields) {
    let mut b = Schema::builder();
    let text = TextOptions::default().set_indexing_options(TextFieldIndexing::default().set_tokenizer(tokenize::NAME).set_index_option(IndexRecordOption::WithFreqsAndPositions)).set_stored();
    let fields = Fields {
        key: b.add_text_field("key", STRING | STORED),
        root: b.add_text_field("root", STRING | STORED),
        rel: b.add_text_field("rel", STORED),
        name: b.add_text_field("name", STORED),
        page: b.add_u64_field("page", STORED),
        unit: b.add_u64_field("unit", STORED),
        ocr: b.add_u64_field("ocr", STORED),
        body: b.add_text_field("body", text),
    };
    (b.build(), fields)
}

fn unit_code(u: Option<Unit>) -> u64 {
    match u {
        Some(Unit::Page) => 1,
        Some(Unit::Slide) => 2,
        Some(Unit::Sheet) => 3,
        _ => 0,
    }
}

fn unit_of(code: u64) -> Unit {
    match code {
        1 => Unit::Page,
        2 => Unit::Slide,
        3 => Unit::Sheet,
        _ => Unit::None,
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn dir_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir).map(|it| it.flatten().filter_map(|e| e.metadata().ok()).filter(std::fs::Metadata::is_file).map(|m| m.len()).sum()).unwrap_or(0)
}

/// Eine erkannte Seite bzw. ein erkanntes Bild
struct OcrJob {
    key: String,
    place: String,
    rel: String,
    path: PathBuf,
    /// PDF-Seite ab 1, 0 = Bild
    page: u32,
}

impl Fulltext {
    /// `dir`: Ordner des Index im Cache. Abgeschaltet, wenn dort `aus` liegt.
    pub fn new(dir: PathBuf) -> Self {
        let enabled = !dir.join("aus").exists();
        Self {
            enabled: AtomicBool::new(enabled),
            dir,
            reader: Mutex::new(None),
            writer: Mutex::new(None),
            wake: (Mutex::new(false), Condvar::new()),
            status: Mutex::new(Status { enabled, ..Status::default() }),
            load: Load::default(),
            on_commit: Mutex::new(None),
            geo: Mutex::new(HashMap::new()),
        }
    }

    /// Nach jedem sichtbaren Fortschritt (neue Treffer möglich)
    pub fn on_commit(&self, f: impl Fn() + Send + Sync + 'static) {
        *self.on_commit.lock().expect("fulltext poisoned") = Some(Box::new(f));
    }

    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn status(&self) -> Status {
        let mut st = self.status.lock().expect("fulltext poisoned").clone();
        if st.enabled {
            st.bytes = dir_size(&self.dir.join("index"));
        }
        st
    }

    fn set_status(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().expect("fulltext poisoned"));
    }

    fn open(&self) -> Result<(Reader, Writer), String> {
        let path = self.dir.join("index");
        let stamps_file = self.dir.join("stamps.json");
        let version_ok = std::fs::read_to_string(self.dir.join("version")).is_ok_and(|v| v.trim() == VERSION);
        let stamps: Option<HashMap<String, Stamp>> = if version_ok { std::fs::read(&stamps_file).ok().and_then(|b| serde_json::from_slice(&b).ok()) } else { None };
        // ohne Buchhaltung oder mit altem Aufbau kein Abgleich möglich: neu anfangen
        if stamps.is_none() {
            let _ = std::fs::remove_dir_all(&path);
            let _ = std::fs::remove_file(&stamps_file);
        }
        std::fs::create_dir_all(&path).map_err(err)?;
        std::fs::write(self.dir.join("version"), VERSION).map_err(err)?;
        let (schema, fields) = schema();
        let directory = tantivy::directory::MmapDirectory::open(&path).map_err(err)?;
        let index = Index::open_or_create(directory, schema).map_err(err)?;
        index.tokenizers().register(tokenize::NAME, TextAnalyzer::from(tokenize::BwTokenizer::default()));
        // ein Thread, kleines Speicherbudget: läuft neben der Arbeit
        let writer = index.writer_with_num_threads(1, 30_000_000).map_err(err)?;
        let reader = index.reader_builder().reload_policy(ReloadPolicy::Manual).try_into().map_err(err)?;
        Ok((Reader { reader, fields }, Writer { writer, stamps: stamps.unwrap_or_default(), saved: Instant::now(), dirty: false }))
    }

    /// Öffnet den Index beim ersten Gebrauch (Lesen und Schreiben zusammen)
    fn ensure_open(&self) -> Result<(), String> {
        let mut writer = self.writer.lock().expect("fulltext poisoned");
        if writer.is_none() {
            let (r, w) = self.open()?;
            *self.geo.lock().expect("fulltext poisoned") = w.stamps.iter().filter(|(_, s)| !s.b.is_empty()).map(|(k, s)| (k.clone(), s.b.clone())).collect();
            *self.reader.lock().expect("fulltext poisoned") = Some(r);
            *writer = Some(w);
        }
        Ok(())
    }

    /// Ein- oder ausschalten; aus = Index löschen
    pub fn set_enabled(&self, on: bool) -> Result<(), String> {
        // zuerst den Schalter: ein laufender Abgleich hört damit nach der aktuellen Datei auf
        self.enabled.store(on, Ordering::Relaxed);
        std::fs::create_dir_all(&self.dir).map_err(err)?;
        if on {
            let _ = std::fs::remove_file(self.dir.join("aus"));
            self.kick();
        } else {
            std::fs::write(self.dir.join("aus"), b"").map_err(err)?;
            close(self.writer.lock().expect("fulltext poisoned").take());
            *self.reader.lock().expect("fulltext poisoned") = None;
            let _ = std::fs::remove_dir_all(self.dir.join("index"));
            let _ = std::fs::remove_file(self.dir.join("stamps.json"));
            self.geo.lock().expect("fulltext poisoned").clear();
        }
        self.set_status(|s| *s = Status { enabled: on, pdf: s.pdf, ocr_missing: s.ocr_missing.clone(), ..Status::default() });
        Ok(())
    }

    /// Nach Änderungen im Datei-Index: Abgleich anstoßen (gebündelt)
    pub fn kick(&self) {
        let (lock, cv) = &self.wake;
        *lock.lock().expect("fulltext poisoned") = true;
        cv.notify_one();
    }

    fn kicked(&self) -> bool {
        *self.wake.0.lock().expect("fulltext poisoned")
    }

    /// Hintergrund-Thread: wartet auf Anstöße, sammelt 2 s, gleicht dann ab
    pub fn start(self: &Arc<Self>, index: Arc<FileIndex>) {
        let this = Arc::clone(self);
        let _ = std::thread::Builder::new().name("bergwork-fulltext".into()).spawn(move || {
            crate::load::background_thread();
            crate::ocr::init_thread();
            let ocr = crate::ocr::available().err();
            let pdf = crate::pdf::available();
            this.set_status(|s| {
                s.ocr_missing = ocr;
                s.pdf = pdf;
            });
            loop {
                {
                    let (lock, cv) = &this.wake;
                    let mut pending = lock.lock().expect("fulltext poisoned");
                    while !*pending {
                        pending = cv.wait(pending).expect("fulltext poisoned");
                    }
                    *pending = false;
                }
                std::thread::sleep(Duration::from_secs(2));
                if this.enabled() {
                    let result = this.sync_with(&index, true, true);
                    this.set_status(|s| {
                        s.error = result.err();
                        s.running = false;
                        s.paused = None;
                    });
                }
            }
        });
    }

    /// Index an die lokal vorhandenen Dateien angleichen (ohne Texterkennung). `gentle`: zwischendurch kurz pausieren.
    #[cfg(test)]
    pub fn sync(&self, files: &FileIndex, gentle: bool) -> Result<usize, String> {
        self.sync_with(files, gentle, false)
    }

    fn commit(&self, engine: &mut Writer, reader: &Reader, force_stamps: bool) -> Result<(), String> {
        engine.writer.commit().map_err(err)?;
        reader.reader.reload().map_err(err)?;
        if force_stamps || engine.saved.elapsed() > Duration::from_secs(30) {
            let bytes = serde_json::to_vec(&engine.stamps).map_err(err)?;
            crate::fsops::replace_file(&self.dir.join("stamps.json"), &bytes).map_err(err)?;
            engine.saved = Instant::now();
        }
        engine.dirty = false;
        if let Some(f) = self.on_commit.lock().expect("fulltext poisoned").as_ref() {
            f();
        }
        Ok(())
    }

    fn sync_with(&self, files: &FileIndex, gentle: bool, with_ocr: bool) -> Result<usize, String> {
        self.ensure_open()?;
        let Some(reader) = self.reader.lock().expect("fulltext poisoned").clone() else { return Ok(0) };
        let mut guard = self.writer.lock().expect("fulltext poisoned");
        let Some(engine) = guard.as_mut() else { return Ok(0) };
        self.set_status(|s| {
            s.running = true;
            s.pdf = crate::pdf::available();
        });
        let f = reader.fields;
        let candidates = files.local_files(extract::wanted);
        let todo = candidates.iter().filter(|(place, _, rel, size, mtime)| engine.stamps.get(&format!("{place}\u{1f}{rel}")).is_none_or(|s| (s.s, s.m) != (*size, *mtime))).count();
        self.set_status(|s| s.pending = todo);
        let network: HashMap<PathBuf, bool> = candidates.iter().map(|c| c.1.clone()).collect::<HashSet<_>>().into_iter().map(|b| {
            let net = crate::watch::is_network(&b);
            (b, net)
        }).collect();
        let mut seen = HashSet::with_capacity(candidates.len());
        let mut pdf_reader = crate::worker::Reader::default();
        let mut changed = 0usize;
        let mut since_commit = (0usize, Instant::now());
        let stop = || !self.enabled();
        let mut left = todo;
        for (place, base, rel, size, mtime) in &candidates {
            let key = format!("{place}\u{1f}{rel}");
            seen.insert(key.clone());
            if engine.stamps.get(&key).is_some_and(|s| (s.s, s.m) == (*size, *mtime)) {
                continue;
            }
            if stop() {
                return Ok(changed);
            }
            if gentle {
                self.load.wait_turn(&stop, &|p| self.set_status(|s| s.paused = p));
            }
            let path = base.join(rel);
            // Sicherheitsnetz: nie einen Platzhalter öffnen (Attribut kann sich seit dem Einlesen geändert haben)
            if crate::fsops::is_remote(&path) {
                continue;
            }
            let name = rel.rsplit('/').next().unwrap_or(rel).to_string();
            // PDFs im eigenen Leseprozess (pdfium gibt Speicher nicht zurück, kaputte Dateien reißen nichts mit)
            let read = if extract::kind_of(&name) == extract::Kind::Pdf { pdf_reader.pdf(&path) } else { extract::extract(&path, &name) };
            // pdfium fehlt: später noch einmal versuchen (nicht als gelesen merken)
            if matches!(&read, Err(e) if e == crate::pdf::MISSING) {
                continue;
            }
            let got = read.unwrap_or_default();
            engine.writer.delete_term(Term::from_field_text(f.key, &key));
            let unit = unit_code(got.unit);
            let mut geo = Acc::default();
            for page in &got.pages {
                if page.text.trim().is_empty() {
                    continue;
                }
                geo.scan(&page.text);
                engine
                    .writer
                    .add_document(doc!(f.key => key.clone(), f.root => place.clone(), f.rel => rel.clone(), f.name => name.clone(), f.page => u64::from(page.no.unwrap_or(0)), f.unit => unit, f.ocr => 0u64, f.body => page.text.as_str()))
                    .map_err(err)?;
            }
            let o = if got.ocr_image { vec![0] } else { got.ocr_pages };
            let b = geo.finish();
            self.set_geo(&key, &b);
            engine.stamps.insert(key, Stamp { s: *size, m: *mtime, o, unit_page: got.unit == Some(Unit::Page), b, c: true });
            changed += 1;
            left = left.saturating_sub(1);
            since_commit.0 += 1;
            if since_commit.0 >= 500 || since_commit.1.elapsed() > Duration::from_secs(10) {
                self.commit(engine, &reader, false)?;
                self.set_status(|s| {
                    s.pending = left;
                    s.documents = engine.stamps.len();
                });
                since_commit = (0, Instant::now());
            }
            if gentle {
                std::thread::sleep(Duration::from_millis(if network.get(base).copied().unwrap_or(false) { 20 } else { 1 }));
            }
        }
        let stale: Vec<String> = engine.stamps.keys().filter(|k| !seen.contains(*k)).cloned().collect();
        for key in stale {
            engine.writer.delete_term(Term::from_field_text(f.key, &key));
            engine.stamps.remove(&key);
            self.set_geo(&key, &[]);
            changed += 1;
        }
        // Stände von vor #181: Koordinaten einmal aus dem gespeicherten Text nachtragen (ohne die Dateien neu zu lesen)
        if engine.stamps.values().any(|s| !s.c) {
            if changed > 0 {
                self.commit(engine, &reader, false)?;
            }
            changed += self.backfill_coords(engine, &reader)?;
        }
        if changed > 0 {
            self.commit(engine, &reader, true)?;
        }
        let ocr_pending = engine.stamps.values().map(|s| s.o.len()).sum();
        self.set_status(|s| {
            s.pending = 0;
            s.documents = engine.stamps.len();
            s.ocr_pending = ocr_pending;
        });
        if with_ocr && ocr_pending > 0 && self.status().ocr_missing.is_none() {
            let paths: HashMap<String, (String, PathBuf, String, u64)> = candidates.into_iter().map(|(place, base, rel, _, mtime)| (format!("{place}\u{1f}{rel}"), (place, base, rel, mtime))).collect();
            changed += self.run_ocr(engine, &reader, &paths)?;
        }
        Ok(changed)
    }

    /// Texterkennung für offene Seiten/Bilder, bis alles erledigt, abgeschaltet oder neu angestoßen ist (neue Dateien
    /// werden dann zuerst gelesen). Neueste Dateien zuerst, PDF-Seiten vor Bildern.
    fn run_ocr(&self, engine: &mut Writer, reader: &Reader, paths: &HashMap<String, (String, PathBuf, String, u64)>) -> Result<usize, String> {
        let f = reader.fields;
        let mut jobs: Vec<(bool, u64, OcrJob)> = Vec::new();
        for (key, stamp) in &engine.stamps {
            let Some((place, base, rel, mtime)) = paths.get(key) else { continue };
            for &page in &stamp.o {
                jobs.push((page == 0, *mtime, OcrJob { key: key.clone(), place: place.clone(), rel: rel.clone(), path: base.join(rel), page }));
            }
        }
        jobs.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.page.cmp(&b.2.page)));
        let queue = Mutex::new(jobs.into_iter().map(|j| j.2).collect::<std::collections::VecDeque<_>>());
        let quit = AtomicBool::new(false);
        let stop = || quit.load(Ordering::Relaxed) || !self.enabled() || self.kicked();
        let (tx, rx) = mpsc::channel::<(OcrJob, Option<String>)>();
        let mut done = 0usize;
        std::thread::scope(|scope| -> Result<(), String> {
            for worker in 0..2usize {
                let (tx, queue, stop) = (tx.clone(), &queue, &stop);
                let _ = std::thread::Builder::new().name(format!("bergwork-ocr-{worker}")).spawn_scoped(scope, move || {
                    crate::load::background_thread();
                    crate::ocr::init_thread();
                    let mut pdf_reader = crate::worker::Reader::default();
                    loop {
                        // der zweite Leser arbeitet nur im Leerlauf
                        loop {
                            if stop() {
                                return;
                            }
                            let p = self.load.policy();
                            if worker == 0 {
                                self.set_status(|s| s.paused = p.pause);
                            }
                            if p.pause.is_none() && worker < p.threads {
                                break;
                            }
                            std::thread::sleep(Duration::from_secs(5));
                        }
                        let Some(job) = queue.lock().expect("ocr poisoned").pop_front() else { return };
                        // Platzhalter nie öffnen
                        let text = if crate::fsops::is_remote(&job.path) {
                            None
                        } else if job.page == 0 {
                            crate::ocr::image_file(&job.path).ok()
                        } else {
                            pdf_reader.ocr_pdf(&job.path, job.page).ok()
                        };
                        if tx.send((job, text)).is_err() {
                            return;
                        }
                    }
                });
            }
            drop(tx);
            let mut since = Instant::now();
            for (job, text) in rx {
                let Some(stamp) = engine.stamps.get_mut(&job.key) else { continue };
                stamp.o.retain(|&p| p != job.page);
                let unit: u64 = if stamp.unit_page { 1 } else { 0 };
                if let Some(text) = text.filter(|t| !t.trim().is_empty()) {
                    // Koordinaten auch aus der Texterkennung (Scan einer Punktliste)
                    let mut geo = Acc::from_boxes(&stamp.b);
                    geo.scan(&text);
                    if !geo.is_empty() {
                        stamp.b = geo.finish();
                        self.set_geo(&job.key, &stamp.b);
                    }
                    let name = job.rel.rsplit('/').next().unwrap_or(&job.rel).to_string();
                    engine
                        .writer
                        .add_document(doc!(f.key => job.key.clone(), f.root => job.place.clone(), f.rel => job.rel.clone(), f.name => name, f.page => u64::from(job.page), f.unit => unit, f.ocr => 1u64, f.body => text.as_str()))
                        .map_err(err)?;
                }
                done += 1;
                engine.dirty = true;
                self.set_status(|s| s.ocr_pending = s.ocr_pending.saturating_sub(1));
                if since.elapsed() > Duration::from_secs(10) {
                    self.commit(engine, reader, false)?;
                    since = Instant::now();
                }
                if !self.enabled() {
                    quit.store(true, Ordering::Relaxed);
                }
            }
            Ok(())
        })?;
        if engine.dirty && self.enabled() {
            self.commit(engine, reader, true)?;
        }
        Ok(done)
    }

    fn set_geo(&self, key: &str, b: &[GeoBox]) {
        let mut geo = self.geo.lock().expect("fulltext poisoned");
        if b.is_empty() {
            geo.remove(key);
        } else {
            geo.insert(key.to_string(), b.to_vec());
        }
    }

    /// Einmal nach dem Update: Koordinaten aus den gespeicherten Seiten aller Dateien ohne `c`
    fn backfill_coords(&self, engine: &mut Writer, reader: &Reader) -> Result<usize, String> {
        let started = Instant::now();
        let f = reader.fields;
        let searcher = reader.reader.searcher();
        let all = searcher.search(&tantivy::query::AllQuery, &tantivy::collector::DocSetCollector).map_err(err)?;
        let mut acc: HashMap<String, Acc> = HashMap::new();
        for address in all {
            if !self.enabled() {
                return Ok(0);
            }
            let d: TantivyDocument = searcher.doc(address).map_err(err)?;
            let Some(key) = d.get_first(f.key).and_then(|v| v.as_str()) else { continue };
            if engine.stamps.get(key).is_none_or(|s| s.c) {
                continue;
            }
            let body = d.get_first(f.body).and_then(|v| v.as_str()).unwrap_or("");
            acc.entry(key.to_string()).or_default().scan(body);
        }
        let mut n = 0usize;
        for (key, stamp) in &mut engine.stamps {
            if stamp.c {
                continue;
            }
            stamp.c = true;
            stamp.b = acc.remove(key).map(Acc::finish).unwrap_or_default();
            if !stamp.b.is_empty() {
                n += 1;
                self.geo.lock().expect("fulltext poisoned").insert(key.clone(), stamp.b.clone());
            }
        }
        let bytes = serde_json::to_vec(&engine.stamps).map_err(err)?;
        crate::fsops::replace_file(&self.dir.join("stamps.json"), &bytes).map_err(err)?;
        engine.saved = Instant::now();
        crate::applog::write("info", &format!("[inhalte] Koordinaten nachgetragen: {n} Dateien mit Koordinaten, {} ms", started.elapsed().as_millis()));
        Ok(0)
    }

    /// Koordinatensuche (#181): Deutungen der Eingabe und Dateien, deren Box den Punkt enthält oder nahe liegt.
    /// `system`: gewählte Deutung (sonst die erste). Nächste zuerst.
    pub fn coord_search(&self, query: &str, system: Option<&str>, roots: &[String], limit: usize, files: &FileIndex) -> Result<CoordFound, String> {
        let started = Instant::now();
        let readings = coords::readings(query);
        let chosen = system.and_then(|s| readings.iter().position(|r| r.system == s)).unwrap_or(0);
        let Some(reading) = readings.get(chosen).cloned() else { return Ok(CoordFound::default()) };
        if !self.enabled() {
            return Ok(CoordFound { readings, chosen, ..CoordFound::default() });
        }
        if self.reader.lock().expect("fulltext poisoned").is_none() {
            self.ensure_open()?;
        }
        /// Treffer im Spiegel: Schlüssel, Abstand, UTM-Zone, System, Punkte, Umriss in WGS84
        type GeoMatch = (String, f64, Option<u8>, String, u32, Option<[f64; 4]>);
        let found: Vec<GeoMatch> = {
            let geo = self.geo.lock().expect("fulltext poisoned");
            geo.iter()
                .filter_map(|(key, boxes)| {
                    coords::matches(boxes, &reading).map(|(d, z, s)| {
                        let b = boxes.iter().find(|b| b.s == s);
                        (key.clone(), d, z, s.clone(), b.map_or(0, |b| b.n), b.and_then(|b| coords::wgs_bounds(b, z)))
                    })
                })
                .collect()
        };
        let mut hits: Vec<CoordHit> = found
            .into_iter()
            .filter_map(|(key, distance, zone, system, points, bounds)| {
                let (place, rel) = key.split_once('\u{1f}')?;
                let (root_id, rel) = files.owner_of(place, rel, roots)?;
                let name = rel.rsplit('/').next().unwrap_or(&rel).to_string();
                Some(CoordHit { root_id, rel, name, system: zone.map_or(system, |z| format!("utm{z}")), zone_guessed: zone.is_some(), distance: distance.round(), points, bounds })
            })
            .collect();
        hits.sort_by(|a, b| a.distance.total_cmp(&b.distance).then(b.points.cmp(&a.points)).then(a.rel.cmp(&b.rel)));
        let total = hits.len();
        hits.truncate(limit);
        Ok(CoordFound { readings, chosen, reading: Some(reading), hits, total, micros: u64::try_from(started.elapsed().as_micros()).unwrap_or(u64::MAX) })
    }

    /// Suche in den Rollen `roots` (leer = alle): Dateien mit Fundstellen, Pfad relativ zur Rolle
    pub fn search(&self, query: &str, roots: &[String], limit: usize, files: &FileIndex) -> Result<Found, String> {
        let started = Instant::now();
        let needles = tokenize::needles(query);
        if !self.enabled() || needles.is_empty() {
            return Ok(Found::default());
        }
        // Der Abgleich hält nur die Schreibsperre; geöffnet wird höchstens einmal
        if self.reader.lock().expect("fulltext poisoned").is_none() {
            self.ensure_open()?;
        }
        let Some(engine) = self.reader.lock().expect("fulltext poisoned").clone() else { return Ok(Found::default()) };
        let f = engine.fields;
        let searcher = engine.reader.searcher();
        let q = query_for(&needles, f.body)?;
        // Seiten holen, nach Dateien bündeln
        const PAGES: usize = 600;
        let top = searcher.search(&*q, &TopDocs::with_limit(PAGES).order_by_score()).map_err(err)?;
        let capped = top.len() >= PAGES;
        struct Group {
            root_id: String,
            rel: String,
            name: String,
            score: f32,
            unit: Unit,
            pages: Vec<(Option<u32>, bool, tantivy::DocAddress)>,
        }
        let mut order: Vec<String> = Vec::new();
        let mut groups: HashMap<String, Group> = HashMap::new();
        let mut owner_cache: HashMap<String, Option<(String, String)>> = HashMap::new();
        for (score, address) in top {
            let d: TantivyDocument = searcher.doc(address).map_err(err)?;
            let text = |field: Field| d.get_first(field).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
            let num = |field: Field| d.get_first(field).and_then(|v| v.as_u64()).unwrap_or(0);
            let key = text(f.key);
            let page = u32::try_from(num(f.page)).ok().filter(|p| *p > 0);
            let ocr = num(f.ocr) == 1;
            if let Some(g) = groups.get_mut(&key) {
                g.pages.push((page, ocr, address));
                continue;
            }
            // Ort → innerste gewählte Rolle (gehört die Datei keiner, fällt sie weg)
            let owner = owner_cache.entry(key.clone()).or_insert_with(|| files.owner_of(&text(f.root), &text(f.rel), roots)).clone();
            let Some((root_id, rel)) = owner else { continue };
            order.push(key.clone());
            groups.insert(key, Group { root_id, rel, name: text(f.name), score, unit: unit_of(num(f.unit)), pages: vec![(page, ocr, address)] });
        }
        let total = order.len();
        let mut hits = Vec::new();
        for key in order.into_iter().take(limit) {
            let Some(mut g) = groups.remove(&key) else { continue };
            // Seiten in Lesereihenfolge; Fundstellen der ersten Seiten, die übrigen nur zählen
            g.pages.sort_by_key(|p| (p.0.unwrap_or(0), p.1));
            let mut spots = Vec::new();
            let mut more = 0usize;
            for (i, (page, ocr, address)) in g.pages.iter().enumerate() {
                if i >= 4 || spots.len() >= 6 {
                    more += 1;
                    continue;
                }
                let d: TantivyDocument = searcher.doc(*address).map_err(err)?;
                let body = d.get_first(f.body).and_then(|v| v.as_str()).unwrap_or("");
                let (s, n) = tokenize::spots(body, &needles, *page, *ocr, 6 - spots.len());
                more += n - s.len();
                spots.extend(s);
            }
            hits.push(Hit { root_id: g.root_id, rel: g.rel, name: g.name, score: g.score, unit: g.unit, spots, more });
        }
        Ok(Found { hits, total, capped, micros: u64::try_from(started.elapsed().as_micros()).unwrap_or(u64::MAX) })
    }
}

impl Fulltext {
    /// Gelesener Text einer Datei (alle Seiten, Reihenfolge der Seiten), für die große Vorschau von Formaten ohne
    /// eigene Anzeige (Office, Mail, DWG, Scans): dort wird zur Fundstelle gesprungen und markiert.
    pub fn file_text(&self, files: &FileIndex, root_id: &str, rel: &str) -> Result<Vec<PageText>, String> {
        if !self.enabled() {
            return Ok(Vec::new());
        }
        if self.reader.lock().expect("fulltext poisoned").is_none() {
            self.ensure_open()?;
        }
        let Some(engine) = self.reader.lock().expect("fulltext poisoned").clone() else { return Ok(Vec::new()) };
        let layout = files.layout();
        let Some(role) = layout.role(root_id) else { return Ok(Vec::new()) };
        let in_place = if role.prefix.is_empty() { rel.to_string() } else { format!("{}/{}", role.prefix, rel) };
        let key = format!("{}\u{1f}{in_place}", role.place);
        let f = engine.fields;
        let searcher = engine.reader.searcher();
        let q = TermQuery::new(Term::from_field_text(f.key, &key), IndexRecordOption::Basic);
        let top = searcher.search(&q, &TopDocs::with_limit(5000).order_by_score()).map_err(err)?;
        let mut out = Vec::new();
        for (_, address) in top {
            let d: TantivyDocument = searcher.doc(address).map_err(err)?;
            let num = |field: Field| d.get_first(field).and_then(|v| v.as_u64()).unwrap_or(0);
            out.push(PageText { page: u32::try_from(num(f.page)).ok().filter(|p| *p > 0), ocr: num(f.ocr) == 1, text: d.get_first(f.body).and_then(|v| v.as_str()).unwrap_or("").to_string() });
        }
        out.sort_by_key(|p| (p.page.unwrap_or(0), p.ocr));
        Ok(out)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageText {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ocr: bool,
    pub text: String,
}

/// Jedes Wort muss vorkommen; je Wort Stamm oder Wortanfang
fn query_for(needles: &[Needle], body: Field) -> Result<Box<dyn Query>, String> {
    let mut must: Vec<(Occur, Box<dyn Query>)> = Vec::new();
    for n in needles {
        let mut any: Vec<(Occur, Box<dyn Query>)> = vec![(Occur::Should, Box::new(TermQuery::new(Term::from_field_text(body, &n.stem), IndexRecordOption::WithFreqs)))];
        if n.prefix.chars().count() >= 2 {
            let pattern = format!("{}.*", regex_escape(&n.prefix));
            any.push((Occur::Should, Box::new(RegexQuery::from_pattern(&pattern, body).map_err(err)?)));
        }
        must.push((Occur::Must, Box::new(BooleanQuery::new(any))));
    }
    Ok(Box::new(BooleanQuery::new(must)))
}

fn regex_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if "\\.+*?()|[]{}^$#&-~\"@<>".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir_of(base: &Path) -> PathBuf {
        base.join("fulltext")
    }

    fn names(found: &Found) -> Vec<(&str, &str)> {
        let mut got: Vec<_> = found.hits.iter().map(|h| (h.root_id.as_str(), h.rel.as_str())).collect();
        got.sort_unstable();
        got
    }

    /// Projektordner in der Unternehmensablage: jede Datei einmal gelesen, Treffer bei der innersten gewählten Rolle
    /// #181: Punktliste in GK 3 gelesen, gesucht in UTM 32 bzw. WGS84; alter Stand ohne Koordinaten wird nachgetragen
    #[test]
    fn coordinate_boxes_while_indexing_and_search_across_systems() {
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-coords-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("26-001/Messung")).unwrap();
        std::fs::write(root.join("26-001/Messung/punkte.csv"), "Nr;R;H;Z\n1;3513304,51;5404737,60;245,3\n2;3513404,51;5404837,60;246,0\n").unwrap();
        std::fs::write(root.join("26-001/notiz.txt"), "Termin 2026-11-25, Rechnung 1.234,56").unwrap();
        let files = Arc::new(FileIndex::new(None));
        files.set_roots(&[("lib".into(), root.clone())], false);
        let ft = Fulltext::new(dir_of(&dir));
        assert_eq!(ft.sync(&files, false).unwrap(), 2);
        let found = ft.coord_search("32513225 5403017", None, &[], 10, &files).unwrap();
        assert_eq!(found.readings[found.chosen].system, "utm32");
        assert_eq!(found.hits.iter().map(|h| (h.rel.as_str(), h.system.as_str())).collect::<Vec<_>>(), vec![("26-001/Messung/punkte.csv", "gk3")]);
        assert_eq!(found.hits[0].points, 2);
        let found = ft.coord_search("48.7800, 9.1800", None, &["lib".into()], 10, &files).unwrap();
        assert_eq!(found.hits.len(), 1, "WGS84 findet die GK-Datei");
        // gewählte andere Deutung (UTM 33 statt 32): dort liegt nichts
        let other = ft.coord_search("513225 5403017", Some("utm33"), &[], 10, &files).unwrap();
        assert_eq!((other.readings[other.chosen].system.as_str(), other.hits.len()), ("utm33", 0));
        assert_eq!(ft.coord_search("513225 5403017", None, &[], 10, &files).unwrap().hits.len(), 1, "Vorschlag UTM 32 trifft");
        assert!(ft.coord_search("Plan", None, &[], 10, &files).unwrap().readings.is_empty());

        // Stand von vor #181: Boxen und Merker weg → beim nächsten Abgleich aus dem gespeicherten Text nachgetragen
        drop(ft);
        let stamps_file = dir_of(&dir).join("stamps.json");
        let mut stamps: HashMap<String, Stamp> = serde_json::from_slice(&std::fs::read(&stamps_file).unwrap()).unwrap();
        for st in stamps.values_mut() {
            st.b.clear();
            st.c = false;
        }
        std::fs::write(&stamps_file, serde_json::to_vec(&stamps).unwrap()).unwrap();
        let ft = Fulltext::new(dir_of(&dir));
        assert!(ft.coord_search("32513225 5403017", None, &[], 10, &files).unwrap().hits.is_empty(), "noch nicht nachgetragen");
        assert_eq!(ft.sync(&files, false).unwrap(), 0, "keine Datei neu gelesen");
        assert_eq!(ft.coord_search("32513225 5403017", None, &[], 10, &files).unwrap().hits.len(), 1, "nachgetragen");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_shared_places_once() {
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-shared-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("P1")).unwrap();
        std::fs::write(root.join("P1/notiz.txt"), "Grenzstein am Nordrand").unwrap();
        std::fs::write(root.join("liste.txt"), "Grenzstein Liste").unwrap();
        let files = Arc::new(FileIndex::new(None));
        files.set_roots(&[("company".into(), root.clone()), ("p1".into(), root.join("P1"))], false);
        let ft = Fulltext::new(dir_of(&dir));
        assert_eq!(ft.sync(&files, false).unwrap(), 2, "zwei Dateien, je einmal");
        let all = ft.search("grenzstein", &[], 10, &files).unwrap();
        assert_eq!(names(&all), vec![("company", "liste.txt"), ("p1", "notiz.txt")]);
        assert_eq!(all.total, 2);
        let company = ft.search("nordrand", &["company".into()], 10, &files).unwrap();
        assert_eq!(names(&company), vec![("company", "P1/notiz.txt")]);
        assert!(ft.search("liste", &["p1".into()], 10, &files).unwrap().hits.is_empty(), "außerhalb der gewählten Rolle");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// 0.1.20: Unternehmensablage = ganze Bibliothek, darin `Extern/Projekte` mit den Projektordnern (Leitstand-Durchsicht
    /// 23.11.: „Tauchen Dateien doppelt auf?“). Jede Datei einmal gelesen, Treffer beim Projekt; der Kartencache nie.
    #[test]
    fn library_root_reads_each_file_once_at_its_project() {
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-library-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let lib = dir.join("bibliothek");
        for p in ["Extern/Projekte/26-014 Neubau/01_Eingang", "Extern/Projekte/26-015 Umbau", "Intern/Vorlagen", "Intern/Programme/VermCad/resource/.maps/1"] {
            std::fs::create_dir_all(lib.join(p)).unwrap();
        }
        std::fs::write(lib.join("Extern/Projekte/26-014 Neubau/01_Eingang/notiz.txt"), "Grenzstein Neubau").unwrap();
        std::fs::write(lib.join("Extern/Projekte/26-015 Umbau/bericht.txt"), "Grenzstein Umbau").unwrap();
        std::fs::write(lib.join("Intern/Vorlagen/brief.txt"), "Grenzstein Vorlage").unwrap();
        std::fs::write(lib.join("Intern/Programme/VermCad/resource/.maps/1/kachel.txt"), "Grenzstein Cache").unwrap();
        let files = Arc::new(FileIndex::new(None));
        let p14 = lib.join("Extern/Projekte/26-014 Neubau");
        let p15 = lib.join("Extern/Projekte/26-015 Umbau");
        files.set_roots(&[("company".into(), lib.clone()), ("p14".into(), p14), ("p15".into(), p15)], false);
        let ft = Fulltext::new(dir_of(&dir));
        assert_eq!(ft.sync(&files, false).unwrap(), 3, "drei Dateien, je einmal; der Cache nicht");
        let all = ft.search("grenzstein", &[], 10, &files).unwrap();
        assert_eq!(all.total, 3, "nicht doppelt");
        assert_eq!(names(&all), vec![("company", "Intern/Vorlagen/brief.txt"), ("p14", "01_Eingang/notiz.txt"), ("p15", "bericht.txt")]);
        // nur die Unternehmensablage gewählt: dieselbe Datei einmal, unter ihrem Pfad in der Bibliothek
        let company = ft.search("neubau", &["company".into()], 10, &files).unwrap();
        assert_eq!(names(&company), vec![("company", "Extern/Projekte/26-014 Neubau/01_Eingang/notiz.txt")]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn indexes_local_files_only_and_follows_changes() {
        fn simulated(path: &Path, _: &std::fs::Metadata) -> u32 {
            if path.file_name().is_some_and(|n| n == "online.txt") { crate::fsops::attr::RECALL_ON_DATA_ACCESS } else { 0 }
        }
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("ablage");
        std::fs::create_dir_all(root.join("P1")).unwrap();
        std::fs::write(root.join("P1/notiz.txt"), "Kopf\nGrenzstein am Nordrand versetzt\nRW 32539144,625").unwrap();
        std::fs::write(root.join("P1/online.txt"), "Grenzstein in der Cloud").unwrap();
        std::fs::write(root.join("P1/film.mp4"), "Grenzstein").unwrap();
        // Messdatei mit fremder Endung: am Inhalt als Text erkannt
        std::fs::write(root.join("P1/punkte.k01"), "1001 32539144.625 5612345.040").unwrap();
        let files = Arc::new(FileIndex::with_attrs(None, &simulated));
        files.set_roots(&[("lib".into(), root.clone())], false);
        let ft = Fulltext::new(dir_of(&dir));
        assert_eq!(ft.sync(&files, false).unwrap(), 2, "nur lokale Dateien mit Text");
        let found = ft.search("grenzsteine", &[], 10, &files).unwrap();
        assert_eq!(found.hits.iter().map(|h| h.rel.as_str()).collect::<Vec<_>>(), vec!["P1/notiz.txt"]);
        let spot = &found.hits[0].spots[0];
        assert_eq!((spot.page, spot.line), (None, 2));
        assert_eq!(spot.parts[1], "Grenzstein");
        // Zahl am Stück, Komma = Punkt, Wortanfang beim Tippen
        let num = ft.search("32539144.625", &[], 10, &files).unwrap();
        assert_eq!(names(&num), vec![("lib", "P1/notiz.txt"), ("lib", "P1/punkte.k01")]);
        assert_eq!(ft.search("3253914", &[], 10, &files).unwrap().total, 2);
        assert_eq!(ft.search("nordr versetzt", &[], 10, &files).unwrap().total, 1);
        assert_eq!(ft.search("nordrand fehlt", &[], 10, &files).unwrap().total, 0, "alle Wörter müssen vorkommen");
        assert_eq!(ft.sync(&files, false).unwrap(), 0, "unverändert: nichts zu tun");
        std::fs::remove_file(root.join("P1/notiz.txt")).unwrap();
        files.refresh("lib", Some(&["P1".into()]));
        assert_eq!(ft.sync(&files, false).unwrap(), 1);
        assert!(ft.search("grenzstein", &[], 10, &files).unwrap().hits.is_empty());
        // Neu öffnen: Stand bleibt (keine zweite Lesung)
        drop(ft);
        let ft = Fulltext::new(dir_of(&dir));
        assert_eq!(ft.sync(&files, false).unwrap(), 0);
        assert_eq!(ft.status().documents, 1);
        ft.set_enabled(false).unwrap();
        assert!(!dir_of(&dir).join("index").exists());
        assert!(ft.search("32539144", &[], 10, &files).unwrap().hits.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Alter Index (vor Seiten/Tokenizer) wird verworfen und neu gelesen
    #[test]
    fn old_layout_is_rebuilt() {
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-old-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("ablage");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), "Grenzstein").unwrap();
        std::fs::create_dir_all(dir_of(&dir).join("index")).unwrap();
        std::fs::write(dir_of(&dir).join("stamps.json"), r#"{"x\u001fa.txt":[10,1]}"#).unwrap();
        let files = Arc::new(FileIndex::new(None));
        files.set_roots(&[("lib".into(), root.clone())], false);
        let ft = Fulltext::new(dir_of(&dir));
        assert_eq!(ft.sync(&files, false).unwrap(), 1);
        assert_eq!(ft.search("grenzstein", &[], 10, &files).unwrap().total, 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Office-Dateien je Blatt: Fundstelle nennt das Blatt
    #[test]
    fn sheets_and_pages_in_spots() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-xlsx-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("ablage");
        std::fs::create_dir_all(&root).unwrap();
        let mut w = zip::ZipWriter::new(std::fs::File::create(root.join("liste.xlsx")).unwrap());
        for (name, body) in [("xl/worksheets/sheet1.xml", "<x><sheetData><row><c r=\"A1\"><v>1</v></c></row></sheetData></x>"), ("xl/worksheets/sheet2.xml", "<x><sheetData><row><c r=\"A1\"><v>1</v></c></row><row><c r=\"A2\" t=\"inlineStr\"><is><t>Grenzstein Nord</t></is></c></row></sheetData></x>")] {
            w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap();
        let files = Arc::new(FileIndex::new(None));
        files.set_roots(&[("lib".into(), root.clone())], false);
        let ft = Fulltext::new(dir_of(&dir));
        ft.sync(&files, false).unwrap();
        let found = ft.search("grenzstein", &[], 10, &files).unwrap();
        assert_eq!(found.hits[0].unit, Unit::Sheet);
        assert_eq!((found.hits[0].spots[0].page, found.hits[0].spots[0].line), (Some(2), 2));
        let pages = ft.file_text(&files, "lib", "liste.xlsx").unwrap();
        assert_eq!(pages.iter().map(|p| p.page).collect::<Vec<_>>(), vec![Some(1), Some(2)]);
        assert!(pages[1].text.contains("Grenzstein Nord"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Messung (am PC, `--ignored`): Ordner `BERGWORK_FT_BENCH` einlesen, Zeit und Indexgröße
    #[test]
    #[ignore]
    fn bench_tree() {
        let Some(tree) = std::env::var_os("BERGWORK_FT_BENCH").map(PathBuf::from) else { return };
        let dir = std::env::temp_dir().join(format!("bergwork-fulltext-bench-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let files = Arc::new(FileIndex::new(None));
        files.set_roots(&[("lib".into(), tree.clone())], false);
        let n = files.local_files(extract::wanted).len();
        let ft = Fulltext::new(dir_of(&dir));
        let t = Instant::now();
        let changed = ft.sync(&files, false).unwrap();
        let took = t.elapsed();
        let st = ft.status();
        let text_pages = st.ocr_pending;
        println!("BENCH files={n} read={changed} secs={:.1} index_bytes={} ocr_pending={text_pages} pdf={}", took.as_secs_f64(), st.bytes, st.pdf);
        // #181: Dateien mit Koordinaten und eine Koordinatensuche (Punkt mitten im Baum der Messung)
        let with_boxes = ft.geo.lock().unwrap().len();
        let probe = ft.geo.lock().unwrap().values().next().and_then(|b| b.first().cloned());
        if let Some(b) = probe {
            let q = if b.s == "utm" { format!("{} {}", b.x0, b.y0) } else if b.s.starts_with("utm") { format!("{}{} {}", &b.s[3..], b.x0, b.y0) } else { format!("{} {}", b.x0, b.y0) };
            let t = Instant::now();
            let found = ft.coord_search(&q, None, &[], 50, &files).unwrap();
            println!("BENCH coords files_with_boxes={with_boxes} query={q:?} hits={} ms={:.2}", found.total, t.elapsed().as_secs_f64() * 1000.0);
        }
        for q in ["grenze", "32539144", "angebot bauantrag", "der"] {
            let t = Instant::now();
            let found = ft.search(q, &[], 30, &files).unwrap();
            println!("BENCH query={q:?} total={} capped={} ms={:.1}", found.total, found.capped, t.elapsed().as_secs_f64() * 1000.0);
        }
        // Spitzenspeicher des Prozesses (Linux)
        if let Ok(st) = std::fs::read_to_string("/proc/self/status") {
            for l in st.lines().filter(|l| ["VmHWM", "VmRSS", "RssAnon", "RssFile"].iter().any(|k| l.starts_with(k))) {
                println!("BENCH {l}");
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
