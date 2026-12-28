//! Koordinaten in Dateiinhalten (Rückmeldung 25.11.2026: Koordinatensuche über Koordinatensysteme hinweg; beim
//! Indizieren auch den ungefähren Bereich mitspeichern).
//!
//! - **Erkennen** ([`Acc::scan`]): beim Lesen jeder Seite (src/fulltext.rs) Zahlenpaare je Zeile, die nach Rechts-/
//!   Hochwert bzw. Breite/Länge im deutschsprachigen Raum aussehen: UTM/ETRS89 mit Zonenvorsatz („32512345“), UTM ohne
//!   Zone (6-stelliger Rechtswert), Gauß-Krüger Streifen 2–5 (7-stellig mit Kennziffer), WGS84 dezimal. Wo die Zahlen
//!   mehrere Systeme zulassen, wird geraten und das Geratene sichtbar gemacht (Treffer und Suche nennen es).
//! - **Speichern**: je Datei und System eine grobe Box im *eigenen* System ([`GeoBox`]); umgerechnet wird erst bei der
//!   Suche. So bleibt eine Datei ohne Zone richtig, auch wenn die Zone erst bei der Suche feststeht.
//! - **Suchen** ([`readings`], [`matches`]): eine getippte/eingefügte Koordinate hat eine oder mehrere Deutungen
//!   (z. B. „UTM 32“ oder „UTM 33“); die erste ist der Vorschlag, die Seite lässt eine andere wählen. Treffer: Dateien,
//!   deren Box den Punkt enthält oder höchstens [`NEAR_M`] daneben liegt.
//!
//! Umrechnung: Transversale Mercator nach Krüger (Reihen bis n⁴, mm-genau im Streifen), GRS80 bzw. Bessel; DHDN ↔
//! ETRS89 über 7-Parameter-Helmert (Mittelwerte für Deutschland, ≈ 1–3 m – für eine grobe Box genug). Geprüft gegen
//! PROJ 9.8 (Tests unten).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Treffer, wenn die Box höchstens so weit vom Punkt weg ist (m)
pub const NEAR_M: f64 = 500.0;
/// Boxen größer als das sind keine Baustelle mehr, sondern zufällige Zahlen: verworfen (m bzw. Grad)
const MAX_EXTENT_M: f64 = 50_000.0;
const MAX_EXTENT_DEG: f64 = 0.5;
/// Hochwerte im deutschsprachigen Raum (UTM und GK, m)
const NORTH: (f64, f64) = (5_000_000.0, 6_200_000.0);
/// höchstens so viele Boxen je Datei (Systeme)
const MAX_BOXES: usize = 3;

/// Grobe Box einer Datei in ihrem eigenen System: `s` = "utm32" (Zone bekannt), "utm" (ohne Zone), "gk3", "wgs";
/// x = Rechtswert bzw. Länge, y = Hochwert bzw. Breite
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeoBox {
    pub s: String,
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    /// gefundene Punkte
    pub n: u32,
}

/// Sammelt die Punkte einer Datei (über alle Seiten)
#[derive(Debug, Default, Clone)]
pub struct Acc {
    zoned: HashMap<String, GeoBox>,
}

fn grow(b: &mut GeoBox, x: f64, y: f64) {
    b.x0 = b.x0.min(x);
    b.x1 = b.x1.max(x);
    b.y0 = b.y0.min(y);
    b.y1 = b.y1.max(y);
    b.n += 1;
}

fn add(map: &mut HashMap<String, GeoBox>, s: String, x: f64, y: f64) {
    map.entry(s.clone()).and_modify(|b| grow(b, x, y)).or_insert(GeoBox { s, x0: x, y0: y, x1: x, y1: y, n: 1 });
}

/// Zahl in einem Feld: Wert, Stellen vor dem Komma, Stellen danach
#[derive(Debug, Clone, Copy)]
struct Num {
    v: f64,
    int: usize,
    frac: usize,
}

