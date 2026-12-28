//! Messlauf Datei-Index mit synthetischer Ablage (kein normaler Test, läuft nur ausdrücklich):
//!
//! ```sh
//! BENCH_DIR=/pfad/ablage BENCH_OUT=/pfad/ergebnis.json cargo test --release --lib index_bench -- --ignored --nocapture
//! ```
//!
//! Baum: 40 Projekte × 25 Ordner × 20 Unterordner (21 042 Ordner) mit je 5 Dateien, ein Ordner mit 1 500 und einer
//! mit 100 000 Dateien ≈ 201 500 Dateien. Wird nur erzeugt, wenn `BENCH_DIR` noch leer ist.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::index::{FileIndex, SearchScope, SortKey};

const WORDS: &[&str] = &["Plan", "Grundriss", "Schnitt", "Ansicht", "Foto", "Angebot", "Rechnung", "Messung", "Protokoll", "Lageplan", "Statik", "Bericht", "Aufmaß", "Skizze", "Vertrag"];
const EXTS: &[&str] = &["pdf", "dwg", "jpg", "docx", "xlsx", "csv", "txt", "dxf"];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % 1_000_000).unwrap_or(0)
    }
    fn word(&mut self) -> &'static str {
        WORDS[self.next() % WORDS.len()]
    }
}

fn file_name(rng: &mut Rng, n: usize) -> String {
    format!("{} {} {:04}.{}", rng.word(), rng.word(), n, EXTS[rng.next() % EXTS.len()])
}

fn generate(dir: &Path) -> (usize, usize) {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let (mut files, mut dirs) = (0, 0);
    for p in 0..40 {
        let project = dir.join(format!("26-{p:03} Projekt {}", rng.word()));
        for a in 0..25 {
            let folder = project.join(format!("{a:02}_{}", rng.word()));
            for b in 0..20 {
                let leaf = folder.join(format!("{b:02} {}", rng.word()));
                std::fs::create_dir_all(&leaf).unwrap();
                let n = if p == 39 && a == 24 && b >= 17 { 0 } else { 5 };
                for f in 0..n {
                    std::fs::write(leaf.join(file_name(&mut rng, f)), []).unwrap();
                    files += 1;
                }
            }
        }
    }
    let medium = dir.join("98 Eingang mittel");
    std::fs::create_dir_all(&medium).unwrap();
    for f in 0..1_500 {
        std::fs::write(medium.join(file_name(&mut rng, f)), []).unwrap();
        files += 1;
    }
    let big = dir.join("99 Archiv gross");
    std::fs::create_dir_all(&big).unwrap();
    for f in 0..100_000 {
        std::fs::write(big.join(file_name(&mut rng, f)), []).unwrap();
        files += 1;
    }
    // Ordner zählen (Namen können sich wiederholen → zusammengelegt)
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            if e.file_type().unwrap().is_dir() {
                dirs += 1;
                stack.push(e.path());
            }
        }
    }
    (files, dirs)
}

fn rss_kb() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("VmRSS:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse().ok()))
        .unwrap_or(0)
}

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

/// Median und Maximum aus `runs` Wiederholungen
fn timed(runs: usize, mut f: impl FnMut()) -> (f64, f64) {
    let mut t: Vec<f64> = (0..runs)
        .map(|_| {
            let start = Instant::now();
            f();
            ms(start.elapsed())
        })
        .collect();
    t.sort_by(f64::total_cmp);
    (t[t.len() / 2], t[t.len() - 1])
}

/// Explorer-artige Suche ohne Index: ganzen Baum durchlaufen und Namen vergleichen
fn live_walk(dir: &Path, needle: &str) -> usize {
    let mut hits = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().to_lowercase().contains(needle) {
                hits += 1;
            }
            if e.file_type().is_ok_and(|t| t.is_dir()) {
                stack.push(e.path());
            }
        }
    }
    hits
}

