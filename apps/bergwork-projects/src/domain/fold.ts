// Suchform eines Textes – eine Regel für alle Suchen der App (Seitenleiste, Strg K, Dateinamen, Projektwahl;
// Rückmeldung 22.11.2026, Nice-to-have Punkt 9): Groß/klein egal, Akzente weg, Umlaute in beiden Schreibweisen
// (ä = ae = a, ö = oe = o, ü = ue = u), ß = ss, Trennzeichen (- _ . / \) zählen nicht.
//   „muhlenhof“, „muehlenhof“ → Mühlenhof · „strasse“ → Straße · „4711“ → 47-11
// Beide Seiten (Text und Suchbegriff) gehen durch dieselbe Funktion; Treffer sind Teilstrings der gefalteten Form.
// Der Datei-Index (src-tauri/src/index.rs `fold`) faltet Akzente und ß gleich; die übrigen Schreibweisen ergänzt
// `platform/fileindex.ts` an der Anfrage.

// Schnell genug für den Suchtext von Strg K (30 000 Mails ≈ 10 MB im großen Prüfmandanten): wenige Durchläufe mit
// festen Ersetzungen (Rückruf je Treffer kostete das Doppelte); übrige Akzente (selten) zerlegt `normalize("NFD")`.
const NON_ASCII = /[^\x00-\x7f]/;
const OTHER = /[\u00c0-\u024f\u0300-\u036f]/;
const MARKS = /[\u0300-\u036f]/g;

export function fold(text: string): string {
  let s = text.toLowerCase();
  if (NON_ASCII.test(s)) {
    s = s.replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ß/g, "ss");
    if (OTHER.test(s)) s = s.normalize("NFD").replace(MARKS, "");
  }
  // ae/oe/ue → a/o/u; Trennzeichen zählen nicht (ohne Vokal ist $1 leer)
  return s.replace(/([aou])e|[-_./\\]+/g, "$1");
}

/** Suchbegriffe: je Wort einzeln gefaltet (alle müssen vorkommen, beliebige Reihenfolge); leere fallen weg */
export function foldTerms(query: string): string[] {
  return query.trim().split(/\s+/).map(fold).filter(Boolean);
}

/** Kommen alle Begriffe in den Teilen vor? (ohne Begriffe: ja) */
export function foldMatches(terms: readonly string[], ...parts: (string | undefined)[]): boolean {
  if (!terms.length) return true;
  const hay = fold(parts.filter(Boolean).join("\u0000"));
  return terms.every((t) => hay.includes(t));
}

/** Prüfer für eine Eingabe: `matcher("4711")("47-11 Mühlenhof")` */
export function matcher(query: string): (...parts: (string | undefined)[]) => boolean {
  const terms = foldTerms(query);
  return (...parts) => foldMatches(terms, ...parts);
}