fn parse_num(s: &str, comma: bool) -> Option<Num> {
    let s = s.trim_matches(|c: char| !(c.is_ascii_digit() || c == '-' || c == '+'));
    let neg = s.starts_with('-');
    let s = s.trim_start_matches(['-', '+']);
    let (a, b) = match s.find(if comma { ',' } else { '.' }) {
        Some(i) => (&s[..i], &s[i + 1..]),
        None => (s, ""),
    };
    if a.is_empty() || !a.bytes().all(|c| c.is_ascii_digit()) || !b.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let v: f64 = format!("{a}.{}", if b.is_empty() { "0" } else { b }).parse().ok()?;
    Some(Num { v: if neg { -v } else { v }, int: a.trim_start_matches('0').len().max(1), frac: b.len() })
}

/// Zahlen einer Zeile. Trenner: Leerraum, `;`, Tab, `|`, `=`, `:`; ein Komma trennt Felder, außer es ist das einzige
/// Dezimalzeichen eines Feldes („3512345,12“)
fn numbers(line: &str, out: &mut Vec<Num>) {
    out.clear();
    for field in line.split(|c: char| c.is_whitespace() || matches!(c, ';' | '|' | '=' | ':' | '(' | ')' | '[' | ']')) {
        if field.is_empty() {
            continue;
        }
        let decimal_comma = !field.contains('.') && field.matches(',').count() == 1 && field.split(',').nth(1).is_some_and(|f| (1..=4).contains(&f.trim_end_matches(|c: char| !c.is_ascii_digit()).len()));
        if decimal_comma {
            if let Some(n) = parse_num(field, true) {
                out.push(n);
            }
            continue;
        }
        for part in field.split(',') {
            if let Some(n) = parse_num(part, false) {
                out.push(n);
            }
        }
    }
}

fn north(v: f64) -> bool {
    (NORTH.0..=NORTH.1).contains(&v)
}

/// Deutung eines Paars als (System, x, y); `a` steht vor `b` in der Zeile
fn classify(a: Num, b: Num) -> Option<(String, f64, f64)> {
    for (e, n) in [(a, b), (b, a)] {
        if !north(n.v) || n.int != 7 {
            continue;
        }
        // UTM mit Zonenvorsatz: 32 512345 → Zone 32
        if e.int == 8 {
            let zone = (e.v / 1_000_000.0).floor();
            let rest = e.v - zone * 1_000_000.0;
            if (31.0..=33.0).contains(&zone) && (160_000.0..=840_000.0).contains(&rest) {
                return Some((format!("utm{zone}"), rest, n.v));
            }
        }
        // Gauß-Krüger: Kennziffer des Streifens vorn (2–5)
        if e.int == 7 {
            let zone = (e.v / 1_000_000.0).floor();
            let rest = e.v - zone * 1_000_000.0;
            if (2.0..=5.0).contains(&zone) && (200_000.0..=800_000.0).contains(&rest) {
                return Some((format!("gk{zone}"), e.v, n.v));
            }
        }
        // UTM ohne Zone
        if e.int == 6 && (160_000.0..=840_000.0).contains(&e.v) {
            return Some(("utm".into(), e.v, n.v));
        }
    }
    // WGS84 dezimal: Breite 45–56, Länge 4–18, mindestens 4 Nachkommastellen (≈ 10 m)
    let lat = |x: Num| (45.0..=56.0).contains(&x.v) && x.frac >= 4;
    let lon = |x: Num| (4.0..=18.0).contains(&x.v) && x.frac >= 4;
    if lat(a) && lon(b) {
        return Some(("wgs".into(), b.v, a.v));
    }
    if lon(a) && lat(b) {
        return Some(("wgs".into(), a.v, b.v));
    }
    None
}

impl Acc {
    /// Weiter sammeln auf schon gespeicherten Boxen (Texterkennung kommt später dazu)
    pub fn from_boxes(boxes: &[GeoBox]) -> Self {
        Self { zoned: boxes.iter().map(|b| (b.s.clone(), b.clone())).collect() }
    }