#[test]
#[ignore = "Messlauf, nur ausdrücklich"]
fn index_bench() {
    let dir = std::env::var_os("BENCH_DIR").map_or_else(|| std::env::temp_dir().join("bergwork-index-bench"), PathBuf::from);
    let out = std::env::var_os("BENCH_OUT").map(PathBuf::from);
    std::fs::create_dir_all(&dir).unwrap();
    let mut report = serde_json::Map::new();
    let mut put = |k: &str, v: serde_json::Value| {
        println!("{k:<34} {v}");
        report.insert(k.into(), v);
    };
    if std::fs::read_dir(&dir).unwrap().next().is_none() {
        let start = Instant::now();
        let (files, dirs) = generate(&dir);
        put("erzeugt_dateien", files.into());
        put("erzeugt_ordner", dirs.into());
        put("erzeugen_s", (start.elapsed().as_secs_f64()).into());
    }
    let rss0 = rss_kb();
    let cache = std::env::temp_dir().join(format!("bergwork-index-bench-cache-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    let file = cache.join("file-index.bin");
    let index = Arc::new(FileIndex::new(Some(file.clone())));
    let start = Instant::now();
    index.set_roots(&[("ablage".into(), dir.clone())], false);
    put("indexaufbau_ms", ms(start.elapsed()).into());
    let st = index.status().remove(0);
    put("index_dateien", st.files.into());
    put("index_ordner", st.folders.into());
    put("speicher_index_mb", ((rss_kb().saturating_sub(rss0)) as f64 / 1024.0).into());

    // Ordner öffnen (erste Seite, sortiert im Index)
    let big = "99 Archiv gross";
    let (first, _) = timed(1, || assert_eq!(index.list("ablage", big, SortKey::Name, false, 0, 200).unwrap().items.len(), 200));
    put("ordner_100000_erste_seite_kalt_ms", first.into());
    let (warm, warm_max) = timed(20, || {
        index.list("ablage", big, SortKey::Name, false, 50_000, 200).unwrap();
    });
    put("ordner_100000_seite_warm_median_ms", warm.into());
    put("ordner_100000_seite_warm_max_ms", warm_max.into());
    let (size_sort, _) = timed(1, || {
        index.list("ablage", big, SortKey::Size, true, 0, 200).unwrap();
    });
    put("ordner_100000_nach_groesse_kalt_ms", size_sort.into());
    let small = index.list("ablage", "", SortKey::Name, false, 0, 1).unwrap().items[0].rel.clone();
    let (open_small, open_small_max) = timed(50, || {
        index.list("ablage", &small, SortKey::Modified, false, 0, 200).unwrap();
    });
    put("ordner_klein_oeffnen_median_ms", open_small.into());
    put("ordner_klein_oeffnen_max_ms", open_small_max.into());

    // Namenssuche über alles
    for (label, q) in [("viele_treffer", "plan"), ("zwei_begriffe", "grundriss 0042"), ("unscharf", "grdrss"), ("kein_treffer", "xyzunbekannt"), ("umlaut", "aufmass")] {
        let mut total = 0;
        let (median, max) = timed(21, || total = index.search(q, &SearchScope::default(), 200).total);
        put(&format!("suche_{label}_median_ms"), median.into());
        put(&format!("suche_{label}_max_ms"), max.into());
        put(&format!("suche_{label}_treffer"), total.into());
    }
    let start = Instant::now();
    let walk_hits = live_walk(&dir, "grundriss");
    put("suche_ohne_index_baumdurchlauf_ms", ms(start.elapsed()).into());
    put("suche_ohne_index_treffer", walk_hits.into());

    // Nachführen eines Ordners (Watcher-Ereignis)
    let leaf = dir.join(&small);
    std::fs::write(leaf.join("neu-bench.pdf"), []).unwrap();
    let (refresh, _) = timed(1, || index.refresh("ablage", Some(std::slice::from_ref(&small))));
    put("ordner_nachfuehren_ms", refresh.into());
    assert_eq!(index.search("neu-bench", &SearchScope::default(), 5).items.len(), 1);
    std::fs::remove_file(leaf.join("neu-bench.pdf")).unwrap();
    index.refresh("ablage", Some(std::slice::from_ref(&small)));

    // Persistenz (Start mit gespeichertem Index)
    let start = Instant::now();
    index.save_if_dirty().unwrap();
    put("speichern_ms", ms(start.elapsed()).into());
    put("index_datei_mb", (std::fs::metadata(&file).unwrap().len() as f64 / 1_048_576.0).into());
    let start = Instant::now();
    let loaded = crate::index::load(&file).unwrap();
    put("laden_ms", ms(start.elapsed()).into());
    assert_eq!(loaded[0].1.counts(), (st.files, st.folders));
    put("threads", std::thread::available_parallelism().map_or(1, |n| n.get()).into());

    let _ = std::fs::remove_dir_all(&cache);
    if let Some(out) = out {
        std::fs::write(out, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    }
}

/// Messlauf Überlappung (wie 0.1.15 mit Netzlaufwerk-Hauptablage): Unternehmensablage = Hauptablage, dazu jeder der
/// 40 Projektordner als eigene Rolle. Vorher: 41 Bäume, Projekte doppelt eingelesen; nachher: ein Ort.
///
/// ```sh
/// BENCH_DIR=/pfad/ablage BENCH_OUT=/pfad/ergebnis.json cargo test --release --lib overlap_bench -- --ignored --nocapture
/// ```
#[test]
#[ignore = "Messlauf, nur ausdrücklich"]
fn overlap_bench() {
    let dir = std::env::var_os("BENCH_DIR").map_or_else(|| std::env::temp_dir().join("bergwork-index-bench"), PathBuf::from);
    let out = std::env::var_os("BENCH_OUT").map(PathBuf::from);
    std::fs::create_dir_all(&dir).unwrap();
    if std::fs::read_dir(&dir).unwrap().next().is_none() {
        generate(&dir);
    }
    let mut report = serde_json::Map::new();
    let mut put = |k: &str, v: serde_json::Value| {
        println!("{k:<34} {v}");
        report.insert(k.into(), v);
    };
    let mut roles = vec![("company".to_string(), dir.clone())];
    let mut projects: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("26-"))).collect();
    projects.sort();
    roles.extend(projects.iter().enumerate().map(|(i, p)| (format!("p{i:02}"), p.clone())));
    put("rollen", roles.len().into());
    let rss0 = rss_kb();
    let cache = std::env::temp_dir().join(format!("bergwork-overlap-bench-cache-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    let file = cache.join("file-index.bin");
    let index = Arc::new(FileIndex::new(Some(file.clone())));
    let start = Instant::now();
    index.set_roots(&roles, false);
    put("einlesen_ms", ms(start.elapsed()).into());
    put("speicher_index_mb", ((rss_kb().saturating_sub(rss0)) as f64 / 1024.0).into());
    put("baeume", index.place_count().into());
    put("eingelesen_mal", index.build_count().into());
    let status = index.status();
    put("status_eintraege", status.len().into());
    let company = status.iter().find(|s| s.root_id == "company").unwrap();
    put("unternehmen_dateien", company.files.into());
    let mut total = 0;
    let (median, _) = timed(11, || total = index.search("grundriss", &SearchScope::default(), 200).total);
    put("suche_alles_median_ms", median.into());
    put("suche_alles_treffer", total.into());
    // Gezeigte Ordner einlesen (`files_scan`): von der Platte (bis 0.1.15 immer) gegen aus dem Index (jetzt, wenn aktuell)
    let medium = "98 Eingang mittel";
    let (disk_ms, _) = timed(11, || {
        crate::fsops::scan(&dir, Some(medium), Some(1)).unwrap().unwrap();
    });
    let (index_ms, _) = timed(11, || {
        index.scan("company", medium, Some(1), |_| true).unwrap();
    });
    put("ordner_1500_platte_median_ms", disk_ms.into());
    put("ordner_1500_index_median_ms", index_ms.into());
    let (disk40, _) = timed(5, || {
        for (_, p) in roles.iter().skip(1) {
            crate::fsops::scan(p, None, Some(1)).unwrap().unwrap();
        }
    });
    let (index40, _) = timed(5, || {
        for (id, _) in roles.iter().skip(1) {
            index.scan(id, "", Some(1), |_| true).unwrap();
        }
    });
    put("projekte_40_oberste_ebene_platte_median_ms", disk40.into());
    put("projekte_40_oberste_ebene_index_median_ms", index40.into());
    index.save_if_dirty().unwrap();
    put("index_datei_mb", (std::fs::metadata(&file).unwrap().len() as f64 / 1_048_576.0).into());
    let _ = std::fs::remove_dir_all(&cache);
    if let Some(out) = out {
        std::fs::write(out, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    }
}

/// Rückmeldung 23.11.2026: Bibliothekswurzel als Unternehmensablage, darin ein Kartencache. Synthetische Bibliothek mit
/// `BENCH_FILES` Dateien (Standard 50 000), davon 60 % in `Intern/Programme/VermCad/resource/.maps`. Erstes vollständiges Einlesen vorher
/// (alles gelesen, volle Threads, normale Priorität) gegen nachher (Cache ausgenommen, gedrosselt), dazu die Wartezeit
/// einer Vordergrundarbeit (Ordner mit 200 Dateien lesen + 2 MB prüfsummieren) während des Einlesens.
///
/// ```sh
/// BENCH_DIR=/pfad/bib BENCH_FILES=10000 BENCH_OUT=/pfad/ergebnis.json cargo test --release --lib scope_bench -- --ignored --nocapture
/// ```
#[test]
#[ignore = "Messlauf, nur ausdrücklich"]
fn scope_bench() {
    use crate::scope::Scope;
    use std::sync::atomic::{AtomicBool, Ordering};

    let dir = PathBuf::from(std::env::var_os("BENCH_DIR").expect("BENCH_DIR (nicht /tmp: tmpfs)"));
    let out = std::env::var_os("BENCH_OUT").map(PathBuf::from);
    let total: usize = std::env::var("BENCH_FILES").ok().and_then(|v| v.parse().ok()).unwrap_or(50_000);
    // je Blatt: Projekte 40 × 25 Ordner, Kacheln 15 × 100 Ordner
    let (per_project, per_tile) = ((total * 2 / 5 / 1_000).max(1), (total * 3 / 5 / 1_500).max(1));
    let marker = dir.join(format!(".fertig-{total}"));
    if !marker.exists() {
        let _ = std::fs::remove_dir_all(&dir);
        let mut rng = Rng(0x2545_f491_4f6c_dd1d);
        // 20 000 Projektdateien: 40 Projekte × 25 Ordner × 20 Dateien
        for p in 0..40 {
            for a in 0..25 {
                let leaf = dir.join(format!("Extern/Projekte/26-{p:03} {}/{a:02}_{}", rng.word(), rng.word()));
                std::fs::create_dir_all(&leaf).unwrap();
                for f in 0..per_project {
                    std::fs::write(leaf.join(file_name(&mut rng, f)), []).unwrap();
                }
            }
        }
        // 30 000 Kacheln: z/x/y.png wie ein Kartencache (15 × 100 × 20)
        for z in 0..15 {
            for x in 0..100 {
                let leaf = dir.join(format!("Intern/Programme/VermCad/resource/.maps/{z}/{x}"));
                std::fs::create_dir_all(&leaf).unwrap();
                for y in 0..per_tile {
                    std::fs::write(leaf.join(format!("{y}.png")), []).unwrap();
                }
            }
        }
        // Vordergrund: ein Ordner mit 200 Dateien
        let fg = dir.join("Intern/Eingang");
        std::fs::create_dir_all(&fg).unwrap();
        for f in 0..200 {
            std::fs::write(fg.join(file_name(&mut rng, f)), []).unwrap();
        }
        std::fs::write(&marker, b"").unwrap();
    }
    let attrs: crate::fsops::AttrFn<'static> = &crate::fsops::real_attributes;
    let probe_dir = dir.join("Intern/Eingang");
    let probe = || {
        let start = Instant::now();
        let n = crate::fsops::list_dir(&probe_dir, attrs).map(|l| l.len()).unwrap_or(0);
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for i in 0..(2u64 << 20) {
            h = (h ^ (i & 0xff)).wrapping_mul(0x0100_0000_01b3);
        }
        std::hint::black_box((n, h));
        ms(start.elapsed())
    };
    let pct = |mut v: Vec<f64>, p: f64| {
        v.sort_by(f64::total_cmp);
        v[((v.len() - 1) as f64 * p).round() as usize]
    };
    // Ruhe: Vordergrund allein
    let idle: Vec<f64> = (0..200).map(|_| probe()).collect();
    let run = |before: bool| -> (f64, usize, Vec<f64>) {
        let stop = Arc::new(AtomicBool::new(false));
        let (s2, d2) = (Arc::clone(&stop), dir.clone());
        let started = Instant::now();
        let builder = std::thread::spawn(move || {
            let scope = if before { Scope::off() } else { Scope::new([String::new(), "Extern/Projekte".to_string()], [], false) };
            if !before {
                crate::load::background_thread();
            }
            let tree = crate::index::build(&d2, &crate::fsops::real_attributes, Arc::new(scope), !before).unwrap();
            s2.store(true, Ordering::Relaxed);
            tree.counts().0
        });
        let mut lat = Vec::new();
        while !stop.load(Ordering::Relaxed) {
            lat.push(probe());
        }
        let files = builder.join().unwrap();
        (ms(started.elapsed()), files, lat)
    };
    let mut report = serde_json::Map::new();
    let mut put = |k: &str, v: serde_json::Value| {
        println!("{k}: {v}");
        report.insert(k.into(), v);
    };
    put("dateien_gesamt", total.into());
    put("cpu_kerne", std::thread::available_parallelism().map_or(0, |n| n.get()).into());
    put("vordergrund_ruhe_p50_ms", pct(idle.clone(), 0.5).into());
    put("vordergrund_ruhe_p95_ms", pct(idle, 0.95).into());
    let (mut tb, mut ta, mut lb, mut la) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let (mut fb, mut fa) = (0, 0);
    // erst einmal warm lesen, dann abwechselnd je drei Mal
    let _ = run(true);
    for _ in 0..3 {
        let (t, f, l) = run(true);
        tb.push(t);
        fb = f;
        lb.extend(l);
        let (t, f, l) = run(false);
        ta.push(t);
        fa = f;
        la.extend(l);
    }
    put("vorher_dateien_im_index", fb.into());
    put("nachher_dateien_im_index", fa.into());
    put("vorher_einlesen_median_ms", pct(tb, 0.5).into());
    put("nachher_einlesen_median_ms", pct(ta, 0.5).into());
    put("vorher_vordergrund_p50_ms", pct(lb.clone(), 0.5).into());
    put("vorher_vordergrund_p95_ms", pct(lb, 0.95).into());
    put("nachher_vordergrund_p50_ms", pct(la.clone(), 0.5).into());
    put("nachher_vordergrund_p95_ms", pct(la, 0.95).into());
    if let Some(out) = out {
        std::fs::write(out, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    }
}
