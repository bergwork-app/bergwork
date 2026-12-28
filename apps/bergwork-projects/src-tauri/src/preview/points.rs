//! Punktwolken-Vorschau: Steckbrief (Format, Punkte, Ausdehnung, Koordinatensystem, Attribute) und Draufsicht als PNG.
//! Liest nie die ganze Datei: LAS/LAZ springen in Blöcken über die Datei (LAZ an Chunk-Grenzen), Textformate lesen
//! Fenster an gleichmäßig verteilten Stellen, E57 liest bis zu einem Zeitbudget. Gemessen im Konzept: LAS 6,6 GB
//! (233 Mio. Punkte) Steckbrief sofort, Draufsicht ~0,5 s. Bibliotheken: las (MIT), laz (Apache-2.0), e57 (MIT).

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;

/// So viele Punkte fließen höchstens in die Draufsicht
const SAMPLE: usize = 600_000;
/// Blöcke über die Datei verteilt (LAS/LAZ, Textformate)
const BLOCKS: u64 = 256;
/// E57 und Text ohne Sprungmöglichkeit: höchstens so lange lesen
const BUDGET: Duration = Duration::from_millis(2500);

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PointCloudInfo {
    pub format: String,
    pub version: Option<String>,
    /// Punkte laut Kopf (bzw. geschätzt bei Textformaten)
    pub points: u64,
    pub estimated: bool,
    /// [min x, min y, min z, max x, max y, max z]
    pub bounds: Option<[f64; 6]>,
    pub crs: Option<String>,
    pub attributes: Vec<String>,
    /// Klassen (LAS) mit Anzahl in der Stichprobe
    pub classes: Vec<(u8, u64)>,
    pub scans: Option<usize>,
    /// Punkte in der Draufsicht
    pub sampled: usize,
    /// Zeitbudget erreicht: Draufsicht zeigt nur einen Teil
    pub partial: bool,
    pub width: u32,
    pub height: u32,
    /// PNG der Draufsicht (Höhenfarben bzw. RGB), base64
    pub png: String,
    pub ms: u64,
}

struct Sample {
    xyz: Vec<[f64; 3]>,
    rgb: Vec<[u8; 3]>,
}

impl Sample {
    fn new() -> Self {
        Self { xyz: Vec::new(), rgb: Vec::new() }
    }
    fn push(&mut self, p: [f64; 3], c: Option<[u8; 3]>) {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
            return;
        }
        self.xyz.push(p);
        if let Some(c) = c {
            if self.rgb.len() + 1 == self.xyz.len() {
                self.rgb.push(c);
            }
        }
    }
}

pub fn analyze(path: &Path, side: u32) -> Result<PointCloudInfo, String> {
    let started = Instant::now();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut sample = Sample::new();
    let mut info = match ext.as_str() {
        "las" | "laz" => las_info(path, &mut sample)?,
        "e57" => e57_info(path, &mut sample)?,
        "ply" => ply_info(path, &mut sample)?,
        _ => text_info(path, &ext, &mut sample)?,
    };
    info.sampled = sample.xyz.len();
    if info.bounds.is_none() {
        info.bounds = bounds_of(&sample.xyz);
    }
    let (w, h, png) = top_view(&sample, side.clamp(64, 2048))?;
    info.width = w;
    info.height = h;
    info.png = png;
    info.ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(info)
}

fn bounds_of(xyz: &[[f64; 3]]) -> Option<[f64; 6]> {
    let mut b = [f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for p in xyz {
        for i in 0..3 {
            b[i] = b[i].min(p[i]);
            b[i + 3] = b[i + 3].max(p[i]);
        }
    }
    b[0].is_finite().then_some(b)
}

// ---------------------------------------------------------------- LAS / LAZ

/// LAS/LAZ: Notbremse – so lange höchstens lesen. Die Menge steht vorher fest (unten), die Zeit folgt daraus; nur
/// eine sehr langsame Platte oder ein sehr langsamer Rechner erreicht die Bremse (Rückmeldung 04.12.2026)
const LAS_BUDGET: Duration = Duration::from_secs(8);
/// So viele Punkte behält die Stichprobe höchstens (gelesen wird mehr, behalten jeder n-te je Stück)
const LAS_KEEP: u64 = 1_500_000;
/// LAZ: aus jedem Chunk mindestens so viele Punkte ab seinem Anfang (mehr als eine Scanlinie). Der Sprung an einen
/// Chunk-Anfang kostet mit dem Neuanlegen der Entpacker-Modelle ~1–2 ms, 4096 Punkte danach ~1,5 ms (gemessen
/// 04.12.2026, PC, PDRF 2)
const LAZ_PER_CHUNK: u64 = 4096;
/// LAZ 1.4 in Schichten (PDRF 6–10): höchstens so viele Bytes Chunks je Vorschau (laut Chunk-Tabelle, alle Schichten)
const LAZ_LAYER_BYTES: u64 = 250_000_000;
/// LAZ: insgesamt mindestens so viele Punkte entpacken (wenige große Chunks: mehr je Chunk, bis ganz)
const LAZ_TOTAL: u64 = 4_000_000;
/// LAS: so viele Fenster über alle Punkte
const LAS_WINDOWS: u64 = 32_768;

/// Lage der Felder im Punktdatensatz (LAS 1.0–1.4)
#[derive(Clone, Copy)]
struct Layout {
    record: usize,
    class_at: usize,
    class_mask: u8,
    rgb_at: Option<usize>,
    scale: [f64; 3],
    offset: [f64; 3],
}

impl Layout {
    fn new(pdrf: u8, record: usize, t: &las::Vector<las::Transform>) -> Result<Self, String> {
        let extended = pdrf >= 6;
        let rgb_at = match pdrf {
            2 => Some(20),
            3 | 5 => Some(28),
            7 | 8 | 10 => Some(30),
            _ => None,
        };
        let need = rgb_at.map_or(if extended { 30 } else { 20 }, |o| o + 6);
        if record < need {
            return Err(format!("LAS: Punktdatensatz {record} B zu kurz für Format {pdrf}"));
        }
        Ok(Self {
            record,
            class_at: if extended { 16 } else { 15 },
            class_mask: if extended { 0xFF } else { 0x1F },
            rgb_at,
            scale: [t.x.scale, t.y.scale, t.z.scale],
            offset: [t.x.offset, t.y.offset, t.z.offset],
        })
    }
}

/// Gelesene Punkte eines Arbeitsfadens
#[derive(Default)]
struct Part {
    xyz: Vec<[f64; 3]>,
    rgb: Vec<[u16; 3]>,
    classes: Vec<u64>,
}

impl Part {
    fn take(&mut self, l: &Layout, buf: &[u8], keep_step: usize) {
        if self.classes.is_empty() {
            self.classes = vec![0; 256];
        }
        let i32_at = |r: &[u8], o: usize| f64::from(i32::from_le_bytes([r[o], r[o + 1], r[o + 2], r[o + 3]]));
        let u16_at = |r: &[u8], o: usize| u16::from_le_bytes([r[o], r[o + 1]]);
        for r in buf.chunks_exact(l.record).step_by(keep_step.max(1)) {
            let p = [i32_at(r, 0) * l.scale[0] + l.offset[0], i32_at(r, 4) * l.scale[1] + l.offset[1], i32_at(r, 8) * l.scale[2] + l.offset[2]];
            if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
                continue;
            }
            self.classes[usize::from(r[l.class_at] & l.class_mask)] += 1;
            self.xyz.push(p);
            if let Some(o) = l.rgb_at {
                self.rgb.push([u16_at(r, o), u16_at(r, o + 2), u16_at(r, o + 4)]);
            }
        }
    }
}

/// Reihenfolge mit umgekehrten Bits (0, n/2, n/4, 3n/4, …): bricht das Lesen am Zeitbudget ab, ist das Gelesene
/// trotzdem gleichmäßig über die Datei verteilt
fn spread_order(n: usize) -> Vec<usize> {
    if n <= 1 {
        return (0..n).collect();
    }
    let bits = usize::BITS - (n - 1).leading_zeros();
    (0..1usize << bits).map(|i| i.reverse_bits() >> (usize::BITS - bits)).filter(|&i| i < n).collect()
}

/// LAZ-Chunk: erster Punkt, Anzahl laut Tabelle (laz rechnet damit), tatsächliche Anzahl
type Chunk = (u64, u64, u64);
/// LAZ-Lesen: VLR und Chunks; `None` = unkomprimiert
type LazParts<'a> = Option<(&'a laz::LazVlr, &'a [Chunk])>;

/// Lesestelle eines Arbeitsfadens: unkomprimiert direkt aus der Datei, LAZ über den Entpacker (springt an
/// Chunk-Anfänge)
enum Source<'a> {
    Las { file: File, data: u64, record: u64 },
    Laz(laz::LasZipDecompressor<'a, BufReader<File>>, &'a [Chunk]),
}

impl<'a> Source<'a> {
    fn open(path: &Path, data: u64, record: u64, laz: LazParts<'a>) -> Result<Self, String> {
        let mut file = File::open(path).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(data)).map_err(|e| e.to_string())?;
        Ok(match laz {
            // gepuffert: der Entpacker liest Byte für Byte (ungepuffert ein Systemaufruf je Byte). Nur die Felder der
            // Draufsicht: bei LAZ 1.4 (PDRF 6–10, Schichten) springt laz über die übrigen Schichten (Intensität, Flags,
            // Scanwinkel, Nutzer, Streifen, GPS-Zeit, NIR, Wellenform, Zusatzbytes), statt sie zu lesen (#315);
            // ohne Schichten (PDRF 0–5) ändert die Auswahl nichts
            Some((vlr, chunks)) => {
                use laz::DecompressionSelection as Sel;
                let felder = Sel(Sel::XY_RETURNS_CHANNEL | Sel::Z | Sel::CLASSIFICATION | Sel::RGB);
                Source::Laz(laz::LasZipDecompressor::selective(BufReader::with_capacity(32 * 1024, file), vlr.clone(), felder).map_err(|e| e.to_string())?, chunks)
            }
            None => Source::Las { file, data, record },
        })
    }
    /// `out.len() / Satzlänge` Punkte ab `start`; bei LAZ nie über ein Chunk-Ende hinaus (Aufrufer)
    fn read(&mut self, start: u64, out: &mut [u8]) -> bool {
        match self {
            Source::Las { file, data, record } => file.seek(SeekFrom::Start(*data + start * *record)).is_ok() && file.read_exact(out).is_ok(),
            Source::Laz(d, chunks) => {
                // laz springt an den Anfang des Chunks und überspringt `Punkt % Anzahl laut Tabelle` Punkte – bei
                // Chunks verschiedener Größe (COPC, variable Chunks) ist das nicht der Abstand zum Chunk-Anfang.
                // Darum den Punkt so wählen, dass der Rest genau der gewünschte Abstand ist (bleibt im Chunk).
                let c = chunks.partition_point(|ch| ch.0 + ch.2 <= start);
                let Some(&(s, count, _)) = chunks.get(c) else { return false };
                let offset = start - s;
                let seek = s + (offset + count - s % count) % count;
                d.seek(seek).is_ok() && d.decompress_many(out).is_ok()
            }
        }
    }
}

