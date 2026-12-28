//! Erzeugte Punktwolken in Aufnahme-Reihenfolge für die Draufsicht (#311): Flugstreifen (Laserscanner vom Flugzeug,
//! ohne Farbe) und Standpunkte am Boden (terrestrischer Scanner, mit RGB). Gelände, Gebäude, Straße wie ein kleines
//! Baugebiet, ~300 × 300 m. Punkte liegen, wie sie aufgenommen werden: Scanlinie für Scanlinie bzw. Profil für Profil.

use std::io::{Seek, SeekFrom, Write};
use std::path::Path;

/// Gebäude: x0, y0, x1, y1, Höhe über Gelände
const HAEUSER: [(f64, f64, f64, f64, f64); 7] = [
    (40.0, 60.0, 70.0, 85.0, 9.0),
    (95.0, 55.0, 140.0, 75.0, 12.0),
    (170.0, 150.0, 200.0, 200.0, 15.0),
    (60.0, 190.0, 80.0, 240.0, 8.0),
    (210.0, 40.0, 260.0, 60.0, 10.0),
    (120.0, 220.0, 150.0, 245.0, 7.0),
    (230.0, 220.0, 270.0, 270.0, 18.0),
];

/// Höhe und Farbe am Ort
pub fn szene(x: f64, y: f64) -> (f64, [u8; 3]) {
    let boden = 520.0 + 4.0 * (x / 37.0).sin() + 3.0 * (y / 23.0).cos() + 0.02 * x;
    for &(x0, y0, x1, y1, h) in &HAEUSER {
        if x >= x0 && x <= x1 && y >= y0 && y <= y1 {
            // Satteldach
            let first = 2.5 * (1.0 - ((x - (x0 + x1) / 2.0).abs() / ((x1 - x0) / 2.0)));
            return (boden + h + first, [168, 72, 54]);
        }
    }
    let strasse = (y - 0.55 * x - 30.0).abs() < 4.0 || (x - 155.0).abs() < 3.5;
    if strasse {
        return (boden + 0.1, [96, 96, 100]);
    }
    let g = (((x * 0.31).sin() * (y * 0.27).cos()) * 25.0) as i32;
    (boden, [(70 + g / 2).clamp(0, 255) as u8, (120 + g).clamp(0, 255) as u8, (55 + g / 3).clamp(0, 255) as u8])
}

/// Flugstreifen in Nord-Süd-Richtung, je 80 m breit, Scanlinien quer dazu im Zickzack. `schritt` = Punktabstand (m)
pub fn flugstreifen(schritt: f64, mut punkt: impl FnMut([f64; 3], [u8; 3])) {
    for (i, cx) in [40.0, 105.0, 170.0, 235.0, 280.0].into_iter().enumerate() {
        let mut y = 0.0;
        let mut zeile = 0usize;
        let n = (80.0 / schritt) as usize;
        while y <= 300.0 {
            let yy = if i.is_multiple_of(2) { y } else { 300.0 - y };
            for k in 0..n {
                let k = if zeile.is_multiple_of(2) { k } else { n - 1 - k };
                let x = cx - 40.0 + k as f64 * schritt;
                if (0.0..=300.0).contains(&x) {
                    let (z, c) = szene(x, yy);
                    punkt([x, yy, z], c);
                }
            }
            y += schritt * 2.0;
            zeile += 1;
        }
    }
}

/// Standpunkte am Boden, je Standpunkt Profil für Profil rundum (Strahl vom Gerät nach außen)
pub fn standpunkte(profile: usize, je_profil: usize, mut punkt: impl FnMut([f64; 3], [u8; 3])) {
    for sx in [30.0, 100.0, 170.0, 240.0] {
        for sy in [30.0, 110.0, 190.0, 270.0] {
            for a in 0..profile {
                let w = a as f64 / profile as f64 * std::f64::consts::TAU;
                for r in 0..je_profil {
                    // nahe dichter, weiter außen lichter (wie ein Scanner)
                    let d = 1.0 + 60.0 * (r as f64 / je_profil as f64).powf(1.6);
                    let (x, y) = (sx + d * w.cos(), sy + d * w.sin());
                    if (0.0..=300.0).contains(&x) && (0.0..=300.0).contains(&y) {
                        let (z, c) = szene(x, y);
                        punkt([x, y, z], c);
                    }
                }
            }
        }
    }
}

