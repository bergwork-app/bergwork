// Prüfrahmen gegen Overfitting (docs/VERALLGEMEINERUNG.md §4 Punkt 12, §5.2): Fachbegriffe aus Florians Büro
// (Vermessung) und aus den Standard-Beispieldaten gehören nur in Beispieldaten (`domain/seed*.ts`, `src/demo/`,
// Mock, Tests) – nicht in Code, Kommentare oder Übersetzungen. Dazu: kein Verhalten an Anzeigenamen per Regex.
//
// Ausnahme nur begründet: Kommentar `overfit-ok: <Grund>` in derselben oder der Zeile davor, oder ein Eintrag in
// ALLOW (für Stellen, die ein geplantes Paket ablöst). Einträge, die nichts mehr finden, meldet der Test als veraltet.

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const SRC = new URL("../", import.meta.url).pathname;
/** Node-Dateizugriff ohne @types/node (wie api.test.ts) */
interface Fs {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
}
let fs: Fs;

/** Beispieldaten und Fremdcode: dort sind Fachbegriffe richtig */
const DATA = [/^vendor\//, /^demo\//, /^domain\/seed[^/]*\.ts$/, /^domain\/insights-seed\.ts$/, /^graph\/mock\//, /\.test\.tsx?$/];

/** Wortliste: Fachbegriffe der Vermessung und Namen/Formate aus den Standard-Beispieldaten (auch englisch) */
const WORDS: [RegExp, string][] = [
  [/Vermess/i, "Vermessung"],
  [/Gemarkung/i, "Gemarkung"],
  [/Flurst(ü|ue)ck/i, "Flurstück"],
  [/Kataster/i, "Kataster"],
  [/ÖbVI/i, "ÖbVI"],
  [/Absteck/i, "Absteckung"],
  [/Schnurgerüst/i, "Schnurgerüst"],
  [/Baulast/i, "Baulast"],
  [/Lageplan/i, "Lageplan"],
  [/Kanaldeckel/i, "Kanaldeckel"],
  [/Tachymeter|\bTS1\d\b|\bGNSS\b/i, "Messgerät"],
  [/Liegenschaft|Fortf(ü|ue)hrung|Grundbuch/i, "Liegenschaftswesen"],
  [/Behörde|\bAmt\b|beim Amt/, "Behörde/Amt"],
  [/Außendienst/i, "Außendienst"],
  [/Auftraggeber|Architekt|Bauherr/i, "Rolle aus der Vorlage"],
  [/Bearbeitung extern/i, "Statusname"],
  [/\b0\d_(Eingang|Ausgang)\b/i, "Ordnername"],
  [/Kerbler|Sonnenhain|Alex Weber/i, "Name aus den Beispieldaten"],
  [/(?<![\d.:/-])2\d-0\d\d(?![\d:-])/, "Projektnummer im Format JJ-NNN"],
  [/surveyor|cadastr|stake-?out|site plan|land regist/i, "Vermessung (englisch)"],
];

/** Regex-Literale, die auf Anzeigenamen (Status, Ordner, Termine) reagieren würden */
const NAME_REGEX = /eingang|ausgang|abgeschlossen|erledigt|fertig|extern|wartet|beim|urlaub|krank|feiertag|inbox|outbox|incoming|outgoing|completed|waiting|vacation/i;

/** Geplante Ablösung durch ein anderes Paket: Datei, Fundstelle (Teil der Zeile), Grund */
const ALLOW: { file: string; match: string; reason: string }[] = [
  { file: "features/onboarding/CompanySetupDialog.tsx", match: '"26-031"', reason: "Beispielnummer im Ordnermuster – Paket 3 (Nummernschema, A1)" },
  { file: "features/projects/TemplatesView.tsx", match: "rollen.auftraggeber", reason: "Entwurf an feste Rolle – Paket 4 (A5)" },
  { file: "domain/workspace.ts", match: "01_Eingang/…", reason: "Migration alter Stände (Paket 3): beschreibt den früheren Ordnernamen" },
];

interface Hit {
  file: string;
  line: number;
  what: string;
  text: string;
}

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(SRC + dir)) {
      const rel = dir ? `${dir}/${name}` : name;
      if (fs.statSync(SRC + rel).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(name)) out.push(rel);
    }
  };
  walk("");
  return out.filter((f) => !DATA.some((r) => r.test(f))).sort();
}