    /// Text einer Seite durchgehen. Schnell, wenn kaum Ziffern drin sind (die meisten Seiten).
    pub fn scan(&mut self, text: &str) {
        // ein Paar braucht mindestens 6 + 7 Ziffern
        if text.bytes().filter(u8::is_ascii_digit).take(13).count() < 13 {
            return;
        }
        let mut nums = Vec::new();
        for line in text.lines() {
            if line.len() < 13 || line.bytes().filter(u8::is_ascii_digit).take(13).count() < 13 {
                continue;
            }
            numbers(line, &mut nums);
            let mut i = 0;
            while i + 1 < nums.len() {
                if let Some((s, x, y)) = classify(nums[i], nums[i + 1]) {
                    add(&mut self.zoned, s, x, y);
                    i += 2;
                } else {
                    i += 1;
                }
            }
        }
    }

    /// Boxen, die nach einer Baustelle aussehen (nicht zu groß), meiste Punkte zuerst
    pub fn finish(self) -> Vec<GeoBox> {
        let mut out: Vec<GeoBox> = self
            .zoned
            .into_values()
            .filter(|b| {
                let max = if b.s == "wgs" { MAX_EXTENT_DEG } else { MAX_EXTENT_M };
                b.x1 - b.x0 <= max && b.y1 - b.y0 <= max
            })
            .collect();
        out.sort_by(|a, b| b.n.cmp(&a.n).then(a.s.cmp(&b.s)));
        out.truncate(MAX_BOXES);
        out
    }

    pub fn is_empty(&self) -> bool {
        self.zoned.is_empty()
    }
}

// ---------------------------------------------------------------- Umrechnung

#[derive(Clone, Copy)]
struct Ellipsoid {
    a: f64,
    f: f64,
}
const GRS80: Ellipsoid = Ellipsoid { a: 6_378_137.0, f: 1.0 / 298.257_222_101 };
const BESSEL: Ellipsoid = Ellipsoid { a: 6_377_397.155, f: 1.0 / 299.152_812_8 };

/// Transversale Mercator (Krüger-Reihen, Karney 2011)
struct Tm {
    e: f64,
    a_rect: f64,
    alpha: [f64; 4],
    beta: [f64; 4],
    delta: [f64; 4],
    lon0: f64,
    k0: f64,
    fe: f64,
}

impl Tm {
    fn new(el: Ellipsoid, lon0_deg: f64, k0: f64, fe: f64) -> Self {
        let n = el.f / (2.0 - el.f);
        let (n2, n3, n4) = (n * n, n * n * n, n * n * n * n);
        Self {
            e: (el.f * (2.0 - el.f)).sqrt(),
            a_rect: el.a / (1.0 + n) * (1.0 + n2 / 4.0 + n4 / 64.0),
            alpha: [n / 2.0 - 2.0 * n2 / 3.0 + 5.0 * n3 / 16.0 + 41.0 * n4 / 180.0, 13.0 * n2 / 48.0 - 3.0 * n3 / 5.0 + 557.0 * n4 / 1440.0, 61.0 * n3 / 240.0 - 103.0 * n4 / 140.0, 49561.0 * n4 / 161_280.0],
            beta: [n / 2.0 - 2.0 * n2 / 3.0 + 37.0 * n3 / 96.0 - n4 / 360.0, n2 / 48.0 + n3 / 15.0 - 437.0 * n4 / 1440.0, 17.0 * n3 / 480.0 - 37.0 * n4 / 840.0, 4397.0 * n4 / 161_280.0],
            delta: [2.0 * n - 2.0 * n2 / 3.0 - 2.0 * n3 + 116.0 * n4 / 45.0, 7.0 * n2 / 3.0 - 8.0 * n3 / 5.0 - 227.0 * n4 / 45.0, 56.0 * n3 / 15.0 - 136.0 * n4 / 35.0, 4279.0 * n4 / 630.0],
            lon0: lon0_deg.to_radians(),
            k0,
            fe,
        }
    }

