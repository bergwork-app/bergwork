//! Wörter für die Inhaltssuche: ein Tokenizer für Index, Anfrage und Fundstellen.
//!
//! - Zahlen bleiben am Stück: „32539144,625“ und „32539144.625“ sind dasselbe Wort (Komma = Punkt), ebenso
//!   „1.234,50“ → „1.234.50“. So findet man Koordinaten, Beträge und Aktenzeichen als Ganzes.
//! - Klein, Akzente gefaltet wie die Namenssuche (`index::fold`: ä → a, ß → ss).
//! - Deutscher Wortstamm (Snowball): „Grenzsteine“ findet „Grenzstein“, „Pläne“ findet „Plan“.
//!
//! Die Anfrage nimmt je Wort den Stamm **oder** den Wortanfang (Tippen: „grenzst“ findet „Grenzstein“). Fundstellen
//! werden mit demselben Tokenizer im gespeicherten Text gesucht, damit Markierung und Treffer übereinstimmen.

use rust_stemmers::{Algorithm, Stemmer};
use serde::Serialize;
use tantivy::tokenizer::{Token, TokenStream, Tokenizer};

pub const NAME: &str = "bw";

/// Ein Wort im Text: Byte-Bereich und Suchform (gefaltet, gestemmt)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    pub from: usize,
    pub to: usize,
    /// gefaltet, ohne Stamm (für Wortanfänge)
    pub folded: String,
    /// gefaltet und gestemmt (Zahlen unverändert)
    pub stem: String,
}

fn is_sep(c: char) -> bool {
    c == '.' || c == ','
}

/// Wörter eines Texts (Zahlen am Stück, siehe Modul)
pub fn words(text: &str) -> Vec<Word> {
    let stemmer = Stemmer::create(Algorithm::German);
    let mut out = Vec::new();
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut i = 0;
    while i < chars.len() {
        let (from, c) = chars[i];
        if !c.is_alphanumeric() {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        loop {
            while j < chars.len() && chars[j].1.is_alphanumeric() {
                j += 1;
            }
            // Ziffer . oder , Ziffer: Zahl geht weiter
            if j + 1 < chars.len() && is_sep(chars[j].1) && chars[j - 1].1.is_ascii_digit() && chars[j + 1].1.is_ascii_digit() {
                j += 2;
                continue;
            }
            break;
        }
        let to = chars.get(j).map_or(text.len(), |c| c.0);
        let raw = &text[from..to];
        let folded: String = crate::index::fold(raw).chars().map(|c| if c == ',' { '.' } else { c }).collect();
        let numeric = folded.chars().any(|c| c.is_ascii_digit());
        let stem = if numeric || folded.chars().count() < 3 { folded.clone() } else { stemmer.stem(&folded).into_owned() };
        out.push(Word { from, to, folded, stem });
        i = j;
    }
    out
}

/// Tantivy-Tokenizer über [`words`]
#[derive(Clone, Default)]
pub struct BwTokenizer {
    token: Token,
}

pub struct BwStream<'a> {
    words: std::vec::IntoIter<Word>,
    token: &'a mut Token,
}

impl Tokenizer for BwTokenizer {
    type TokenStream<'a> = BwStream<'a>;
    fn token_stream<'a>(&'a mut self, text: &'a str) -> BwStream<'a> {
        self.token.reset();
        BwStream { words: words(text).into_iter(), token: &mut self.token }
    }
}

impl TokenStream for BwStream<'_> {
    fn advance(&mut self) -> bool {
        let Some(w) = self.words.next() else { return false };
        // überlange „Wörter“ (Base64, Hashes) bringen nichts und blähen das Wörterbuch auf
        if w.stem.len() > 64 {
            return self.advance();
        }
        self.token.position = self.token.position.wrapping_add(1);
        self.token.offset_from = w.from;
        self.token.offset_to = w.to;
        self.token.text.clear();
        self.token.text.push_str(&w.stem);
        true
    }
    fn token(&self) -> &Token {
        self.token
    }
    fn token_mut(&mut self) -> &mut Token {
        self.token
    }
}

/// Ein Suchwort: Stamm (ganzes Wort) und Wortanfang (beim Tippen)
#[derive(Debug, Clone)]
pub struct Needle {
    pub stem: String,
    pub prefix: String,
}

pub fn needles(query: &str) -> Vec<Needle> {
    let mut out: Vec<Needle> = Vec::new();
    for w in words(query) {
        if !out.iter().any(|n| n.prefix == w.folded) {
            out.push(Needle { stem: w.stem, prefix: w.folded });
        }
    }
    out
}

impl Needle {
    pub fn matches(&self, w: &Word) -> bool {
        w.stem == self.stem || (self.prefix.chars().count() >= 2 && w.folded.starts_with(&self.prefix))
    }
}

/// Fundstelle: eine Zeile mit markierten Wörtern
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Spot {
    /// Seite, Folie bzw. Blatt (ab 1); fehlt bei Dateien ohne Seiten
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    /// Zeile in der Seite (ab 1)
    pub line: u32,
    /// Ausschnitt der Zeile; `parts` abwechselnd normal/markiert, beginnend mit normal
    pub parts: Vec<String>,
    /// aus der Texterkennung
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ocr: bool,
}

const CONTEXT: usize = 70;