const okAt = (lines: string[], i: number) => /overfit-ok:\s*\S/.test(lines[i] ?? "") || /overfit-ok:\s*\S/.test(lines[i - 1] ?? "");

function scan(file: string): Hit[] {
  const text = fs.readFileSync(SRC + file, "utf8");
  const lines = text.split("\n");
  const hits: Hit[] = [];
  lines.forEach((line, i) => {
    for (const [re, what] of WORDS) if (re.test(line) && !okAt(lines, i)) hits.push({ file, line: i + 1, what, text: line.trim() });
  });
  // Regex-Literale über den TypeScript-Parser (nicht in Kommentaren oder Strings)
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral && NAME_REGEX.test(node.getText(sf))) {
      const i = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
      if (!okAt(lines, i)) hits.push({ file, line: i + 1, what: "Regex auf Anzeigenamen", text: lines[i]!.trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

const allowed = (h: Hit) => ALLOW.some((a) => a.file === h.file && h.text.includes(a.match));

describe("Overfitting-Prüfung", () => {
  let files: string[] = [];
  let hits: Hit[] = [];
  beforeAll(async () => {
    fs = (await import(/* @vite-ignore */ `node:${"fs"}`)) as Fs;
    files = sources();
    hits = files.flatMap(scan);
    // liest und zerlegt das ganze src: reine Vorbereitung, keine Tempo-Aussage – unter Last über vitests 10 s (#385)
  }, 120_000);

  it("prüft Code, Kommentare und Übersetzungen", () => {
    expect(files).toContain("i18n/de.ts");
    expect(files).toContain("i18n/en.ts");
    expect(files.some((f) => f.startsWith("demo/") || f.startsWith("domain/seed"))).toBe(false);
  });

  it("keine Fachbegriffe oder Beispielnamen außerhalb von Beispieldaten", () => {
    const bad = hits.filter((h) => !allowed(h)).map((h) => `${h.file}:${h.line} [${h.what}] ${h.text.slice(0, 140)}`);
    expect(bad, `Fachbegriff im Code – in Beispieldaten verschieben oder mit „overfit-ok: <Grund>“ begründen:\n${bad.join("\n")}`).toEqual([]);
  });

  it("Ausnahmeliste ist aktuell und begründet", () => {
    for (const a of ALLOW) expect(a.reason.length, a.file).toBeGreaterThan(10);
    const stale = ALLOW.filter((a) => !hits.some((h) => h.file === a.file && h.text.includes(a.match)));
    // Abgelöste Stellen: Eintrag entfernen (nur Hinweis, damit parallele Umbauten nicht rot werden)
    if (stale.length) console.warn(`overfitting.test: veraltete Ausnahmen\n${stale.map((a) => `  ${a.file}: ${a.match}`).join("\n")}`);
  });

  it("erkennt Fachbegriffe, Nummern und Namens-Regex (Selbsttest)", () => {
    const probe = (line: string) => WORDS.some(([re]) => re.test(line));
    expect(probe('const folder = "01_Eingang";')).toBe(true);
    expect(probe("// z. B. 26-014 Neubau")).toBe(true);
    expect(probe("Vermessungsingenieur")).toBe(true);
    expect(probe("2026-11-12T08:00")).toBe(false);
    expect(probe('"Projekt anlegen"')).toBe(false);
    expect(NAME_REGEX.test("/abgeschlossen|erledigt/i")).toBe(true);
  });
});