/// Ein Durchgang: Stücke `(erster Punkt, Anzahl)` in gestreuter Reihenfolge, auf mehreren Fäden, bis `deadline`.
/// Liefert die gelesenen Teile und wie viele Stücke drankamen.
fn las_pass(path: &Path, data: u64, l: &Layout, laz: LazParts<'_>, pieces: &[(u64, u64)], keep_step: usize, deadline: Instant) -> (Vec<Part>, usize) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let order = spread_order(pieces.len());
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map_or(2, std::num::NonZero::get).clamp(1, 8).min(pieces.len().max(1));
    let parts = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let mut part = Part::default();
                    let Ok(mut src) = Source::open(path, data, l.record as u64, laz) else { return part };
                    let mut buf = Vec::new();
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some(&k) = order.get(i) else { break };
                        if Instant::now() > deadline {
                            break;
                        }
                        let (start, n) = pieces[k];
                        done.fetch_add(1, Ordering::Relaxed);
                        if n == 0 {
                            continue;
                        }
                        buf.resize(usize::try_from(n).unwrap_or(0) * l.record, 0);
                        if src.read(start, &mut buf) {
                            part.take(l, &buf, keep_step);
                        }
                    }
                    part
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect::<Vec<_>>()
    });
    (parts, done.into_inner())
}

/// Welche LAZ-Chunks die Vorschau liest. Ohne Schichten (PDRF 0–5) alle: laz liest dort nur die Bytes der
/// entpackten Punkte. In Schichten (LAZ 1.4, PDRF 6–10) liest laz jede verlangte Schicht eines Chunks ganz, auch für
/// wenige Punkte – darum nur so viele Chunks, wie in `limit` Bytes passen, gleichmäßig über die Datei (#315). Die
/// Menge steht damit vorher fest; das Bild großer Dateien wird gröber, bleibt aber geschlossen (wie bei der Notbremse).
fn laz_chunks_to_visit(n: usize, layered: bool, bytes: u64, limit: u64) -> Vec<usize> {
    let m = if layered && n > 0 && bytes > limit { usize::try_from(u128::from(n as u64) * u128::from(limit) / u128::from(bytes)).unwrap_or(n).clamp(1, n) } else { n };
    (0..m).map(|i| i * n / m).collect()
}

fn las_info(path: &Path, sample: &mut Sample) -> Result<PointCloudInfo, String> {
    las_info_in(path, sample, LAS_BUDGET, u64::MAX, LAZ_LAYER_BYTES)
}

/// wie `las_info`, mit eigener Notbremse, höchstens `per_chunk` Punkten je LAZ-Chunk und eigener Grenze
/// `layer_bytes` für LAZ in Schichten (Tests)
fn las_info_in(path: &Path, sample: &mut Sample, budget: Duration, per_chunk: u64, layer_bytes: u64) -> Result<PointCloudInfo, String> {
    let header = las::Reader::from_path(path).map_err(|e| e.to_string())?.header().clone();
    let total = header.number_of_points();
    let format = header.point_format();
    let compressed = format.is_compressed;
    let mut attributes = vec!["intensity".to_string(), "classification".to_string()];
    if format.has_color {
        attributes.push("rgb".into());
    }
    if format.has_gps_time {
        attributes.push("gps_time".into());
    }
    let crs = las_crs(&header);
    let b = header.bounds();
    let pdrf = format.to_u8().unwrap_or(0);
    // Lage der Punkte und Satzlänge aus dem Kopf der Datei selbst (Versatz 96 bzw. 105)
    let mut head = [0u8; 107];
    File::open(path).and_then(|mut f| f.read_exact(&mut head)).map_err(|e| e.to_string())?;
    let data = u64::from(u32::from_le_bytes([head[96], head[97], head[98], head[99]]));
    let record = usize::from(u16::from_le_bytes([head[105], head[106]]));
    let l = Layout::new(pdrf, record, header.transforms())?;
    let deadline = Instant::now() + budget;
    let mut parts = Vec::new();
    let partial = if compressed {
        // aus jedem Chunk ein Stück – Punktwolken liegen in Scan- bzw. Flugreihenfolge, wenige lange Stücke wären
        // Streifen
        let vlr = header.laz_vlr().map_err(|e| e.to_string())?;
        let mut f = File::open(path).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(data)).map_err(|e| e.to_string())?;
        let table = laz::laszip::ChunkTable::read_from(&mut f, &vlr).map_err(|e| e.to_string())?;
        // je Chunk: erster Punkt, Anzahl laut Tabelle (laz rechnet damit), tatsächliche Anzahl
        let mut chunks: Vec<Chunk> = Vec::with_capacity(table.len());
        let mut bytes = 0u64;
        let mut start = 0u64;
        for e in table.as_ref() {
            if start >= total {
                break;
            }
            let n = e.point_count.min(total - start);
            chunks.push((start, e.point_count.max(1), n));
            bytes += e.byte_count;
            start += n;
        }
        // feste Menge: aus jedem besuchten Chunk dieselbe Zahl Punkte ab seinem Anfang (gestreute Reihenfolge, falls
        // die Notbremse greift)
        let visit = laz_chunks_to_visit(chunks.len(), pdrf >= 6, bytes, layer_bytes);
        let per = LAZ_PER_CHUNK.max(LAZ_TOTAL / visit.len().max(1) as u64).min(per_chunk);
        let pieces: Vec<(u64, u64)> = visit.iter().map(|&i| (chunks[i].0, per.min(chunks[i].2))).collect();
        let wanted: u64 = pieces.iter().map(|p| p.1).sum();
        let keep = usize::try_from(wanted.div_ceil(LAS_KEEP)).unwrap_or(1).max(1);
        let (p, visited) = las_pass(path, data, &l, Some((&vlr, &chunks)), &pieces, keep, deadline);
        parts.extend(p);
        visited * 8 < pieces.len()
    } else {
        // viele kurze Fenster mit Schrittweite über alle Punkte
        let windows = LAS_WINDOWS.min(total.max(1));
        let per = (LAS_KEEP / windows).max(1).min(total / windows.max(1)).max(1);
        let pieces: Vec<(u64, u64)> = (0..windows).map(|i| (total * i / windows, per.min(total - total * i / windows))).collect();
        let (p, done) = las_pass(path, data, &l, None, &pieces, 1, deadline);
        parts.extend(p);
        done * 8 < pieces.len()
    };
    // Farben: 16 bit (Standard) oder 0–255 in 16 bit (manche Programme)
    let wide = parts.iter().flat_map(|p| p.rgb.iter()).any(|c| c.iter().any(|&v| v > 255));
    let mut classes = [0u64; 256];
    for p in parts {
        for (c, n) in p.classes.iter().enumerate() {
            classes[c] += n;
        }
        let has_rgb = p.rgb.len() == p.xyz.len();
        for (i, xyz) in p.xyz.into_iter().enumerate() {
            let c = has_rgb.then(|| {
                let c = p.rgb[i];
                if wide { [(c[0] >> 8) as u8, (c[1] >> 8) as u8, (c[2] >> 8) as u8] } else { [c[0] as u8, c[1] as u8, c[2] as u8] }
            });
            sample.push(xyz, c);
        }
    }
    Ok(PointCloudInfo {
        format: if compressed { "LAZ".into() } else { "LAS".into() },
        version: Some(format!("{}.{} · PDRF {}", header.version().major, header.version().minor, pdrf)),
        points: total,
        bounds: Some([b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z]),
        crs,
        attributes,
        classes: classes.iter().enumerate().filter(|(_, n)| **n > 0).map(|(c, n)| (u8::try_from(c).unwrap_or(0), *n)).collect(),
        partial,
        ..Default::default()
    })
}

fn las_crs(header: &las::Header) -> Option<String> {
    if let Some(wkt) = header.get_wkt_crs_bytes() {
        let text = String::from_utf8_lossy(wkt);
        // Name aus PROJCS["…"/PROJCRS["…"
        if let Some(start) = text.find("[\"") {
            let rest = &text[start + 2..];
            if let Some(end) = rest.find('"') {
                return Some(rest[..end].to_string());
            }
        }
        return Some(text.chars().take(80).collect());
    }
    let geo = header.get_geotiff_crs().ok().flatten()?;
    let code = geo.get_projected_crs_geo_key_value().or_else(|| geo.get_geodetic_crs_geo_key_value())?;
    (code > 0 && code != 32767).then(|| format!("EPSG:{code}"))
}

// ---------------------------------------------------------------- E57

fn e57_info(path: &Path, sample: &mut Sample) -> Result<PointCloudInfo, String> {
    let mut reader = e57::E57Reader::from_file(path).map_err(|e| e.to_string())?;
    let clouds = reader.pointclouds();
    let total: u64 = clouds.iter().map(|c| c.records).sum();
    let mut bounds: Option<[f64; 6]> = None;
    let has_color = clouds.iter().any(e57::PointCloud::has_color);
    let has_intensity = clouds.iter().any(e57::PointCloud::has_intensity);
    let started = Instant::now();
    let mut partial = false;
    // je Scan gleich viel, mit Schrittweite über die Punkte
    let per_cloud = (SAMPLE / clouds.len().max(1)).max(1);
    for pc in &clouds {
        if started.elapsed() > BUDGET {
            partial = true;
            break;
        }
        let step = usize::try_from(pc.records / per_cloud as u64).unwrap_or(usize::MAX).max(1);
        let mut it = reader.pointcloud_simple(pc).map_err(|e| e.to_string())?;
        it.apply_pose(true);
        for (i, p) in it.enumerate() {
            if i % step != 0 {
                continue;
            }
            if i % (step * 4096) == 0 && started.elapsed() > BUDGET {
                partial = true;
                break;
            }
            let Ok(p) = p else { continue };
            if let e57::CartesianCoordinate::Valid { x, y, z } = p.cartesian {
                let c = p.color.map(|c| [(c.red * 255.0) as u8, (c.green * 255.0) as u8, (c.blue * 255.0) as u8]);
                sample.push([x, y, z], c);
            }
        }
    }
    if partial {
        bounds = None;
    } else if let Some(b) = bounds_of(&sample.xyz) {
        bounds = Some(b);
    }
    let mut attributes = Vec::new();
    if has_intensity {
        attributes.push("intensity".into());
    }
    if has_color {
        attributes.push("rgb".into());
    }
    Ok(PointCloudInfo {
        format: "E57".into(),
        version: Some(format!("{}.{}", reader.header().major, reader.header().minor)),
        points: total,
        bounds,
        crs: reader.coordinate_metadata().filter(|s| !s.trim().is_empty()).map(|s| s.chars().take(80).collect()),
        attributes,
        scans: Some(clouds.len()),
        partial,
        ..Default::default()
    })
}

// ---------------------------------------------------------------- PLY