/// Fundstellen in einem Seitentext: je Zeile mit Treffer eine Stelle (Ausschnitt um den ersten Treffer). Gibt die
/// Stellen und ob jedes Suchwort irgendwo vorkam.
pub fn spots(text: &str, needles: &[Needle], page: Option<u32>, ocr: bool, max: usize) -> (Vec<Spot>, usize) {
    if needles.is_empty() {
        return (Vec::new(), 0);
    }
    let ws = words(text);
    let hits: Vec<&Word> = ws.iter().filter(|w| needles.iter().any(|n| n.matches(w))).collect();
    let mut out = Vec::new();
    let mut total = 0;
    let mut k = 0;
    while k < hits.len() {
        // alle Treffer derselben Zeile
        let line_start = text[..hits[k].from].rfind('\n').map_or(0, |p| p + 1);
        let line_end = text[hits[k].from..].find('\n').map_or(text.len(), |p| hits[k].from + p);
        let mut on_line = Vec::new();
        while k < hits.len() && hits[k].from < line_end {
            on_line.push(hits[k]);
            k += 1;
        }
        total += 1;
        if out.len() >= max {
            continue;
        }
        let line = text[..line_start].matches('\n').count() + 1;
        // Ausschnitt: ab ~CONTEXT Zeichen vor dem ersten Treffer, ~2×CONTEXT danach, an Zeichengrenzen
        let first = on_line[0].from;
        let mut from = first.saturating_sub(CONTEXT).max(line_start);
        while !text.is_char_boundary(from) {
            from += 1;
        }
        let mut to = (first + CONTEXT * 2).min(line_end);
        while !text.is_char_boundary(to) {
            to -= 1;
        }
        let mut parts = Vec::new();
        let mut at = from;
        for w in on_line.iter().filter(|w| w.from >= from && w.to <= to) {
            parts.push(squash(&text[at..w.from]));
            parts.push(text[w.from..w.to].to_string());
            at = w.to;
        }
        parts.push(squash(&text[at..to]));
        if from > line_start {
            parts[0].insert(0, '…');
        }
        if to < line_end {
            if let Some(last) = parts.last_mut() {
                last.push('…');
            }
        }
        let first_part = std::mem::take(&mut parts[0]);
        parts[0] = first_part.trim_start().to_string();
        out.push(Spot { page, line: u32::try_from(line).unwrap_or(u32::MAX), parts, ocr });
    }
    (out, total)
}

/// Leerraum und Steuerzeichen zu je einem Leerzeichen
fn squash(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if c.is_whitespace() || c.is_control() {
            if !space {
                out.push(' ');
            }
            space = true;
        } else {
            out.push(c);
            space = false;
        }
    }
    out
}

/// Texterkennung trennt Zahlen gern auf („32539144 .625“, „5612 , 04“): Leerraum um . und , zwischen Ziffern entfernen,
/// wenn vor dem Trennzeichen Leerraum steht (eine Aufzählung „1, 2, 3“ bleibt)
pub fn join_ocr_numbers(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            out.push(c);
            // Ziffer, Leerraum*, [.,], Leerraum*, Ziffer
            let mut j = i + 1;
            while j < chars.len() && (chars[j] == ' ' || chars[j] == '\t') {
                j += 1;
            }
            if j < chars.len() && is_sep(chars[j]) {
                let mut k = j + 1;
                while k < chars.len() && (chars[k] == ' ' || chars[k] == '\t') {
                    k += 1;
                }
                if k < chars.len() && chars[k].is_ascii_digit() && j > i + 1 {
                    out.push(chars[j]);
                    i = k;
                    continue;
                }
            }
            i += 1;
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stems(t: &str) -> Vec<String> {
        words(t).into_iter().map(|w| w.stem).collect()
    }

    #[test]
    fn numbers_stay_whole_and_comma_is_point() {
        assert_eq!(stems("Rechtswert 32539144,625 m"), vec!["rechtswert", "32539144.625", "m"]);
        assert_eq!(stems("32539144.625"), vec!["32539144.625"]);
        assert_eq!(stems("Summe 1.234,50 €"), vec!["summ", "1.234.50"]);
        // Satzende nach Zahl bleibt Satzende
        assert_eq!(stems("Punkt 17. Danach"), vec!["punkt", "17", "danach"]);
    }

    #[test]
    fn german_stems_and_umlauts() {
        let a = needles("Grenzsteine");
        let w = words("Der Grenzstein am Nordrand");
        assert!(w.iter().any(|w| a[0].matches(w)));
        let plaene = needles("Pläne");
        assert!(words("Plan und Plane").iter().any(|w| plaene[0].matches(w)));
        // Wortanfang beim Tippen
        let typing = needles("grenzst");
        assert!(w.iter().any(|w| typing[0].matches(w)));
    }

    #[test]
    fn spots_have_lines_pages_and_marks() {
        let text = "Kopf\nErste Zeile ohne\nHier steht der Grenzstein und noch ein grenzstein\nEnde";
        let (s, total) = spots(text, &needles("grenzstein"), Some(3), false, 5);
        assert_eq!(total, 1);
        assert_eq!(s[0].page, Some(3));
        assert_eq!(s[0].line, 3);
        assert_eq!(s[0].parts, vec!["Hier steht der ", "Grenzstein", " und noch ein ", "grenzstein", ""]);
        let long = format!("{}Ziel{}", "x ".repeat(100), " y".repeat(200));
        let (s, _) = spots(&long, &needles("ziel"), None, true, 5);
        assert!(s[0].parts[0].starts_with('…') && s[0].parts.last().unwrap().ends_with('…') && s[0].ocr);
    }

    #[test]
    fn ocr_numbers_are_joined() {
        assert_eq!(join_ocr_numbers("RW 32539144 .625 HW 5612 , 04"), "RW 32539144.625 HW 5612,04");
        assert_eq!(join_ocr_numbers("1, 2, 3"), "1, 2, 3");
        assert_eq!(join_ocr_numbers("Seite 3. Ende"), "Seite 3. Ende");
    }
}