    /// Breite/Länge (Grad) → Rechts-/Hochwert
    fn forward(&self, lat: f64, lon: f64) -> (f64, f64) {
        let (phi, dl) = (lat.to_radians(), lon.to_radians() - self.lon0);
        let t = (phi.sin().atanh() - self.e * (self.e * phi.sin()).atanh()).sinh();
        let xi1 = t.atan2(dl.cos());
        let eta1 = (dl.sin() / (1.0 + t * t).sqrt()).atanh();
        let (mut xi, mut eta) = (xi1, eta1);
        for (j, a) in self.alpha.iter().enumerate() {
            let k = 2.0 * (j as f64 + 1.0);
            xi += a * (k * xi1).sin() * (k * eta1).cosh();
            eta += a * (k * xi1).cos() * (k * eta1).sinh();
        }
        (self.fe + self.k0 * self.a_rect * eta, self.k0 * self.a_rect * xi)
    }

    /// Rechts-/Hochwert → Breite/Länge (Grad)
    fn inverse(&self, x: f64, y: f64) -> (f64, f64) {
        let xi = y / (self.k0 * self.a_rect);
        let eta = (x - self.fe) / (self.k0 * self.a_rect);
        let (mut xi1, mut eta1) = (xi, eta);
        for (j, b) in self.beta.iter().enumerate() {
            let k = 2.0 * (j as f64 + 1.0);
            xi1 -= b * (k * xi).sin() * (k * eta).cosh();
            eta1 -= b * (k * xi).cos() * (k * eta).sinh();
        }
        let chi = (xi1.sin() / eta1.cosh()).asin();
        let mut phi = chi;
        for (j, d) in self.delta.iter().enumerate() {
            phi += d * (2.0 * (j as f64 + 1.0) * chi).sin();
        }
        (phi.to_degrees(), (self.lon0 + eta1.sinh().atan2(xi1.cos())).to_degrees())
    }
}

fn utm(zone: u8) -> Tm {
    Tm::new(GRS80, f64::from(zone) * 6.0 - 183.0, 0.9996, 500_000.0)
}

fn gk(zone: u8) -> Tm {
    Tm::new(BESSEL, f64::from(zone) * 3.0, 1.0, f64::from(zone) * 1_000_000.0 + 500_000.0)
}

fn to_ecef(el: Ellipsoid, lat: f64, lon: f64) -> [f64; 3] {
    let e2 = el.f * (2.0 - el.f);
    let (p, l) = (lat.to_radians(), lon.to_radians());
    let n = el.a / (1.0 - e2 * p.sin().powi(2)).sqrt();
    [n * p.cos() * l.cos(), n * p.cos() * l.sin(), n * (1.0 - e2) * p.sin()]
}

fn from_ecef(el: Ellipsoid, x: [f64; 3]) -> (f64, f64) {
    let e2 = el.f * (2.0 - el.f);
    let p = x[0].hypot(x[1]);
    let mut lat = x[2].atan2(p * (1.0 - e2));
    for _ in 0..5 {
        let n = el.a / (1.0 - e2 * lat.sin().powi(2)).sqrt();
        lat = (x[2] + e2 * n * lat.sin()).atan2(p);
    }
    (lat.to_degrees(), x[1].atan2(x[0]).to_degrees())
}

/// DHDN → ETRS89, Positionsvektor (wie PROJ `towgs84=598.1,73.7,418.2,0.202,0.045,-2.455,6.7`); `back` = umgekehrt
fn helmert(x: [f64; 3], back: bool) -> [f64; 3] {
    let sec = std::f64::consts::PI / 180.0 / 3600.0;
    let sign = if back { -1.0 } else { 1.0 };
    let (t, r, s) = ([598.1 * sign, 73.7 * sign, 418.2 * sign], [0.202 * sec * sign, 0.045 * sec * sign, -2.455 * sec * sign], 1.0 + 6.7e-6 * sign);
    [t[0] + s * (x[0] - r[2] * x[1] + r[1] * x[2]), t[1] + s * (r[2] * x[0] + x[1] - r[0] * x[2]), t[2] + s * (-r[1] * x[0] + r[0] * x[1] + x[2])]
}

