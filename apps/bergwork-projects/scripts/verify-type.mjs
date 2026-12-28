// Prüfregel Größenskala (Handy-Etappe 1): keine festen Schriftgrößen in den Ansichten.
//   node scripts/verify-type.mjs            (läuft auch in `npm test` über verify-ui.mjs)
// Jede Schriftgröße ist ein Token der Leiter in packages/ui-bergwork/schliff/tokens.css (Tabelle „Größenskala“),
// am Handy umgestellt von schliff/mobile.css. Erlaubt sind var(), calc() aus Tokens mit Faktoren, relative Größen
// (em, %), Schlüsselwörter. Verboten: px/pt/rem in `font-size` und in der Größe von `font`, eigene Schrift-Variablen
// mit px außerhalb der Token-Dateien, `fontSize` mit Zahl in Inline-Styles (SVG-Attribute zählen nicht).

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schliff = path.resolve(app, "../../packages/ui-bergwork/schliff");

const FIXED = /(?<![\w.-])\d*\.?\d+(px|pt|rem)\b/;

/** Kommentare entfernen, Zeilen erhalten (Fundstellen mit Zeilennummer) */
function stripComments(text, kind) {
  const re = kind === "css" ? /\/\*[\s\S]*?\*\//g : /\/\*[\s\S]*?\*\/|(?<![:"'`\\])\/\/[^\n]*/g;
  return text.replace(re, (m) => m.replace(/[^\n]/g, " "));
}

/** Fundstellen in CSS-Text: [{ line, text }] */
export function checkCss(text) {
  const found = [];
  const lines = stripComments(text, "css").split("\n");
  lines.forEach((raw, i) => {
    for (const decl of raw.split(";")) {
      const m = /^\s*([\w-]+)\s*:\s*(.+)$/.exec(decl.replace(/^[^{]*\{/, ""));
      if (!m) continue;
      const [, prop, value] = m;
      let bad = false;
      if (prop === "font-size") bad = FIXED.test(value);
      // Kurzform: Größe steht vor der Familie; die Zeilenhöhe nach „/“ darf px sein
      else if (prop === "font") bad = FIXED.test(value.replace(/\/\s*[\d.]+(px|pt|rem|%)?/g, "/"));
      else if (/^--([\w-]*-)?(text|font|fs)(-|$)|^--app-(title\d|display|wordmark|emoji|large-title)/.test(prop)) bad = FIXED.test(value);
      if (bad) found.push({ line: i + 1, text: raw.trim() });
    }
  });
  return found;
}

/** Fundstellen in TSX/TS: Inline-Styles mit fester Schriftgröße */
export function checkTsx(text) {
  const found = [];
  stripComments(text, "ts")
    .split("\n")
    .forEach((raw, i) => {
      if (/\bfontSize\s*:\s*(\d|["'`]\s*\d*\.?\d+(px|pt|rem))/.test(raw)) found.push({ line: i + 1, text: raw.trim() });
    });
  return found;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/**
 * Alle Dateien der Ansichten prüfen. Ausgenommen: die Token-Dateien (schliff/tokens.css, schliff/mobile.css), die die
 * Werte festlegen, und Texte (i18n – darin steht das Druck-Layout einer Mail, Papier statt Bildschirm).
 */
export function verifyType() {
  const files = [...walk(path.join(app, "src")).filter((f) => !f.includes(`${path.sep}i18n${path.sep}`)), path.join(schliff, "components.css")];
  const problems = [];
  for (const f of files) {
    if (/\.test\.tsx?$/.test(f)) continue;
    const kind = f.endsWith(".css") ? "css" : /\.tsx?$/.test(f) ? "ts" : null;
    if (!kind) continue;
    const text = readFileSync(f, "utf8");
    for (const hit of kind === "css" ? checkCss(text) : checkTsx(text)) problems.push(`${path.relative(app, f)}:${hit.line}  ${hit.text}`);
  }
  return problems;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const problems = verifyType();
  if (problems.length) {
    console.error(`Feste Schriftgrößen (${problems.length}) – Token der Größenskala nehmen (packages/ui-bergwork/schliff/tokens.css):`);
    for (const p of problems) console.error("  " + p);
    process.exitCode = 1;
  } else console.log("Größenskala: keine festen Schriftgrößen in den Ansichten.");
}