pub const OX: f64 = 4_500_000.0;
pub const OY: f64 = 5_400_000.0;

/// LAS 1.2 schreiben, Punkt für Punkt (auch Hunderte Millionen): PDRF 2 mit, PDRF 0 ohne Farbe; mit `chunk` als LAZ
/// mit dieser Chunk-Größe. `erzeugen` ruft die übergebene Funktion je Punkt auf.
pub fn schreiben(path: &Path, farbe: bool, chunk: Option<u32>, erzeugen: impl FnOnce(&mut dyn FnMut([f64; 3], [u8; 3]))) {
    schreiben_pdrf(path, if farbe { 2 } else { 0 }, chunk, erzeugen);
}

/// wie `schreiben`, mit Punktformat: 0 und 2 als LAS 1.2, 6–10 als LAS 1.4 (#315; als LAZ in Schichten: Koordinaten,
/// Höhe, Klasse, Intensität, GPS-Zeit, Farbe, NIR je eigene). Felder wie bei echten Scans: Intensität und Scanwinkel
/// rauschen, GPS-Zeit steigt, NIR rauscht, Wellenform leer; Klasse 2 (Boden). Farbe bei 7, 8, 10.
pub fn schreiben_pdrf(path: &Path, pdrf: u8, chunk: Option<u32>, erzeugen: impl FnOnce(&mut dyn FnMut([f64; 3], [u8; 3]))) {
    assert!(matches!(pdrf, 0 | 2 | 6..=10), "PDRF {pdrf}");
    let format = las::point::Format::new(pdrf).unwrap();
    let (farbe, erweitert, nir, welle) = (format.has_color, format.is_extended, format.has_nir, format.has_waveform);
    let mut builder = las::Builder::from(if erweitert { (1, 4) } else { (1, 2) });
    builder.point_format = format;
    let t = |offset: f64| las::Transform { scale: 0.001, offset };
    builder.transforms = las::Vector { x: t(OX), y: t(OY), z: t(0.0) };
    // Kopf von las schreiben lassen (leere, unkomprimierte Datei – mit Endung .laz hängte las selbst eine
    // LASzip-VLR mit 50 000 an, dann stünden zwei in der Datei), dann übernehmen
    let roh = path.with_file_name(format!("{}.kopf.las", path.file_name().unwrap().to_string_lossy()));
    las::Writer::from_path(&roh, builder.into_header().unwrap()).unwrap().close().unwrap();
    let mut kopf = std::fs::read(&roh).unwrap();
    let _ = std::fs::remove_file(&roh);
    assert_eq!(kopf[104], pdrf, "Kopf unkomprimiert");
    let daten = u32::from_le_bytes([kopf[96], kopf[97], kopf[98], kopf[99]]) as usize;
    kopf.truncate(daten);
    let vlr = chunk.map(|chunk| {
        let items = laz::LazItemRecordBuilder::default_for_point_format_id(pdrf, 0).unwrap();
        let vlr = laz::LazVlrBuilder::new(items).with_fixed_chunk_size(chunk).build();
        let mut d = Vec::new();
        vlr.write_to(&mut d).unwrap();
        let neu = daten + 54 + d.len();
        kopf[96..100].copy_from_slice(&u32::try_from(neu).unwrap().to_le_bytes());
        let anzahl = u32::from_le_bytes([kopf[100], kopf[101], kopf[102], kopf[103]]) + 1;
        kopf[100..104].copy_from_slice(&anzahl.to_le_bytes());
        kopf[104] = pdrf | 0x80;
        kopf.extend_from_slice(&0u16.to_le_bytes());
        let mut user = [0u8; 16];
        user[..14].copy_from_slice(b"laszip encoded");
        kopf.extend_from_slice(&user);
        kopf.extend_from_slice(&22204u16.to_le_bytes());
        kopf.extend_from_slice(&u16::try_from(d.len()).unwrap().to_le_bytes());
        kopf.extend_from_slice(&[0u8; 32]);
        kopf.extend_from_slice(&d);
        vlr
    });
    let mut f = std::fs::File::create(path).unwrap();
    f.write_all(&kopf).unwrap();
    let mut packer = vlr.map(|v| laz::LasZipCompressor::new(f.try_clone().unwrap(), v).unwrap());
    let satz = usize::from(format.len());
    let mut puffer: Vec<u8> = Vec::with_capacity(satz * 100_000);
    let mut anzahl = 0u64;
    let mut b = [f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    let leeren = |puffer: &mut Vec<u8>, packer: &mut Option<laz::LasZipCompressor<'_, std::fs::File>>, f: &mut std::fs::File| {
        match packer {
            Some(c) => c.compress_many(puffer).unwrap(),
            None => f.write_all(puffer).unwrap(),
        }
        puffer.clear();
    };
    // Messrauschen (±2 cm) und Intensität wie bei echten Scans
    let mut zufall = 0x9E37_79B9_7F4A_7C15u64;
    let mut rausch = move || {
        zufall ^= zufall << 13;
        zufall ^= zufall >> 7;
        zufall ^= zufall << 17;
        zufall
    };
    erzeugen(&mut |p: [f64; 3], c: [u8; 3]| {
        let r = rausch();
        let d = |k: u32| ((r >> k) & 0xFF) as f64 / 255.0 * 0.04 - 0.02;
        let q = [((p[0] + d(0)) / 0.001).round() as i32, ((p[1] + d(8)) / 0.001).round() as i32, ((p[2] + d(16)) / 0.001).round() as i32];
        for (i, v) in q.iter().enumerate() {
            puffer.extend_from_slice(&v.to_le_bytes());
            b[i] = b[i].min(f64::from(*v) * 0.001);
            b[i + 3] = b[i + 3].max(f64::from(*v) * 0.001);
        }
        puffer.extend_from_slice(&(((r >> 24) & 0x0FFF) as u16).to_le_bytes());
        if erweitert {
            // Rückkehr 1 von 1, Flags/Kanal 0, Klasse 2, Nutzer 0, Scanwinkel, Streifen 1, GPS-Zeit
            puffer.extend_from_slice(&[0x11, 0, 2, 0]);
            puffer.extend_from_slice(&((((r >> 36) & 0x3FF) as i16) - 512).to_le_bytes());
            puffer.extend_from_slice(&1u16.to_le_bytes());
            puffer.extend_from_slice(&(3.0e8 + anzahl as f64 * 2.0e-6 + ((r >> 46) & 0xFF) as f64 * 1.0e-9).to_le_bytes());
        } else {
            puffer.extend_from_slice(&[0x11, 2, 0, 0, 0, 0]);
        }
        if farbe {
            for (i, v) in c.into_iter().enumerate() {
                // Farbrauschen ±8 (Kamera), auch damit die große Datei etwa so groß wird wie echte (~5,7 B/Punkt)
                let v = (i32::from(v) + ((r >> (40 + 6 * i)) & 0x0F) as i32 - 8).clamp(0, 255) as u16;
                puffer.extend_from_slice(&(v * 257).to_le_bytes());
            }
        }
        if nir {
            puffer.extend_from_slice(&(((r >> 12) & 0xFFFF) as u16).to_le_bytes());
        }
        if welle {
            puffer.extend_from_slice(&[0; 29]);
        }
        anzahl += 1;
        if puffer.len() >= satz * 100_000 {
            leeren(&mut puffer, &mut packer, &mut f);
        }
    });
    leeren(&mut puffer, &mut packer, &mut f);
    if let Some(mut c) = packer {
        c.done().unwrap();
    }
    // Kopf: Anzahl und Ausdehnung nachtragen
    let mut f = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    if erweitert {
        // LAS 1.4: Anzahl 64 bit (Versatz 247), die alte 32-bit-Anzahl bleibt bei PDRF 6–10 null
        f.seek(SeekFrom::Start(247)).unwrap();
        f.write_all(&anzahl.to_le_bytes()).unwrap();
    } else {
        f.seek(SeekFrom::Start(107)).unwrap();
        f.write_all(&u32::try_from(anzahl).unwrap_or(u32::MAX).to_le_bytes()).unwrap();
    }
    f.seek(SeekFrom::Start(179)).unwrap();
    for v in [b[3] + OX, b[0] + OX, b[4] + OY, b[1] + OY, b[5], b[2]] {
        f.write_all(&v.to_le_bytes()).unwrap();
    }
}