/// ETRS89 (≈ WGS84) Breite/Länge → Koordinaten im System `s` (für "utm" die Zone angeben)
fn project(s: &str, lat: f64, lon: f64, utm_zone: u8) -> Option<(f64, f64)> {
    if s == "wgs" {
        return Some((lon, lat));
    }
    if s == "utm" {
        return Some(utm(utm_zone).forward(lat, lon));
    }
    if let Some(z) = s.strip_prefix("utm").and_then(|z| z.parse::<u8>().ok()) {
        return Some(utm(z).forward(lat, lon));
    }
    if let Some(z) = s.strip_prefix("gk").and_then(|z| z.parse::<u8>().ok()) {
        let (blat, blon) = from_ecef(BESSEL, helmert(to_ecef(GRS80, lat, lon), true));
        return Some(gk(z).forward(blat, blon));
    }
    None
}

/// Koordinaten im System `s` → ETRS89 Breite/Länge
fn unproject(s: &str, x: f64, y: f64, utm_zone: u8) -> Option<(f64, f64)> {
    if s == "wgs" {
        return Some((y, x));
    }
    if s == "utm" {
        return Some(utm(utm_zone).inverse(x, y));
    }
    if let Some(z) = s.strip_prefix("utm").and_then(|z| z.parse::<u8>().ok()) {
        return Some(utm(z).inverse(x, y));
    }
    if let Some(z) = s.strip_prefix("gk").and_then(|z| z.parse::<u8>().ok()) {
        let (blat, blon) = gk(z).inverse(x, y);
        return Some(from_ecef(GRS80, helmert(to_ecef(BESSEL, blat, blon), false)));
    }
    None
}

// ---------------------------------------------------------------- Suche

/// Eine Deutung der eingegebenen Koordinate
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// "utm32", "utm33", "gk3", "wgs" (Zone bei UTM ohne Vorsatz geraten)
    pub system: String,
    pub lat: f64,
    pub lon: f64,
    /// Rechts-/Hochwert bzw. Länge/Breite in diesem System (zum eindeutigen Umschreiben der Eingabe)
    pub x: f64,
    pub y: f64,
    /// aus mehreren möglichen Systemen geraten (Zone, Reihenfolge)
    pub guessed: bool,
}

/// Deutungen einer Eingabe aus zwei (oder drei, mit Höhe) Zahlen; die erste ist der Vorschlag. Leer = keine Koordinate.
pub fn readings(query: &str) -> Vec<Reading> {
    let mut nums = Vec::new();
    numbers(query, &mut nums);
    // „32U 512345 5401234“ und „E 512345 N 5401234“: Buchstaben dazwischen stören nicht, Höhe am Ende auch nicht
    let mut zone_hint: Option<u8> = None;
    for w in query.split_whitespace() {
        let w = w.trim_end_matches(|c: char| c.is_ascii_alphabetic());
        if let Ok(z) = w.parse::<u8>() {
            if (31..=33).contains(&z) && nums.len() >= 3 {
                zone_hint = Some(z);
            }
        }
    }
    let nums: Vec<Num> = nums.into_iter().filter(|n| !(zone_hint.is_some() && n.int <= 2 && n.frac == 0 && (31.0..=33.0).contains(&n.v))).collect();
    if !(2..=3).contains(&nums.len()) {
        return Vec::new();
    }
    let Some((s, x, y)) = classify(nums[0], nums[1]) else { return Vec::new() };
    let mut out = Vec::new();
    let mut push = |system: String, zone: u8, guessed: bool| {
        if let Some((lat, lon)) = unproject(&system, x, y, zone) {
            if (44.0..=57.0).contains(&lat) && (2.0..=20.0).contains(&lon) {
                out.push(Reading { system: if system == "utm" { format!("utm{zone}") } else { system }, lat, lon, x, y, guessed });
            }
        }
    };
    if s == "utm" {
        // ohne Zone: 32 zuerst (der größte Teil Deutschlands), dann 33 und 31
        let first = zone_hint.unwrap_or(32);
        push("utm".into(), first, zone_hint.is_none());
        if zone_hint.is_none() {
            push("utm".into(), 33, true);
            push("utm".into(), 31, true);
        }
    } else {
        push(s.clone(), 32, false);
        // Streifen 5 mit Hochwert vorn sieht aus wie Hochwert/Rechtswert vertauscht: beide anbieten
        if s.starts_with("gk") {
            if let Some((s2, x2, y2)) = classify(nums[1], nums[0]).filter(|(s2, x2, _)| *s2 != s || (*x2 - x).abs() > 1.0) {
                if let Some((lat, lon)) = unproject(&s2, x2, y2, 32) {
                    for r in &mut out {
                        r.guessed = true;
                    }
                    out.push(Reading { system: s2, lat, lon, x: x2, y: y2, guessed: true });
                }
            }
        }
    }
    out
}