fn ply_info(path: &Path, sample: &mut Sample) -> Result<PointCloudInfo, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut reader = BufReader::new(file);
    let mut header_len = 0u64;
    let mut format = String::new();
    let mut vertices = 0u64;
    let mut props: Vec<(String, String)> = Vec::new();
    let mut in_vertex = false;
    let mut first_element = true;
    let mut vertex_first = true;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("PLY: Kopf ohne end_header".into());
        }
        header_len += n as u64;
        let parts: Vec<&str> = line.split_whitespace().collect();
        match parts.as_slice() {
            ["format", f, ..] => format = (*f).to_string(),
            ["element", "vertex", count] => {
                vertices = count.parse().unwrap_or(0);
                in_vertex = true;
                vertex_first = first_element;
                first_element = false;
            }
            ["element", ..] => {
                in_vertex = false;
                first_element = false;
            }
            ["property", "list", ..] if in_vertex => return Err("PLY: Listen in Punkten nicht unterstützt".into()),
            ["property", ty, name] if in_vertex => props.push(((*ty).to_string(), (*name).to_string())),
            ["end_header"] => break,
            _ => {}
        }
        if header_len > 65536 {
            return Err("PLY: Kopf zu lang".into());
        }
    }
    let index = |n: &str| props.iter().position(|(_, p)| p == n);
    let (ix, iy, iz) = (index("x").ok_or("PLY: x fehlt")?, index("y").ok_or("PLY: y fehlt")?, index("z").ok_or("PLY: z fehlt")?);
    let rgb = (index("red"), index("green"), index("blue"));
    let mut partial = false;
    if format == "ascii" {
        let started = Instant::now();
        let step = (vertices / SAMPLE as u64).max(1);
        for (i, line) in reader.lines().enumerate().take(usize::try_from(vertices).unwrap_or(usize::MAX)) {
            if !(i as u64).is_multiple_of(step) {
                continue;
            }
            if started.elapsed() > BUDGET {
                partial = true;
                break;
            }
            let Ok(line) = line else { break };
            let v: Vec<f64> = line.split_whitespace().filter_map(|s| s.parse().ok()).collect();
            if v.len() < props.len() {
                continue;
            }
            let c = match rgb {
                (Some(r), Some(g), Some(b)) => Some([v[r] as u8, v[g] as u8, v[b] as u8]),
                _ => None,
            };
            sample.push([v[ix], v[iy], v[iz]], c);
        }
    } else if vertex_first {
        let little = format == "binary_little_endian";
        let sizes: Vec<usize> = props.iter().map(|(t, _)| ply_size(t)).collect();
        if sizes.contains(&0) {
            return Err("PLY: unbekannter Typ".into());
        }
        let stride: usize = sizes.iter().sum();
        let offsets: Vec<usize> = sizes.iter().scan(0, |acc, s| {
            let o = *acc;
            *acc += s;
            Some(o)
        }).collect();
        let mut file = reader.into_inner();
        // wie LAS: Blöcke aufeinanderfolgender Punkte an gleichmäßig verteilten Stellen
        let blocks = if vertices <= SAMPLE as u64 { 1 } else { BLOCKS };
        let per_block = if blocks == 1 { vertices } else { SAMPLE as u64 / BLOCKS };
        let chunk = 2048usize;
        let mut buf = vec![0u8; stride * chunk];
        'blocks: for bi in 0..blocks {
            let first = vertices * bi / blocks;
            let end = (first + per_block).min(vertices);
            let mut i = first;
            while i < end {
                let pos = header_len + i * stride as u64;
                if pos >= size || file.seek(SeekFrom::Start(pos)).is_err() {
                    break 'blocks;
                }
                let count = usize::try_from((end - i).min(chunk as u64)).unwrap_or(chunk);
                if file.read_exact(&mut buf[..count * stride]).is_err() {
                    break 'blocks;
                }
                for k in 0..count {
                    let rec = &buf[k * stride..(k + 1) * stride];
                    let val = |p: usize| ply_value(&props[p].0, &rec[offsets[p]..offsets[p] + sizes[p]], little);
                    let c = match rgb {
                        (Some(r), Some(g), Some(b)) => Some([val(r) as u8, val(g) as u8, val(b) as u8]),
                        _ => None,
                    };
                    sample.push([val(ix), val(iy), val(iz)], c);
                }
                i += count as u64;
            }
        }
    }
    Ok(PointCloudInfo {
        format: "PLY".into(),
        version: Some(format),
        points: vertices,
        attributes: props.iter().map(|(_, n)| n.clone()).filter(|n| !["x", "y", "z"].contains(&n.as_str())).collect(),
        partial,
        ..Default::default()
    })
}

fn ply_size(t: &str) -> usize {
    match t {
        "char" | "uchar" | "int8" | "uint8" => 1,
        "short" | "ushort" | "int16" | "uint16" => 2,
        "int" | "uint" | "float" | "int32" | "uint32" | "float32" => 4,
        "double" | "float64" => 8,
        _ => 0,
    }
}

fn ply_value(t: &str, b: &[u8], little: bool) -> f64 {
    macro_rules! num {
        ($ty:ty, $n:expr) => {{
            let mut a = [0u8; $n];
            a.copy_from_slice(&b[..$n]);
            f64::from(if little { <$ty>::from_le_bytes(a) } else { <$ty>::from_be_bytes(a) })
        }};
    }
    match t {
        "char" | "int8" => f64::from(b[0] as i8),
        "uchar" | "uint8" => f64::from(b[0]),
        "short" | "int16" => num!(i16, 2),
        "ushort" | "uint16" => num!(u16, 2),
        "int" | "int32" => num!(i32, 4),
        "uint" | "uint32" => num!(u32, 4),
        "float" | "float32" => num!(f32, 4),
        "double" | "float64" => num!(f64, 8),
        _ => 0.0,
    }
}

// ---------------------------------------------------------------- XYZ / PTS / PTX / TXT

fn text_info(path: &Path, ext: &str, sample: &mut Sample) -> Result<PointCloudInfo, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let window: u64 = 256 * 1024;
    let blocks = if size <= window * BLOCKS { 1 } else { BLOCKS };
    let per_block = SAMPLE / usize::try_from(blocks).unwrap_or(1);
    let mut lines_seen = 0u64;
    let mut bytes_seen = 0u64;
    let mut buf = vec![0u8; usize::try_from(window.min(size)).unwrap_or(0).max(1)];
    let mut header_count: Option<u64> = None;
    let mut scans = 0usize;
    for i in 0..blocks {
        let start = if blocks == 1 { 0 } else { size * i / blocks };
        file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        let n = if blocks == 1 { usize::try_from(size).unwrap_or(0) } else { buf.len() };
        if blocks == 1 {
            buf = vec![0u8; n];
        }
        let got = read_up_to(&mut file, &mut buf[..n]);
        let text = String::from_utf8_lossy(&buf[..got]);
        let mut lines = text.lines();
        if start > 0 {
            lines.next(); // angeschnittene Zeile
        }
        let mut taken = 0;
        for line in lines {
            lines_seen += 1;
            bytes_seen += line.len() as u64 + 1;
            let v: Vec<f64> = line.split(|c: char| c.is_whitespace() || c == ',' || c == ';').filter(|s| !s.is_empty()).filter_map(|s| s.parse().ok()).collect();
            if start == 0 && lines_seen == 1 && v.len() == 1 {
                header_count = Some(v[0] as u64); // PTS: Anzahl in der ersten Zeile; PTX: Spalten
                continue;
            }
            if ext == "ptx" && (v.len() == 1 || v.len() == 3 && line.split_whitespace().count() == 3 && taken == 0) {
                if v.len() == 1 {
                    scans += 1;
                }
                continue;
            }
            if v.len() < 3 || taken >= per_block {
                continue;
            }
            let c = if v.len() >= 7 { Some([v[4] as u8, v[5] as u8, v[6] as u8]) } else if v.len() == 6 { Some([v[3] as u8, v[4] as u8, v[5] as u8]) } else { None };
            sample.push([v[0], v[1], v[2]], c);
            taken += 1;
        }
    }
    // PTS nennt die Anzahl in der ersten Zeile; sonst aus Bytes je Zeile hochgerechnet
    let exact = if ext == "pts" { header_count } else { None };
    let estimated = exact.is_none();
    let points = exact.unwrap_or_else(|| (size * lines_seen).checked_div(bytes_seen).unwrap_or(0));
    Ok(PointCloudInfo {
        format: ext.to_ascii_uppercase(),
        points,
        estimated,
        scans: (ext == "ptx").then_some(scans / 2),
        ..Default::default()
    })
}

fn read_up_to(file: &mut File, buf: &mut [u8]) -> usize {
    let mut got = 0;
    while got < buf.len() {
        match file.read(&mut buf[got..]) {
            Ok(0) | Err(_) => break,
            Ok(n) => got += n,
        }
    }
    got
}

// ---------------------------------------------------------------- Draufsicht

/// Höhenfarben wie im Viewer (blau → grün → gelb → braun → weiß)
fn ramp(t: f64) -> [u8; 3] {
    const STOPS: [(f64, [f64; 3]); 6] = [
        (0.0, [44.0, 123.0, 182.0]),
        (0.25, [0.0, 166.0, 140.0]),
        (0.5, [166.0, 217.0, 106.0]),
        (0.7, [253.0, 174.0, 97.0]),
        (0.88, [166.0, 97.0, 26.0]),
        (1.0, [245.0, 245.0, 245.0]),
    ];
    let t = t.clamp(0.0, 1.0);
    for w in STOPS.windows(2) {
        let (t0, c0) = w[0];
        let (t1, c1) = w[1];
        if t <= t1 {
            let f = (t - t0) / (t1 - t0);
            return [(c0[0] + (c1[0] - c0[0]) * f) as u8, (c0[1] + (c1[1] - c0[1]) * f) as u8, (c0[2] + (c1[2] - c0[2]) * f) as u8];
        }
    }
    [245, 245, 245]
}

/// Höchstens so viele Zellen der feinsten Stufe zur nächsten belegten Zelle (je Seite) gilt eine leere Zelle als
/// Loch in der Wolke; auf gröberen Stufen entsprechend weniger Zellen (gleicher Abstand in Metern)
const LOCH: usize = 24;