/// Abstand (m) des Punkts zur Box; 0 = innen. `None`: System passt nicht (z. B. falsche Zone weit weg).
/// "utm" (Box ohne Zone): die Zone der Deutung bzw. 32/33/31; geliefert wird die passende Zone.
pub fn distance(b: &GeoBox, r: &Reading) -> Option<(f64, Option<u8>)> {
    let zones: Vec<u8> = if b.s == "utm" {
        let mine = r.system.strip_prefix("utm").and_then(|z| z.parse().ok());
        mine.into_iter().chain([32, 33, 31]).collect()
    } else {
        vec![32]
    };
    let mut best: Option<(f64, Option<u8>)> = None;
    for z in zones {
        let (x, y) = project(&b.s, r.lat, r.lon, z)?;
        let (dx, dy) = ((b.x0 - x).max(x - b.x1).max(0.0), (b.y0 - y).max(y - b.y1).max(0.0));
        // Grad in Meter (grob, für die Nähe)
        let d = if b.s == "wgs" { (dx * 111_000.0 * r.lat.to_radians().cos()).hypot(dy * 111_000.0) } else { dx.hypot(dy) };
        if best.is_none_or(|(bd, _)| d < bd) {
            best = Some((d, (b.s == "utm").then_some(z)));
        }
    }
    best
}

/// Box einer Datei in ETRS89 (≈ WGS84) für die Karte der Suche (#246): [Süd, West, Nord, Ost] aus den vier Ecken.
/// `zone`: Zone einer Box ohne Zonenvorsatz ("utm"), wie sie `distance` geliefert hat.
pub fn wgs_bounds(b: &GeoBox, zone: Option<u8>) -> Option<[f64; 4]> {
    let z = zone.unwrap_or(32);
    let corners = [(b.x0, b.y0), (b.x0, b.y1), (b.x1, b.y0), (b.x1, b.y1)];
    let mut out = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for (x, y) in corners {
        let (lat, lon) = unproject(&b.s, x, y, z)?;
        if !lat.is_finite() || !lon.is_finite() {
            return None;
        }
        out = [out[0].min(lat), out[1].min(lon), out[2].max(lat), out[3].max(lon)];
    }
    Some(out)
}

/// Passt die Box zur Deutung (innen oder nah)? Mit Abstand und ggf. geratener Zone der Datei
pub fn matches(boxes: &[GeoBox], r: &Reading) -> Option<(f64, Option<u8>, String)> {
    boxes.iter().filter_map(|b| distance(b, r).filter(|(d, _)| *d <= NEAR_M).map(|(d, z)| (d, z, b.s.clone()))).min_by(|a, b| a.0.total_cmp(&b.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: (f64, f64), b: (f64, f64), tol: f64) -> bool {
        (a.0 - b.0).abs() <= tol && (a.1 - b.1).abs() <= tol
    }

    // Prüfwerte: PROJ 9.8 (cs2cs), Stuttgart, Berlin, München, Allgäu
    const PTS: [(f64, f64); 4] = [(48.78, 9.18), (52.52, 13.405), (48.1374, 11.5761), (47.5, 10.0)];
    const UTM32: [(f64, f64); 4] = [(513_223.539, 5_403_015.518), (798_812.803, 5_827_999.900), (691_647.665, 5_334_781.526), (575_313.102, 5_261_214.318)];
    const UTM33: [(f64, f64); 4] = [(72_535.817, 5_419_356.616), (391_779.259, 5_820_072.159), (245_287.840, 5_337_243.018), (123_474.413, 5_272_857.280)];
    const GK3: [(f64, f64); 4] = [(3_513_304.512, 5_404_737.597), (3_799_004.458, 5_829_895.075), (3_691_800.914, 5_336_477.706), (3_575_420.202, 5_262_879.932)];
    const GK4: [(f64, f64); 4] = [(4_292_866.115, 5_408_556.039), (4_595_471.685, 5_821_692.367), (4_468_558.142, 5_333_350.023), (4_349_423.588, 5_264_330.974)];

    #[test]
    fn wgs_bounds_contain_the_points() {
        // Box um Stuttgart in UTM 32 (±100 m) bzw. GK 3: zurück in Breite/Länge enthält sie den Punkt, wenige 100 m groß
        let (x, y) = UTM32[0];
        let b = GeoBox { s: "utm32".into(), x0: x - 100.0, y0: y - 100.0, x1: x + 100.0, y1: y + 100.0, n: 4 };
        let [s, w, n, e] = wgs_bounds(&b, None).unwrap();
        assert!(s < 48.78 && 48.78 < n && w < 9.18 && 9.18 < e, "{s} {w} {n} {e}");
        assert!((n - s) * 111_000.0 < 250.0 && (n - s) * 111_000.0 > 150.0);
        let (x, y) = GK3[0];
        let b = GeoBox { s: "gk3".into(), x0: x - 50.0, y0: y - 50.0, x1: x + 50.0, y1: y + 50.0, n: 2 };
        let [s, w, n, e] = wgs_bounds(&b, None).unwrap();
        assert!(s < 48.78 && 48.78 < n && w < 9.18 && 9.18 < e, "{s} {w} {n} {e}");
        // ohne Zonenvorsatz: Zone aus der Suche
        let (x, y) = UTM33[1];
        let b = GeoBox { s: "utm".into(), x0: x - 10.0, y0: y - 10.0, x1: x + 10.0, y1: y + 10.0, n: 1 };
        let [s, w, n, e] = wgs_bounds(&b, Some(33)).unwrap();
        assert!(s < 52.52 && 52.52 < n && w < 13.405 && 13.405 < e, "{s} {w} {n} {e}");
    }

    #[test]
    fn projections_match_proj() {
        for (i, (lat, lon)) in PTS.iter().enumerate() {
            assert!(close(project("utm32", *lat, *lon, 0).unwrap(), UTM32[i], 0.005), "utm32 {i}");
            assert!(close(project("utm33", *lat, *lon, 0).unwrap(), UTM33[i], 0.005), "utm33 {i}");
            // Helmert hin und zurück wie PROJ (Millimeter bis wenige Zentimeter)
            assert!(close(project("gk3", *lat, *lon, 0).unwrap(), GK3[i], 0.05), "gk3 {i}: {:?}", project("gk3", *lat, *lon, 0));
            assert!(close(project("gk4", *lat, *lon, 0).unwrap(), GK4[i], 0.05), "gk4 {i}");
            let back = unproject("gk3", GK3[i].0, GK3[i].1, 0).unwrap();
            assert!(close(back, (*lat, *lon), 1e-6), "gk3 zurück {i}: {back:?}");
            let back = unproject("utm33", UTM33[i].0, UTM33[i].1, 0).unwrap();
            assert!(close(back, (*lat, *lon), 1e-8), "utm33 zurück {i}");
        }
    }

    fn scan(text: &str) -> Vec<GeoBox> {
        let mut a = Acc::default();
        a.scan(text);
        a.finish()
    }

    #[test]
    fn finds_boxes_in_coordinate_lists() {
        // Punktliste wie aus dem Controller (CSV, Punkt, Rechts, Hoch, Höhe, Code)
        let b = scan("1,32513223.539,5403015.518,245.300,GP\n2,32513240.000,5403030.000,245.410,GP\nBemerkung\n");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].s, "utm32");
        assert!((b[0].x0 - 513_223.539).abs() < 1e-6 && (b[0].x1 - 513_240.0).abs() < 1e-6 && b[0].n == 2, "{b:?}");
        // GK mit Leerzeichen und deutschem Komma, Hochwert vorn auch
        let b = scan("P1 3513304,51 5404737,60 245,3\nP2 5404750,00 3513310,00\n");
        assert_eq!((b[0].s.as_str(), b[0].n), ("gk3", 2), "{b:?}");
        // UTM ohne Zone, Tabelle mit Semikolon
        let b = scan("Nr;Rechtswert;Hochwert\n10;513223.54;5403015.52\n");
        assert_eq!(b[0].s, "utm");
        // WGS84
        let b = scan("Lage: 48.780012, 9.180034\n");
        assert_eq!(b[0].s, "wgs");
        assert!((b[0].y0 - 48.780_012).abs() < 1e-9);
    }

    #[test]
    fn ignores_numbers_that_are_no_coordinates() {
        assert!(scan("Rechnung 2026-11-25 Betrag 1.234,56 € IBAN DE12 3456 7890 1234 5678 90").is_empty());
        assert!(scan("Tel. 0731 1234567, Fax 0731 7654321, Az. 5401234").is_empty());
        assert!(scan("Fläche 512345 m² bei 1234567 Einwohnern").is_empty());
        // zwei Baustellen 300 km auseinander in einem System: keine Box (das wäre keine Baustelle)
        assert!(scan("32513223 5403015\n32813223 5703015\n").is_empty());
    }

    #[test]
    fn readings_show_what_is_guessed() {
        // mit Zonenvorsatz eindeutig
        let r = readings("32513223.539 5403015.518");
        assert_eq!(r.len(), 1);
        assert_eq!((r[0].system.as_str(), r[0].guessed), ("utm32", false));
        assert!(close((r[0].lat, r[0].lon), PTS[0], 1e-7));
        // ohne Zone: 32 vorgeschlagen, 33 und 31 wählbar
        let r = readings("513223.539, 5403015.518");
        assert_eq!(r.iter().map(|r| r.system.as_str()).collect::<Vec<_>>(), vec!["utm32", "utm33", "utm31"]);
        assert!(r.iter().all(|r| r.guessed));
        // Zone ausdrücklich: „32U“ bzw. „33 …“ mit drei Zahlen
        let r = readings("33U 391779 5820072");
        assert_eq!((r[0].system.as_str(), r[0].guessed, r.len()), ("utm33", false, 1));
        // GK
        let r = readings("R 3513304.51 H 5404737.60");
        assert_eq!(r[0].system, "gk3");
        assert!(close((r[0].lat, r[0].lon), PTS[0], 1e-5), "{r:?}");
        // WGS84 beide Reihenfolgen
        assert_eq!(readings("48.7800, 9.1800")[0].system, "wgs");
        assert_eq!(readings("9.1800 48.7800")[0].system, "wgs");
        // keine Koordinate
        assert!(readings("Plan 2026").is_empty());
        assert!(readings("Musterstraße 12").is_empty());
    }

    #[test]
    fn query_finds_files_across_systems() {
        // Datei in GK3, Suche in UTM32 (Stuttgart, 2 m daneben) und umgekehrt; Datei ohne Zone, Suche in UTM33
        let gk_file = scan("3513304.51 5404737.60\n3513404.51 5404837.60\n");
        let r = &readings("32513225 5403017")[0];
        assert!(matches(&gk_file, r).is_some_and(|(d, _, s)| d < 5.0 && s == "gk3"), "{:?}", matches(&gk_file, r));
        let utm_file = scan("391779.259 5820072.159\n");
        let r = &readings("52.5200, 13.4050")[0];
        let (d, zone, _) = matches(&utm_file, r).unwrap();
        assert!(d < 1.0 && zone == Some(33), "Datei ohne Zone: Zone 33 erkannt");
        // weit weg: kein Treffer
        assert!(matches(&gk_file, &readings("48.1374, 11.5761")[0]).is_none());
        // in der Nähe (300 m) ja, 2 km nicht
        let r = &readings("32513223 5403315")[0];
        assert!(matches(&scan("32513223 5403015\n"), r).is_some());
        let r = &readings("32513223 5405015")[0];
        assert!(matches(&scan("32513223 5403015\n"), r).is_none());
    }
}