/// Draufsicht als geschlossenes, schattiertes Raster (Rückmeldung 04.12.2026: lieber weniger Punkte, dafür besser
/// erkennbar). Je Zelle der höchste Punkt (Dach vor Boden); die Zellgröße ist so grob, dass fast jede Zelle der
/// belegten Fläche Punkte hat; übrige Lücken füllen gröbere Stufen; Schummerung (Licht von Nordwesten) zeigt Kanten.
/// Mit RGB: Farbe mit leichter Schummerung, sonst Höhenfarben mit kräftiger.
fn top_view(sample: &Sample, side: u32) -> Result<(u32, u32, String), String> {
    let pts = &sample.xyz;
    if pts.is_empty() {
        return Ok((0, 0, String::new()));
    }
    // Ausreißer (Vögel, Spiegelungen) fallen weg
    let quant = |axis: usize, f: f64| {
        let mut v: Vec<f64> = pts.iter().step_by((pts.len() / 50_000).max(1)).map(|p| p[axis]).collect();
        v.sort_by(f64::total_cmp);
        v[((v.len() - 1) as f64 * f) as usize]
    };
    let (x0, x1, y0, y1) = (quant(0, 0.001), quant(0, 0.999), quant(1, 0.001), quant(1, 0.999));
    let (z0, z1) = (quant(2, 0.005), quant(2, 0.995));
    let ztop = z1 + (z1 - z0).max(1.0) * 0.1;
    let w_m = (x1 - x0).max(1e-6);
    let h_m = (y1 - y0).max(1e-6);
    let has_rgb = sample.rgb.len() == pts.len();

    // feinste Stufe: höchstens `side`, so dass im Mittel mindestens ~2 Punkte je Zelle kommen könnten
    let fine = (side as usize).clamp(16, 2048).min(((pts.len() as f64 / 2.0).sqrt() * (w_m.max(h_m) / w_m.min(h_m)).sqrt()) as usize).max(16);
    let dims = |n: usize| if w_m >= h_m { (n, ((n as f64 * h_m / w_m).round() as usize).max(1)) } else { (((n as f64 * w_m / h_m).round() as usize).max(1), n) };
    // Stufen von fein nach grob (je halbe Kantenlänge) bis etwa 16 px
    let mut sizes = vec![fine];
    while *sizes.last().unwrap_or(&16) > 24 {
        let n = sizes.last().copied().unwrap_or(16) / 2;
        sizes.push(n);
    }
    let grids: Vec<Grid> = sizes.iter().map(|&n| Grid::build(pts, &sample.rgb, has_rgb, dims(n), (x0, y0, w_m, h_m), ztop)).collect();
    // Fläche der Wolke je Stufe ohne Bezug auf gröbere Stufen (deren Zellen ragen über Kanten, z. B. die
    // Innenecke einer L-Form): belegte Zellen und Löcher – leer, aber links und rechts bzw. oben und unten innerhalb
    // von LOCH Zellen belegt; der Bildrand zählt als belegt (#313)
    let area = |g: &Grid| g.area((LOCH * g.w.max(g.h) / fine.max(1)).max(1));
    let occupied = |g: &Grid| g.z.iter().filter(|z| z.is_finite()).count();
    let flaeche_grob = {
        let c = grids.last().ok_or("Raster fehlt")?;
        area(c).iter().filter(|a| a.0).count() as f64 / (c.w * c.h) as f64
    };
    // feinste Stufe, in der (1) höchstens 3 % der Fläche Löcher sind, die das Füllen nicht erreicht (kein Punkt
    // innerhalb drei Zellen), und (2) die Fläche nicht viel kleiner ist als auf der gröbsten Stufe (sonst wären die
    // Lücken breiter als LOCH und blieben Streifen)
    let pick = grids
        .iter()
        .position(|g| {
            let a = area(g);
            let flaeche = a.iter().filter(|c| c.0).count();
            let fern = a.iter().filter(|c| c.0 && !c.1).count();
            flaeche > 0 && fern as f64 <= flaeche as f64 * 0.03 && flaeche as f64 / (g.w * g.h) as f64 >= flaeche_grob * 0.85 && occupied(g) > 0
        })
        .unwrap_or(grids.len() - 1);
    let mut g = grids[pick].clone();
    let mut mask: Vec<bool> = area(&g).iter().map(|c| c.0).collect();
    // dazu, was gröbere Stufen (bis vier gröber) innen belegen: Zelle belegt und alle acht Nachbarn auch (Bildrand
    // zählt als belegt) – schließt breite Kerben am Rand (Strahlen der Standpunkte laufen auseinander), lässt aber
    // jede Außenfläche leer: Zellen an der Kante der Wolke haben einen leeren Nachbarn, an einer Innenecke den
    // diagonalen (#313)
    for c in grids.iter().skip(pick + 1).take(4) {
        let occ = |x: isize, y: isize| x < 0 || y < 0 || x >= c.w as isize || y >= c.h as isize || c.z[y as usize * c.w + x as usize].is_finite();
        for (k, m) in mask.iter_mut().enumerate() {
            if *m {
                continue;
            }
            let (x, y) = (((k % g.w) * c.w / g.w).min(c.w - 1) as isize, ((k / g.w) * c.h / g.h).min(c.h - 1) as isize);
            *m = (-1..=1).all(|dy| (-1..=1).all(|dx| occ(x + dx, y + dy)));
        }
    }
    // Lücken: Mittel der belegten Nachbarn, Ring für Ring; was übrig bleibt, aus den gröberen Stufen (von grob nach
    // fein ergänzt – nur die nächstgröbere ließ am Rand Löcher), zuletzt aus jedem belegten Nachbarn: in der Fläche
    // bleibt keine Zelle leer, nichts erscheint schwarz bzw. durchsichtig (#313)
    let mut pyramid = grids[grids.len() - 1].clone();
    for l in (pick + 1..grids.len() - 1).rev() {
        let mut finer = grids[l].clone();
        finer.take_from(&pyramid, None);
        pyramid = finer;
    }
    g.fill(&mask, &pyramid);
    g.close(&mask);

    // Schummerung (Horn), Licht aus Nordwest 45°; Zellgröße in Metern
    let cell = w_m / g.w as f64;
    let (zen, az) = (45f64.to_radians(), 315f64.to_radians());
    let flat = zen.cos();
    // Höhen für die Schummerung leicht geglättet (3 × 3): sonst zeichnet sie Scanlinien und Messrauschen als feine
    // Streifen; Farben und Gebäudekanten bleiben (Kanten verlieren nur eine Zelle Schärfe)
    let zs: Vec<f64> = (0..g.w * g.h)
        .map(|k| {
            let (x, y) = ((k % g.w) as isize, (k / g.w) as isize);
            let (mut sum, mut n) = (0.0, 0.0);
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let (nx, ny) = (x + dx, y + dy);
                    if nx >= 0 && ny >= 0 && nx < g.w as isize && ny < g.h as isize {
                        let v = g.z[ny as usize * g.w + nx as usize];
                        if v.is_finite() {
                            sum += v;
                            n += 1.0;
                        }
                    }
                }
            }
            if n > 0.0 { sum / n } else { f64::NEG_INFINITY }
        })
        .collect();
    let zat = |x: isize, y: isize, k: usize| {
        let (x, y) = (x.clamp(0, g.w as isize - 1) as usize, y.clamp(0, g.h as isize - 1) as usize);
        let v = zs[y * g.w + x];
        if v.is_finite() { v } else { zs[k] }
    };
    let mut rgb = vec![[0f32; 3]; g.w * g.h];
    let mut alpha = vec![0u8; g.w * g.h];
    for y in 0..g.h {
        for x in 0..g.w {
            let k = y * g.w + x;
            if !g.z[k].is_finite() || !mask[k] {
                continue;
            }
            let (xi, yi) = (x as isize, y as isize);
            let z = |dx: isize, dy: isize| zat(xi + dx, yi + dy, k);
            let dzdx = ((z(1, -1) + 2.0 * z(1, 0) + z(1, 1)) - (z(-1, -1) + 2.0 * z(-1, 0) + z(-1, 1))) / (8.0 * cell);
            // Bildzeilen laufen nach Süden: Norden ist −y im Bild
            let dzdy = ((z(-1, -1) + 2.0 * z(0, -1) + z(1, -1)) - (z(-1, 1) + 2.0 * z(0, 1) + z(1, 1))) / (8.0 * cell);
            let slope = (dzdx * dzdx + dzdy * dzdy).sqrt().atan();
            let aspect = dzdy.atan2(-dzdx);
            let shade = (zen.cos() * slope.cos() + zen.sin() * slope.sin() * (az - aspect).cos()).max(0.0);
            let rel = shade / flat - 1.0;
            let (base, f) = if has_rgb {
                (g.c[k], (1.0 + rel * 0.55).clamp(0.45, 1.35))
            } else {
                let c = ramp((g.z[k] - z0) / (z1 - z0).max(1e-9));
                ([f32::from(c[0]), f32::from(c[1]), f32::from(c[2])], (1.0 + rel * 0.9).clamp(0.3, 1.45))
            };
            rgb[k] = [base[0] * f as f32, base[1] * f as f32, base[2] * f as f32];
            alpha[k] = 255;
        }
    }
    // auf Anzeigegröße weich hochrechnen (bilinear), Rand der Fläche scharf
    let (w, h) = { let (a, b) = dims((side as usize).clamp(64, 2048).max(g.w.max(g.h))); (a, b) };
    let mut out = vec![0u8; w * h * 4];
    for oy in 0..h {
        let fy = ((oy as f64 + 0.5) * g.h as f64 / h as f64 - 0.5).clamp(0.0, (g.h - 1) as f64);
        let (y0i, ty) = (fy.floor() as usize, (fy - fy.floor()) as f32);
        let y1i = (y0i + 1).min(g.h - 1);
        for ox in 0..w {
            let fx = ((ox as f64 + 0.5) * g.w as f64 / w as f64 - 0.5).clamp(0.0, (g.w - 1) as f64);
            let (x0i, tx) = (fx.floor() as usize, (fx - fx.floor()) as f32);
            let x1i = (x0i + 1).min(g.w - 1);
            let near = (((oy as f64 + 0.5) * g.h as f64 / h as f64) as usize).min(g.h - 1) * g.w + (((ox as f64 + 0.5) * g.w as f64 / w as f64) as usize).min(g.w - 1);
            if alpha[near] == 0 {
                continue;
            }
            let mut acc = [0f32; 3];
            let mut wsum = 0f32;
            for (k, wt) in [(y0i * g.w + x0i, (1.0 - tx) * (1.0 - ty)), (y0i * g.w + x1i, tx * (1.0 - ty)), (y1i * g.w + x0i, (1.0 - tx) * ty), (y1i * g.w + x1i, tx * ty)] {
                if alpha[k] > 0 && wt > 0.0 {
                    for i in 0..3 {
                        acc[i] += rgb[k][i] * wt;
                    }
                    wsum += wt;
                }
            }
            if wsum < 1e-3 {
                // kein gewichteter Nachbar (Rand der Fläche): Farbe der Zelle selbst statt Schwarz
                acc = rgb[near];
                wsum = 1.0;
            }
            let o = (oy * w + ox) * 4;
            for i in 0..3 {
                out[o + i] = (acc[i] / wsum).clamp(0.0, 255.0) as u8;
            }
            out[o + 3] = 255;
        }
    }
    let (w, h) = (u32::try_from(w).unwrap_or(1), u32::try_from(h).unwrap_or(1));
    let mut png_bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_bytes, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&out).map_err(|e| e.to_string())?;
    }
    use base64::Engine as _;
    Ok((w, h, base64::engine::general_purpose::STANDARD.encode(png_bytes)))
}

/// Höhen- und Farbraster einer Stufe: je Zelle der höchste Punkt mit seiner Farbe (leer: −∞)
#[derive(Clone)]
struct Grid {
    w: usize,
    h: usize,
    z: Vec<f64>,
    c: Vec<[f32; 3]>,
}

impl Grid {
    fn build(pts: &[[f64; 3]], rgb: &[[u8; 3]], has_rgb: bool, (w, h): (usize, usize), (x0, y0, w_m, h_m): (f64, f64, f64, f64), ztop: f64) -> Self {
        let mut g = Self { w, h, z: vec![f64::NEG_INFINITY; w * h], c: vec![[0.0; 3]; w * h] };
        let sx = w as f64 / w_m;
        let sy = h as f64 / h_m;
        for (i, p) in pts.iter().enumerate() {
            if p[2] > ztop {
                continue;
            }
            let fx = (p[0] - x0) * sx;
            let fy = (p[1] - y0) * sy;
            if !(0.0..=w as f64).contains(&fx) || !(0.0..=h as f64).contains(&fy) {
                continue;
            }
            let cx = (fx as usize).min(w - 1);
            let cy = h - 1 - (fy as usize).min(h - 1);
            let k = cy * w + cx;
            if p[2] > g.z[k] {
                g.z[k] = p[2];
                if has_rgb {
                    let c = rgb[i];
                    g.c[k] = [f32::from(c[0]), f32::from(c[1]), f32::from(c[2])];
                }
            }
        }
        g
    }

    /// Leere Zellen innerhalb der Fläche: Mittel der belegten Nachbarn, wenige Ringe; dann aus der (gefüllten)
    /// gröberen Stufe
    fn fill(&mut self, mask: &[bool], coarser: &Grid) {
        for _ in 0..4 {
            let prev_z = self.z.clone();
            let prev_c = self.c.clone();
            let mut changed = false;
            for y in 0..self.h {
                for x in 0..self.w {
                    let k = y * self.w + x;
                    if prev_z[k].is_finite() || !mask[k] {
                        continue;
                    }
                    let (mut zs, mut cs, mut n) = (0.0, [0f32; 3], 0u32);
                    for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)] {
                        let (nx, ny) = (x as isize + dx, y as isize + dy);
                        if nx < 0 || ny < 0 || nx >= self.w as isize || ny >= self.h as isize {
                            continue;
                        }
                        let j = ny as usize * self.w + nx as usize;
                        if prev_z[j].is_finite() {
                            zs += prev_z[j];
                            for i in 0..3 {
                                cs[i] += prev_c[j][i];
                            }
                            n += 1;
                        }
                    }
                    if n >= 2 {
                        self.z[k] = zs / f64::from(n);
                        self.c[k] = cs.map(|v| v / n as f32);
                        changed = true;
                    }
                }
            }
            if !changed {
                break;
            }
        }
        self.take_from(coarser, Some(mask));
    }

    /// Je Zelle (gehört zur Fläche, Punkt höchstens drei Zellen entfernt): belegt, oder leer mit belegten Zellen
    /// auf zwei gegenüberliegenden Seiten innerhalb `loch` Zellen (Bildrand zählt als belegt)
    fn area(&self, loch: usize) -> Vec<(bool, bool)> {
        let (w, h) = (self.w, self.h);
        let occ = |x: usize, y: usize| self.z[y * w + x].is_finite();
        // Abstand zur nächsten belegten Zelle nach links/rechts/oben/unten (Rand: Abstand bis hinaus)
        let mut l = vec![0usize; w * h];
        let mut r = vec![0usize; w * h];
        let mut u = vec![0usize; w * h];
        let mut d = vec![0usize; w * h];
        for y in 0..h {
            let mut last = 0usize; // Abstand seit dem letzten belegten (Rand = 0 davor)
            for x in 0..w {
                last = if occ(x, y) { 0 } else { last + 1 };
                l[y * w + x] = last;
            }
            last = 0;
            for x in (0..w).rev() {
                last = if occ(x, y) { 0 } else { last + 1 };
                r[y * w + x] = last;
            }
        }
        for x in 0..w {
            let mut last = 0usize;
            for y in 0..h {
                last = if occ(x, y) { 0 } else { last + 1 };
                u[y * w + x] = last;
            }
            last = 0;
            for y in (0..h).rev() {
                last = if occ(x, y) { 0 } else { last + 1 };
                d[y * w + x] = last;
            }
        }
        (0..w * h)
            .map(|k| {
                if self.z[k].is_finite() {
                    return (true, true);
                }
                let loch_hier = (l[k] <= loch && r[k] <= loch) || (u[k] <= loch && d[k] <= loch);
                (loch_hier, l[k].min(r[k]).min(u[k]).min(d[k]) <= 3)
            })
            .collect()
    }

    /// Leere Zellen innerhalb `mask` aus belegten Nachbarn (einer genügt), bis keine mehr leer ist
    fn close(&mut self, mask: &[bool]) {
        for _ in 0..(self.w + self.h) {
            let prev_z = self.z.clone();
            let prev_c = self.c.clone();
            let mut offen = false;
            for y in 0..self.h {
                for x in 0..self.w {
                    let k = y * self.w + x;
                    if prev_z[k].is_finite() || !mask[k] {
                        continue;
                    }
                    let (mut zs, mut cs, mut n) = (0.0, [0f32; 3], 0u32);
                    for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                        let (nx, ny) = (x as isize + dx, y as isize + dy);
                        if nx < 0 || ny < 0 || nx >= self.w as isize || ny >= self.h as isize {
                            continue;
                        }
                        let j = ny as usize * self.w + nx as usize;
                        if prev_z[j].is_finite() {
                            zs += prev_z[j];
                            for i in 0..3 {
                                cs[i] += prev_c[j][i];
                            }
                            n += 1;
                        }
                    }
                    if n > 0 {
                        self.z[k] = zs / f64::from(n);
                        self.c[k] = cs.map(|v| v / n as f32);
                    } else {
                        offen = true;
                    }
                }
            }
            if !offen {
                break;
            }
        }
    }

    /// Leere Zellen (innerhalb `mask`, ohne: alle) aus der gröberen Stufe übernehmen
    fn take_from(&mut self, coarser: &Grid, mask: Option<&[bool]>) {
        for y in 0..self.h {
            for x in 0..self.w {
                let k = y * self.w + x;
                if self.z[k].is_finite() || mask.is_some_and(|m| !m[k]) {
                    continue;
                }
                let j = (y * coarser.h / self.h).min(coarser.h - 1) * coarser.w + (x * coarser.w / self.w).min(coarser.w - 1);
                if coarser.z[j].is_finite() {
                    self.z[k] = coarser.z[j];
                    self.c[k] = coarser.c[j];
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "points_probe.rs"]
mod probe;

#[cfg(test)]
mod tests {
    use super::*;

    /// Testdatei in einem eigenen Ordner, der beim Verlassen des Tests verschwindet – auch bei Fehlschlag (Drop beim
    /// Abwickeln). Vorher blieb `bergwork-preview-points-<pid>` je Lauf im Temp-Ordner liegen (bis zu Hunderte MB).
    struct TmpFile {
        dir: std::path::PathBuf,
        path: std::path::PathBuf,
    }

    impl std::ops::Deref for TmpFile {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.path
        }
    }

    impl AsRef<Path> for TmpFile {
        fn as_ref(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TmpFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn tmp(name: &str) -> TmpFile {
        let dir = std::env::temp_dir().join(format!("bergwork-preview-points-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        TmpFile { path: dir.join(name), dir }
    }

    #[test]
    fn reads_las_header_and_top_view() {
        let path = tmp("probe.las");
        let mut builder = las::Builder::from((1, 4));
        builder.point_format = las::point::Format::new(2).unwrap();
        // Landeskoordinaten brauchen einen Versatz (sonst passt x/0,001 nicht in i32)
        let t = |offset: f64| las::Transform { scale: 0.001, offset };
        builder.transforms = las::Vector { x: t(500_000.0), y: t(5_300_000.0), z: t(0.0) };
        let mut writer = las::Writer::from_path(&path, builder.into_header().unwrap()).unwrap();
        for i in 0..2000 {
            let f = f64::from(i);
            writer.write_point(las::Point { x: 500_000.0 + (f % 50.0), y: 5_300_000.0 + (f / 50.0), z: 480.0 + (f % 7.0), color: Some(las::Color::new(100, 200, 300)), ..Default::default() }).unwrap();
        }
        writer.close().unwrap();
        drop(writer);
        let info = analyze(&path, 256).unwrap();
        assert_eq!(info.format, "LAS");
        assert_eq!(info.points, 2000);
        assert_eq!(info.sampled, 2000);
        assert!(info.attributes.contains(&"rgb".to_string()));
        let b = info.bounds.unwrap();
        assert!((b[0] - 500_000.0).abs() < 0.01 && (b[4] - 5_300_039.98).abs() < 0.01, "{b:?}");
        assert!(info.width == 256 && info.height > 100 && !info.png.is_empty());
    }

    #[test]
    fn reads_text_points_and_pts_count() {
        let path = tmp("probe.pts");
        let mut text = String::from("3\n");
        text.push_str("1.0 2.0 3.0 10 255 0 0\n4.0 5.0 6.0 20 0 255 0\n7.0 8.0 9.0 30 0 0 255\n");
        std::fs::write(&path, text).unwrap();
        let info = analyze(&path, 64).unwrap();
        assert_eq!(info.points, 3);
        assert_eq!(info.sampled, 3);
        assert_eq!(info.bounds.unwrap(), [1.0, 2.0, 3.0, 7.0, 8.0, 9.0]);
    }

    #[test]
    fn reads_binary_ply() {
        let path = tmp("probe.ply");
        let mut bytes = b"ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n".to_vec();
        for i in 0..3u8 {
            for v in [f32::from(i), f32::from(i) * 2.0, 1.0] {
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            bytes.extend_from_slice(&[i, 0, 0]);
        }
        std::fs::write(&path, bytes).unwrap();
        let info = analyze(&path, 64).unwrap();
        assert_eq!(info.points, 3);
        assert_eq!(info.sampled, 3);
        assert_eq!(info.bounds.unwrap()[4], 4.0);
    }

    /// Stichprobe wie bis 0.1.69: 256 zusammenhängende Blöcke über die Datei (zum Vergleich)
    fn alte_bloecke(path: &Path) -> Vec<[f64; 3]> {
        let mut r = las::Reader::from_path(path).unwrap();
        let total = r.header().number_of_points();
        let chunk = r.header().laz_vlr().map(|v| u64::from(v.chunk_size())).unwrap_or(1).max(1);
        let mut v = Vec::new();
        for i in 0..256 {
            r.seek((total * i / 256) / chunk * chunk).unwrap();
            for p in r.points().take(600_000 / 256).flatten() {
                v.push([p.x, p.y, p.z]);
            }
        }
        v
    }

    /// Alle Punkte einer LAS (unkomprimiert, fortlaufend gelesen) in Millimetern
    fn punkte_mm(path: &Path) -> std::collections::HashSet<[i64; 3]> {
        las::Reader::from_path(path).unwrap().points().map(|p| p.unwrap()).map(|p| mm([p.x, p.y, p.z])).collect()
    }
    fn mm(p: [f64; 3]) -> [i64; 3] {
        p.map(|v| (v * 1000.0).round() as i64)
    }

    /// #311: LAZ in Flugreihenfolge (Scanlinie für Scanlinie), 2,8 Mio. Punkte in 1414 Chunks à 2000: mit den Stufen
    /// 1 und 2 (1024 Punkte je Chunk) fast jede 2-m-Zelle belegt, die alten 256 Blöcke ließen Streifen; jeder gelesene
    /// Punkt steht so in der Datei (Gegenstück unkomprimiert). Das echte Zeitbudget prüft `zeit_grosse_laz`.
    #[test]
    fn laz_in_flight_order_covers_the_whole_area() {
        let (laz, las) = (tmp("streifen.laz"), tmp("streifen-roh.las"));
        probe::schreiben(&laz, false, Some(2000), |f| probe::flugstreifen(0.142, f));
        probe::schreiben(&las, false, None, |f| probe::flugstreifen(0.142, f));
        // je Chunk die ersten 1024 Punkte (Stufen 1 und 2, gut eine Scanlinie)
        let mut s = Sample::new();
        let info = las_info_in(&laz, &mut s, Duration::from_secs(120), 1024, u64::MAX).unwrap();
        assert!(info.points > 2_500_000 && !info.partial, "{} Punkte, partial {}", info.points, info.partial);
        let neu = abdeckung(&s.xyz, 150);
        let alt = abdeckung(&alte_bloecke(&las), 150);
        assert!(neu >= 0.95, "Abdeckung neu {neu:.3} (alt {alt:.3})");
        assert!(alt < 0.75, "Vergleich: alte Blöcke {alt:.3}");
        let alle = punkte_mm(&las);
        let fremd = s.xyz.iter().filter(|p| !alle.contains(&mm(**p))).count();
        assert_eq!(fremd, 0, "{fremd} von {} gelesenen Punkten stehen nicht in der Datei", s.xyz.len());
        let (w, h, png) = top_view(&s, 512).unwrap();
        assert!(w.max(h) == 512 && w.min(h) > 400 && !png.is_empty(), "{w}×{h}");
        let _ = (std::fs::remove_file(&laz), std::fs::remove_file(&las));
    }

    /// #311: Standpunkte mit RGB, Profil für Profil (Chunks à 2000): mit gut der Hälfte je Chunk fast so viel Fläche
    /// wie die ganze Wolke (5-m-Zellen), Farben kommen an (16 bit), jeder Punkt steht so in der Datei
    #[test]
    fn laz_from_scan_stations_with_rgb_covers_like_the_full_cloud() {
        let (laz, las) = (tmp("standpunkte.laz"), tmp("standpunkte-roh.las"));
        probe::schreiben(&laz, true, Some(2000), |f| probe::standpunkte(900, 300, f));
        probe::schreiben(&las, true, None, |f| probe::standpunkte(900, 300, f));
        // je Chunk die ersten 1024 Punkte (gut drei Profile von 6,7)
        let mut s = Sample::new();
        let info = las_info_in(&laz, &mut s, Duration::from_secs(120), 1024, u64::MAX).unwrap();
        assert!(info.attributes.contains(&"rgb".to_string()) && s.rgb.len() == s.xyz.len() && !info.partial);
        let alle = punkte_mm(&las);
        let voll = abdeckung(&alle.iter().map(|p| p.map(|v| v as f64 / 1000.0)).collect::<Vec<_>>(), 60);
        let neu = abdeckung(&s.xyz, 60);
        assert!(neu >= voll * 0.95, "Abdeckung {neu:.3} von {voll:.3}");
        let fremd = s.xyz.iter().filter(|p| !alle.contains(&mm(**p))).count();
        assert_eq!(fremd, 0, "{fremd} von {} gelesenen Punkten stehen nicht in der Datei", s.xyz.len());
        // Farbe kommt an (Dach rot, Wiese grün – nicht schwarz)
        assert!(s.rgb.iter().any(|c| c[0] > 150 && c[1] < 90) && s.rgb.iter().any(|c| c[1] > c[0] + 30));
        let _ = (std::fs::remove_file(&laz), std::fs::remove_file(&las));
    }

    /// #311: LAZ anderer Schreiber (LAStools `laszip -chunk_size`, PDAL COPC mit variablen Chunks) aus
    /// `BW_LAZ_PROBEN`: je `name.laz` mit `name.las` (dieselben Punkte unkomprimiert) – jeder gelesene Punkt steht so in
    /// der Datei, Abdeckung (5-m-Zellen über die Ausdehnung) wie die ganze Wolke
    #[test]
    #[ignore = "braucht Dateien anderer Schreiber"]
    fn fremde_schreiber() {
        let Ok(dir) = std::env::var("BW_LAZ_PROBEN") else { return };
        let mut namen: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "laz")).collect();
        namen.sort();
        assert!(!namen.is_empty());
        for laz in namen {
            let las = laz.with_extension("las");
            let r = las::Reader::from_path(&laz).unwrap();
            let vlr = r.header().laz_vlr().unwrap();
            let pdrf = r.header().point_format().to_u8().unwrap();
            drop(r);
            let alle = punkte_mm(&las);
            let liste: Vec<[f64; 3]> = alle.iter().map(|p| p.map(|v| v as f64 / 1000.0)).collect();
            let b = bounds_of(&liste).unwrap();
            let abd = |xyz: &[[f64; 3]]| {
                let n = (((b[3] - b[0]).max(b[4] - b[1])) / 5.0).clamp(4.0, 400.0) as usize;
                let mut voll = vec![false; n * n];
                for p in xyz {
                    let x = (((p[0] - b[0]) / (b[3] - b[0] + 1e-9)) * n as f64) as usize;
                    let y = (((p[1] - b[1]) / (b[4] - b[1] + 1e-9)) * n as f64) as usize;
                    voll[y.min(n - 1) * n + x.min(n - 1)] = true;
                }
                voll.iter().filter(|v| **v).count() as f64 / (n * n) as f64
            };
            let t = Instant::now();
            let mut s = Sample::new();
            let info = las_info(&laz, &mut s).unwrap();
            let ms = t.elapsed().as_millis();
            let fremd = s.xyz.iter().filter(|p| !alle.contains(&mm(**p))).count();
            let (neu, voll) = (abd(&s.xyz), abd(&liste));
            eprintln!("{}: PDRF {pdrf}, {} Punkte, Chunk {}, gelesen {} in {ms} ms, fremd {fremd}, Abdeckung {neu:.3} von {voll:.3}", laz.file_name().unwrap().to_string_lossy(), info.points, if vlr.uses_variable_size_chunks() { "variabel".to_string() } else { vlr.chunk_size().to_string() }, s.xyz.len());
            assert_eq!(fremd, 0, "{}", laz.display());
            assert!(neu >= voll * 0.95, "{}: Abdeckung {neu:.3} von {voll:.3}", laz.display());
        }
    }

    /// #311: unkomprimiert, 2,8 Mio. Punkte in Flugreihenfolge: mit Schrittweite über alle Punkte fast jede 2-m-Zelle
    /// belegt; die alten 256 Blöcke ließen Streifen (Vergleich)
    #[test]
    fn las_in_flight_order_covers_the_whole_area() {
        let path = tmp("streifen.las");
        probe::schreiben(&path, false, None, |f| probe::flugstreifen(0.142, f));
        let mut s = Sample::new();
        let info = las_info(&path, &mut s).unwrap();
        assert!(info.points > 2_500_000, "{}", info.points);
        let neu = abdeckung(&s.xyz, 150);
        let alt = abdeckung(&alte_bloecke(&path), 150);
        assert!(neu >= 0.95, "Abdeckung neu {neu:.3} (alt {alt:.3})");
        assert!(alt < 0.75, "Vergleich: alte Blöcke {alt:.3}");
        let _ = std::fs::remove_file(&path);
    }

    /// #311: Draufsicht geschlossen – innerhalb der Wolke kein durchsichtiges Pixel
    /// Anteil der Rasterzellen (n × n über 0…300 m), in die mindestens ein Punkt der Stichprobe fällt
    fn abdeckung(punkte: &[[f64; 3]], n: usize) -> f64 {
        let mut voll = vec![false; n * n];
        for p in punkte {
            let (x, y) = (p[0] - probe::OX, p[1] - probe::OY);
            if (0.0..300.0).contains(&x) && (0.0..300.0).contains(&y) {
                voll[(y / 300.0 * n as f64) as usize * n + (x / 300.0 * n as f64) as usize] = true;
            }
        }
        voll.iter().filter(|v| **v).count() as f64 / (n * n) as f64
    }

    /// Flecken einer Draufsicht: durchsichtige oder fast schwarze Pixel (die erzeugten Szenen füllen das ganze Bild
    /// und haben nichts Schwarzes). Liefert Anteil und den größten zusammenhängenden Fleck (Breite × Höhe in px).
    fn flecken(png_b64: &str) -> (f64, usize, usize) {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD.decode(png_b64).unwrap();
        let mut r = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size()];
        let info = r.next_frame(&mut buf).unwrap();
        let (w, h) = (info.width as usize, info.height as usize);
        let bad: Vec<bool> = (0..w * h).map(|k| buf[k * 4 + 3] == 0 || buf[k * 4..k * 4 + 3].iter().all(|&v| v < 30)).collect();
        let anteil = bad.iter().filter(|b| **b).count() as f64 / (w * h) as f64;
        let mut seen = vec![false; w * h];
        let (mut bw, mut bh) = (0, 0);
        for start in 0..w * h {
            if !bad[start] || seen[start] {
                continue;
            }
            let (mut x0, mut x1, mut y0, mut y1) = (usize::MAX, 0, usize::MAX, 0);
            let mut stack = vec![start];
            seen[start] = true;
            while let Some(k) = stack.pop() {
                let (x, y) = (k % w, k / w);
                (x0, x1, y0, y1) = (x0.min(x), x1.max(x), y0.min(y), y1.max(y));
                let mut push = |j: usize| {
                    if bad[j] && !seen[j] {
                        seen[j] = true;
                        stack.push(j);
                    }
                };
                if x > 0 { push(k - 1); }
                if x + 1 < w { push(k + 1); }
                if y > 0 { push(k - w); }
                if y + 1 < h { push(k + w); }
            }
            if (x1 - x0 + 1) * (y1 - y0 + 1) > bw * bh {
                (bw, bh) = (x1 - x0 + 1, y1 - y0 + 1);
            }
        }
        (anteil, bw, bh)
    }

    /// #313 Maßstab (Rückmeldung 04.12.): kein Fleck größer als 2 × 2 px, zusammen unter 0,1 %
    fn ohne_flecken(name: &str, png_b64: &str) {
        let (anteil, bw, bh) = flecken(png_b64);
        assert!(anteil < 0.001 && bw <= 2 && bh <= 2, "{name}: {:.3} % Flecken, größter {bw} × {bh} px", anteil * 100.0);
    }

    /// #313: Draufsicht ohne Flecken, wenn je Chunk nur ein Teil gelesen wird (wie bei großen Dateien: Lücken
    /// längs der Flugrichtung bzw. zwischen Profilen) – Flugstreifen und Standpunkte mit RGB: keine durchsichtige oder
    /// schwarze Stelle über 2 × 2 px, zusammen < 0,1 %. Vorher blieben am Rand Löcher (Rückgriff nur auf die
    /// nächstgröbere Stufe, Umriss aus einer festen Stufe; in der App dunkel, weil der Hintergrund durchscheint).
    #[test]
    fn top_view_without_holes_when_chunks_are_read_in_part() {
        for (name, rgb) in [("loecher-streifen.laz", false), ("loecher-standpunkte.laz", true)] {
            let path = tmp(name);
            if rgb {
                probe::schreiben(&path, true, Some(2000), |f| probe::standpunkte(900, 300, f));
            } else {
                probe::schreiben(&path, false, Some(2000), |f| probe::flugstreifen(0.142, f));
            }
            // je Chunk 350 von 2000 Punkten (≈ Anteil bei 169 Mio. Punkten: 8771 von 50 000)
            let mut s = Sample::new();
            las_info_in(&path, &mut s, Duration::from_secs(120), 350, u64::MAX).unwrap();
            let (_, _, png) = top_view(&s, 1024).unwrap();
            ohne_flecken(name, &png);
            let _ = std::fs::remove_file(&path);
        }
    }

    /// #313: Wolke in L-Form (x < 100 m oder y < 100 m in 300 × 300 m) berührt den Bildrand nur teilweise: außerhalb
    /// bleibt alles durchsichtig – höchstens eine Rasterzelle Saum (plus 1 m für Bildränder aus den Quantilen) –,
    /// innen deckend ohne dunkle Stellen. Mit `BW_PUNKTE_BILDER` auch als `l-form.png`.
    #[test]
    fn l_shaped_cloud_stays_transparent_outside() {
        let mut s = Sample::new();
        let schritt = 0.4;
        for iy in 0..=750 {
            for ix in 0..=750 {
                let (x, y) = (f64::from(ix) * schritt, f64::from(iy) * schritt);
                if x < 100.0 || y < 100.0 {
                    let (z, c) = probe::szene(x, y);
                    s.push([x, y, z], Some(c));
                }
            }
        }
        let (w, h, png_b64) = top_view(&s, 1024).unwrap();
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD.decode(&png_b64).unwrap();
        if let Ok(dir) = std::env::var("BW_PUNKTE_BILDER") {
            std::fs::write(std::path::Path::new(&dir).join("l-form.png"), &bytes).unwrap();
        }
        let mut r = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size()];
        r.next_frame(&mut buf).unwrap();
        let (w, h) = (w as usize, h as usize);
        // Rasterzelle wie in top_view: feinste Stufe ≈ √(Punkte / 2)
        let zelle = 300.0 / ((s.xyz.len() as f64 / 2.0).sqrt()).min(1024.0);
        let rand = zelle + 1.0;
        let (mut aussen_deckend, mut innen_fleck, mut aussen, mut innen) = (0usize, 0usize, 0usize, 0usize);
        for py in 0..h {
            for px in 0..w {
                let (x, y) = ((px as f64 + 0.5) / w as f64 * 300.0, 300.0 - (py as f64 + 0.5) / h as f64 * 300.0);
                let p = &buf[(py * w + px) * 4..(py * w + px) * 4 + 4];
                if x >= 100.0 + rand && y >= 100.0 + rand {
                    aussen += 1;
                    aussen_deckend += usize::from(p[3] != 0);
                } else if x < 100.0 - rand || y < 100.0 - rand {
                    innen += 1;
                    innen_fleck += usize::from(p[3] == 0 || p[..3].iter().all(|&v| v < 30));
                }
            }
        }
        assert!(aussen > 0 && innen > 0);
        assert_eq!(aussen_deckend, 0, "{aussen_deckend} von {aussen} Pixeln außerhalb des L deckend (Saum > {rand:.1} m)");
        assert_eq!(innen_fleck, 0, "{innen_fleck} von {innen} Pixeln im L durchsichtig oder dunkel");
    }

    /// Alle Punkte einer LAS/LAZ (fortlaufend über `las` gelesen) in Millimetern mit Farbe (16 bit) und Klasse
    fn punkte_mit_farbe(path: &Path) -> std::collections::HashMap<[i64; 3], (Option<[u16; 3]>, u8)> {
        las::Reader::from_path(path)
            .unwrap()
            .points()
            .map(|p| p.unwrap())
            .map(|p| (mm([p.x, p.y, p.z]), (p.color.map(|c| [c.red, c.green, c.blue]), u8::from(p.classification))))
            .collect()
    }

    /// #315: LAZ 1.4 in Schichten, PDRF 6, 7, 8 und 10 (erzeugt, 2000 Punkte je Chunk): ganz gelesen steht jeder
    /// Punkt so in der Datei, mit Farbe und Klasse wie dort; Version und Klassen kommen an
    #[test]
    fn laz_14_pdrf_6_to_10_reads_points_colour_and_class() {
        for pdrf in [6u8, 7, 8, 10] {
            let path = tmp(&format!("pdrf{pdrf}.laz"));
            probe::schreiben_pdrf(&path, pdrf, Some(2000), |f| probe::flugstreifen(0.6, f));
            let datei = punkte_mit_farbe(&path);
            let mut s = Sample::new();
            let info = las_info_in(&path, &mut s, Duration::from_secs(120), u64::MAX, u64::MAX).unwrap();
            let farbe = matches!(pdrf, 7 | 8 | 10);
            assert_eq!(info.version.as_deref(), Some(format!("1.4 · PDRF {pdrf}").as_str()));
            assert!(info.points > 100_000 && !info.partial && s.xyz.len() as u64 == info.points, "PDRF {pdrf}: {} von {} Punkten, partial {}", s.xyz.len(), info.points, info.partial);
            assert_eq!(info.classes, vec![(2, info.points)], "PDRF {pdrf}: Klassen");
            assert_eq!(s.rgb.len(), if farbe { s.xyz.len() } else { 0 }, "PDRF {pdrf}: Farben");
            let mut fremd = 0;
            for (i, p) in s.xyz.iter().enumerate() {
                match datei.get(&mm(*p)) {
                    Some((c, klasse)) => {
                        assert_eq!(*klasse, 2);
                        if farbe {
                            let c = c.unwrap().map(|v| (v >> 8) as u8);
                            assert_eq!(s.rgb[i], c, "PDRF {pdrf}: Farbe von Punkt {i}");
                        }
                    }
                    None => fremd += 1,
                }
            }
            assert_eq!(fremd, 0, "PDRF {pdrf}: {fremd} von {} gelesenen Punkten stehen nicht in der Datei", s.xyz.len());
        }
    }

    /// #315: LAZ 1.4 – die Draufsicht entpackt nur Koordinaten, Höhe, Klasse und Farbe. Intensität, Scanwinkel und
    /// GPS-Zeit liegen in eigenen Schichten; laz springt über nicht verlangte Schichten (`copy_bytes_into_decoder`,
    /// liest sie nicht) und lässt im Satz den Wert des ersten Punkts im Chunk. Gelesenes stimmt mit der Datei.
    #[test]
    fn laz_14_unpacks_only_the_layers_of_the_top_view() {
        let path = tmp("schichten.laz");
        probe::schreiben_pdrf(&path, 7, Some(2000), |f| probe::flugstreifen(0.6, f));
        let header = las::Reader::from_path(&*path).unwrap().header().clone();
        let vlr = header.laz_vlr().unwrap();
        let mut head = [0u8; 107];
        File::open(&*path).and_then(|mut f| f.read_exact(&mut head)).unwrap();
        let data = u64::from(u32::from_le_bytes([head[96], head[97], head[98], head[99]]));
        let record = usize::from(u16::from_le_bytes([head[105], head[106]]));
        assert_eq!(record, 36);
        let chunks: Vec<Chunk> = vec![(0, 2000, 2000), (2000, 2000, 2000), (4000, 2000, 2000)];
        let mut src = Source::open(&path, data, record as u64, Some((&vlr, &chunks))).unwrap();
        let mut buf = vec![0u8; 2000 * record];
        assert!(src.read(2000, &mut buf));
        let saetze: Vec<&[u8]> = buf.chunks_exact(record).collect();
        let datei: Vec<las::Point> = las::Reader::from_path(&*path).unwrap().points().skip(2000).take(2000).map(Result::unwrap).collect();
        let i32_at = |r: &[u8], o: usize| i32::from_le_bytes([r[o], r[o + 1], r[o + 2], r[o + 3]]);
        for (i, (r, p)) in saetze.iter().zip(&datei).enumerate() {
            let xyz = [f64::from(i32_at(r, 0)) * 0.001 + probe::OX, f64::from(i32_at(r, 4)) * 0.001 + probe::OY, f64::from(i32_at(r, 8)) * 0.001];
            assert_eq!(mm(xyz), mm([p.x, p.y, p.z]), "Punkt {i}");
            assert_eq!(r[16], 2, "Klasse von Punkt {i}");
            let c = p.color.unwrap();
            assert_eq!([u16::from_le_bytes([r[30], r[31]]), u16::from_le_bytes([r[32], r[33]]), u16::from_le_bytes([r[34], r[35]])], [c.red, c.green, c.blue], "Farbe von Punkt {i}");
        }
        // in der Datei verschieden …
        assert!(datei.iter().filter(|p| p.intensity != datei[0].intensity).count() > 1000 && datei.iter().filter(|p| p.gps_time != datei[0].gps_time).count() > 1000);
        // … im Puffer nicht entpackt: Intensität (12), Scanwinkel (18), GPS-Zeit (22) wie beim ersten Punkt
        let ungelesen = |r: &[u8]| [&r[12..14], &r[18..20], &r[22..30]].concat();
        let entpackt = saetze.iter().filter(|r| ungelesen(r) != ungelesen(saetze[0])).count();
        assert_eq!(entpackt, 0, "{entpackt} von {} Sätzen mit entpackter Intensität, Scanwinkel oder GPS-Zeit", saetze.len());
    }

    /// #315: LAZ 1.4 über der Byte-Grenze (hier ein Viertel der Datei): nur so viele Chunks, wie hineinpassen,
    /// gleichmäßig über die Datei verteilt (Flugstreifen liegen nacheinander – vorn gehäuft fehlten ganze Streifen);
    /// Draufsicht ohne Flecken, nicht als unvollständig gemeldet. PDRF 0–3 (ohne Schichten) liest alle Chunks.
    #[test]
    fn laz_14_over_the_byte_limit_reads_chunks_spread_over_the_file() {
        let (laz14, laz12) = (tmp("grenze-14.laz"), tmp("grenze-12.laz"));
        probe::schreiben_pdrf(&laz14, 7, Some(2000), |f| probe::flugstreifen(0.3, f));
        probe::schreiben_pdrf(&laz12, 2, Some(2000), |f| probe::flugstreifen(0.3, f));
        let alle: Vec<[f64; 3]> = punkte_mit_farbe(&laz14).keys().map(|p| p.map(|v| v as f64 / 1000.0)).collect();
        let voll = abdeckung(&alle, 15);
        let grenze = std::fs::metadata(&*laz14).unwrap().len() / 4;
        let mut s = Sample::new();
        let info = las_info_in(&laz14, &mut s, Duration::from_secs(120), u64::MAX, grenze).unwrap();
        let n = info.points as usize;
        assert!(!info.partial, "partial");
        assert!(s.xyz.len() >= n / 4 - 4000 && s.xyz.len() <= n / 4 + 4000, "{} von {n} Punkten gelesen, erwartet ≈ {}", s.xyz.len(), n / 4);
        let abd = abdeckung(&s.xyz, 15);
        assert!(abd >= voll * 0.95, "Abdeckung (20-m-Zellen) {abd:.3} von {voll:.3}");
        let (_, _, png) = top_view(&s, 1024).unwrap();
        ohne_flecken("grenze-14.laz", &png);
        // ohne Schichten: Grenze gilt nicht
        let mut s = Sample::new();
        let info = las_info_in(&laz12, &mut s, Duration::from_secs(120), u64::MAX, grenze).unwrap();
        assert_eq!(s.xyz.len() as u64, info.points, "PDRF 2 ganz gelesen");
    }

    /// #315: Auswahl der Chunks – ohne Schichten oder unter der Grenze alle, darüber gleichmäßig verteilt
    #[test]
    fn laz_chunk_choice() {
        assert_eq!(laz_chunks_to_visit(8, false, 1000, 100), (0..8).collect::<Vec<_>>());
        assert_eq!(laz_chunks_to_visit(8, true, 1000, 1000), (0..8).collect::<Vec<_>>());
        assert_eq!(laz_chunks_to_visit(8, true, 1000, 250), vec![0, 4]);
        assert_eq!(laz_chunks_to_visit(10, true, 1000, 500), vec![0, 2, 4, 6, 8]);
        assert_eq!(laz_chunks_to_visit(10, true, 1000, 1), vec![0]);
        assert_eq!(laz_chunks_to_visit(0, true, 0, 1), Vec::<usize>::new());
        // Riesendatei: kein Überlauf
        assert_eq!(laz_chunks_to_visit(100_000, true, u64::MAX, u64::MAX / 2).len(), 49_999);
    }

    /// #315: echte Leerstelle mitten in der Wolke – ein Innenhof von 40 × 40 m in 300 × 300 m bleibt offen
    /// (durchsichtig bis auf eine Rasterzelle Saum plus 1 m), die Wolke drumherum deckend ohne dunkle Stellen.
    /// Mit `BW_PUNKTE_BILDER` auch als `innenhof.png`.
    #[test]
    fn courtyard_in_the_cloud_stays_open() {
        let mut s = Sample::new();
        let schritt = 0.4;
        let hof = |x: f64, y: f64| (130.0..170.0).contains(&x) && (130.0..170.0).contains(&y);
        for iy in 0..=750 {
            for ix in 0..=750 {
                let (x, y) = (f64::from(ix) * schritt, f64::from(iy) * schritt);
                if !hof(x, y) {
                    let (z, c) = probe::szene(x, y);
                    s.push([x, y, z], Some(c));
                }
            }
        }
        let (w, h, png_b64) = top_view(&s, 1024).unwrap();
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD.decode(&png_b64).unwrap();
        if let Ok(dir) = std::env::var("BW_PUNKTE_BILDER") {
            std::fs::write(std::path::Path::new(&dir).join("innenhof.png"), &bytes).unwrap();
        }
        let mut r = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size()];
        r.next_frame(&mut buf).unwrap();
        let (w, h) = (w as usize, h as usize);
        let zelle = 300.0 / ((s.xyz.len() as f64 / 2.0).sqrt()).min(1024.0);
        let rand = zelle + 1.0;
        let (mut hof_deckend, mut hof_n, mut wolke_fleck, mut wolke_n) = (0usize, 0usize, 0usize, 0usize);
        for py in 0..h {
            for px in 0..w {
                let (x, y) = ((px as f64 + 0.5) / w as f64 * 300.0, 300.0 - (py as f64 + 0.5) / h as f64 * 300.0);
                let p = &buf[(py * w + px) * 4..(py * w + px) * 4 + 4];
                if (130.0 + rand..170.0 - rand).contains(&x) && (130.0 + rand..170.0 - rand).contains(&y) {
                    hof_n += 1;
                    hof_deckend += usize::from(p[3] != 0);
                } else if !((130.0 - rand..170.0 + rand).contains(&x) && (130.0 - rand..170.0 + rand).contains(&y)) {
                    wolke_n += 1;
                    wolke_fleck += usize::from(p[3] == 0 || p[..3].iter().all(|&v| v < 30));
                }
            }
        }
        assert!(hof_n > 0 && wolke_n > 0);
        assert_eq!(hof_deckend, 0, "{hof_deckend} von {hof_n} Pixeln im Innenhof deckend (Saum > {rand:.1} m)");
        assert_eq!(wolke_fleck, 0, "{wolke_fleck} von {wolke_n} Pixeln der Wolke durchsichtig oder dunkel");
    }

    #[test]
    fn top_view_is_closed_inside_the_cloud() {
        let mut s = Sample::new();
        probe::flugstreifen(1.5, |p, _| s.push(p, None));
        let (w, h, png) = top_view(&s, 400).unwrap();
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD.decode(png).unwrap();
        let dec = png::Decoder::new(std::io::Cursor::new(bytes));
        let mut r = dec.read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size()];
        r.next_frame(&mut buf).unwrap();
        let (w, h) = (w as usize, h as usize);
        // Innenteil (ohne 3 % Rand): alles deckend
        let leer = (h * 3 / 100..h * 97 / 100).flat_map(|y| (w * 3 / 100..w * 97 / 100).map(move |x| (x, y))).filter(|&(x, y)| buf[(y * w + x) * 4 + 3] == 0).count();
        assert_eq!(leer, 0, "{leer} durchsichtige Pixel innen");
    }

    /// #311 Zeit: große LAZ (Standard 169 Mio. Punkte wie Florians Datei, `BW_PUNKTE_MIO`), Steckbrief + Draufsicht.
    /// Datei bleibt für weitere Läufe liegen (`BW_PUNKTE_DATEI`). `cargo test --release -- --ignored zeit_grosse_laz`
    #[test]
    #[ignore = "großer Zeittest, nur auf Anforderung (release)"]
    fn zeit_grosse_laz() {
        let mio: f64 = std::env::var("BW_PUNKTE_MIO").ok().and_then(|v| v.parse().ok()).unwrap_or(169.0);
        // `BW_PUNKTE_PDRF=7`: LAZ 1.4 in Schichten (#315), sonst PDRF 2
        let pdrf: u8 = std::env::var("BW_PUNKTE_PDRF").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
        let name = if pdrf == 2 { format!("bergwork-zeit-{mio}.laz") } else { format!("bergwork-zeit-{mio}-pdrf{pdrf}.laz") };
        let path = std::env::var("BW_PUNKTE_DATEI").map_or_else(|_| std::env::temp_dir().join(name), std::path::PathBuf::from);
        if !path.exists() {
            let t = Instant::now();
            // Flugstreifen: Punkte ≈ 56 900 / schritt² (gemessen)
            let schritt = (56_900.0 / (mio * 1e6)).sqrt();
            probe::schreiben_pdrf(&path, pdrf, Some(50_000), |f| probe::flugstreifen(schritt, f));
            eprintln!("erzeugt {} in {:.1} s", path.display(), t.elapsed().as_secs_f64());
        }
        let size = std::fs::metadata(&path).unwrap().len();
        // kalter Cache (`BW_PUNKTE_KALT=1`, Linux): Seiten der Datei vor jedem Lauf verwerfen, ohne sudo
        let kalt = std::env::var("BW_PUNKTE_KALT").is_ok_and(|v| v == "1");
        for lauf in 0..3 {
            if kalt {
                let ok = std::process::Command::new("python3")
                    .args(["-c", "import os,sys; fd=os.open(sys.argv[1],os.O_RDONLY); os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED); os.close(fd)"])
                    .arg(&path)
                    .status()
                    .is_ok_and(|s| s.success());
                eprintln!("lauf {lauf}: Cache der Datei verworfen: {ok}");
            }
            let t = Instant::now();
            let mut s = Sample::new();
            // `BW_PUNKTE_SCHICHT_BYTES`: andere Grenze für LAZ 1.4 (Vergleich, z. B. 18446744073709551615 = ohne)
            let grenze_schichten: u64 = std::env::var("BW_PUNKTE_SCHICHT_BYTES").ok().and_then(|v| v.parse().ok()).unwrap_or(LAZ_LAYER_BYTES);
            let info = las_info_in(&path, &mut s, LAS_BUDGET, u64::MAX, grenze_schichten).unwrap();
            let lesen = t.elapsed().as_millis();
            let (w, h, _) = top_view(&s, 1024).unwrap();
            let ms = t.elapsed().as_millis();
            // Abdeckung im echten Zeitbudget: 5-m-Zellen fast alle belegt (Flugstreifen in Aufnahme-Reihenfolge)
            let abd = abdeckung(&s.xyz, 60);
            // alle Schichten angekommen (LAZ 1.4, PDRF 6–10: Koordinaten, Klasse, Farbe liegen in eigenen Schichten)
            let farbig = s.rgb.iter().filter(|c| c.iter().any(|&v| v > 0)).count();
            eprintln!("lauf {lauf}: {:.0} MB, {} Punkte, {}, Stichprobe {}, Bild {w}×{h}, partial {}, lesen {lesen} ms, gesamt {ms} ms, Abdeckung 5 m {abd:.3}, farbig {farbig}/{}, Klassen {:?}", size as f64 / 1e6, info.points, info.version.as_deref().unwrap_or("?"), s.xyz.len(), info.partial, s.rgb.len(), info.classes);
            if info.attributes.iter().any(|a| a == "rgb") {
                assert!(farbig * 100 >= s.xyz.len() * 99, "Farbe fehlt: {farbig} von {}", s.xyz.len());
            }
            assert_eq!(info.classes, vec![(2, s.xyz.len() as u64)], "Klasse (erzeugt: alles Boden)");
            if lauf == 0 {
                if let Ok(dir) = std::env::var("BW_PUNKTE_BILDER") {
                    let (_, _, png) = top_view(&s, 1024).unwrap();
                    use base64::Engine as _;
                    std::fs::write(std::path::Path::new(&dir).join("gross.png"), base64::engine::general_purpose::STANDARD.decode(png).unwrap()).unwrap();
                }
            }
            // Menge fest, Zeit folgt: Grenze ≈ 1,5 × gemessen (04.12.2026, 169 Mio. Punkte, 1,29 GB, PDRF 2: PC 2,8–3,8 s,
            // win i5-6500T 3,4–4,0 s); `BW_PUNKTE_MAX_MS` für andere Rechner
            let grenze: u128 = std::env::var("BW_PUNKTE_MAX_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(6000);
            assert!(ms < grenze, "{ms} ms");
            assert!(abd >= 0.95 && !info.partial, "Abdeckung {abd:.3}, partial {}", info.partial);
        }
    }

    /// #311 Bilder: Draufsichten der erzeugten Wolken nach `BW_PUNKTE_BILDER` (Vorher/Nachher-Vergleich)
    #[test]
    #[ignore = "Bilder nur auf Anforderung"]
    fn bilder_schreiben() {
        let Ok(dir) = std::env::var("BW_PUNKTE_BILDER") else { return };
        let dir = std::path::PathBuf::from(dir);
        std::fs::create_dir_all(&dir).unwrap();
        let streifen = dir.join("flugstreifen.laz");
        if !streifen.exists() {
            probe::schreiben(&streifen, false, Some(50_000), |f| probe::flugstreifen(0.05, f));
        }
        // Flugstreifen unkomprimiert für LAStools (`laszip -chunk_size`, Test `fremde_schreiber`)
        let roh = dir.join("streifen-roh.las");
        if !roh.exists() {
            probe::schreiben(&roh, false, None, |f| probe::flugstreifen(0.142, f));
        }
        let stand = dir.join("standpunkte-rgb.laz");
        if !stand.exists() {
            probe::schreiben(&stand, true, Some(50_000), |f| probe::standpunkte(3600, 700, f));
        }
        for path in [streifen, stand] {
            let info = analyze(&path, 1024).unwrap();
            use base64::Engine as _;
            let png = base64::engine::general_purpose::STANDARD.decode(&info.png).unwrap();
            let name = path.with_extension("png");
            std::fs::write(&name, png).unwrap();
            let (anteil, bw, bh) = flecken(&info.png);
            eprintln!("{}: {} Punkte, Stichprobe {}, {} ms, Flecken {:.3} %, größter {bw} × {bh} px", name.display(), info.points, info.sampled, info.ms, anteil * 100.0);
            ohne_flecken(&name.display().to_string(), &info.png);
        }
    }

    /// #366: kleine synthetische LAZ für die Rotprobe „Punktwolke nur online“ (tests/punktwolke-online-366.spec.ts):
    /// über 1 MB (darüber liest die Vorschau online nicht mehr über Microsoft 365), keine Bürodaten. Erzeugen:
    /// `cargo test --lib -- --ignored fixture_366_schreiben`; schreibt dazu den Steckbrief samt Draufsicht als JSON,
    /// den die Attrappe der e2e liefert (im Browser gibt es kein Rust).
    const FIXTURE_366: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/preview/punktwolke-366.laz");

    #[test]
    #[ignore = "erzeugt die Testdatei, nur auf Anforderung"]
    fn fixture_366_schreiben() {
        let path = Path::new(FIXTURE_366);
        probe::schreiben(path, true, Some(5000), |f| probe::flugstreifen(0.6, f));
        let len = std::fs::metadata(path).unwrap().len();
        assert!(len > 1_000_000 && len < 3_000_000, "{len}");
        // Draufsicht kleiner als in der App (1024): hält die Testdatei klein
        let info = analyze(path, 512).unwrap();
        std::fs::write(path.with_extension("json"), serde_json::to_string(&info).unwrap()).unwrap();
    }

    #[test]
    fn fixture_366_draufsicht() {
        let path = Path::new(FIXTURE_366);
        let len = std::fs::metadata(path).unwrap().len();
        assert!(len > 1_000_000, "über der Online-Lesegrenze: {len}");
        let info = analyze(path, 1024).unwrap();
        assert!(info.points > 100_000 && !info.png.is_empty() && !info.partial, "{} Punkte", info.points);
        // der Steckbrief der Attrappe passt zur Datei
        let json: serde_json::Value = serde_json::from_slice(&std::fs::read(path.with_extension("json")).unwrap()).unwrap();
        assert_eq!(json["points"].as_u64(), Some(info.points));
        assert_eq!(json["format"].as_str(), Some(info.format.as_str()));
    }
}
