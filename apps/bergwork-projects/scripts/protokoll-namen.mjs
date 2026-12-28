// Keine Namen im Protokoll (#330, Fehlerkatalog #328 Lücke 6): Das Protokoll geht als ZIP an den Support. Datei-,
// Ordner-, Projekt-, Personen- und Betreffnamen gehören dort nur als Kurz-Kennung (`kurz`, `nameKurz`: `#a1b2c3.pdf`)
// hinein. Der Scanner sucht im Quelltext Protokoll-Aufrufe, in deren Text ein Namensfeld fließt:
//   appLog(…, …, text), logInfo(…, text)                    – der Text
//   melde / meldeFehler / meldeLaut / meldeUndZeige({ … })  – `protokoll`, `detail`; `was` nur ohne `protokoll`,
//                                                              `warum` nur ohne `protokollWarum`
// Namensfeld: Eigenschaft bzw. Variable `name`, `names`, `label`, `subject`, `title`, `displayName`, `fileName` …,
// auch als Platzhalter eines `t(…)`/`tr(…)`. Unbedenklich: in `kurz(…)`, `nameKurz(…)`, `extOfName(…)` u. ä., `.length`,
// nur als Bedingung (`a.name === b ? "x" : "y"`). Ausnahme an der Stelle: Kommentar `protokoll-namen-ok: <Grund>` in
// derselben oder der Zeile davor; für Dateien, die gerade ein anderer Auftrag umbaut, die Liste `OFFEN` unten.
// Aufruf: node scripts/protokoll-namen.mjs [pfad…]   (läuft mit `npm test` über scripts/protokoll-namen.test.mjs)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { EXCLUDE } from "./i18n-scan.mjs";

const APP = fileURLToPath(new URL("../", import.meta.url));

export const NAME_FIELDS = new Set(["name", "names", "label", "subject", "title", "displayName", "fileName", "filename", "folderName", "projectName", "originalName", "givenName", "surname"]);
/** Platzhalter in Übersetzungen, die Namen tragen */
const NAME_PARAMS = new Set([...NAME_FIELDS, "project", "folder", "file", "person", "who", "sender", "from", "to", "root", "old"]);
/** Diese Aufrufe machen aus einem Namen etwas Unbedenkliches */
const SAFE_CALLS = new Set(["kurz", "nameKurz", "extOfName", "etagKurz", "etagWechsel", "Number", "Boolean", "typeof", "fehlerArt", "graphArea", "logSafe"]);
const LOG_CALLS = { appLog: 2, logInfo: 1 };
const MELDE_CALLS = new Set(["melde", "meldeFehler", "meldeLaut", "meldeUndZeige"]);

/**
 * Stellen in Dateien, die gerade ein anderer Auftrag umbaut (dort keine Kommentare, keine Änderung): `{ file, text,
 * grund }` – `text` ist der Ausschnitt des Fundes. `offen`: echter Name, nach dem anderen Auftrag auf `kurz(…)` umstellen.
 */
export const OFFEN = [
  // graph/pull.ts gehört #327 (projectsDrive)
  { file: "src/graph/pull.ts", text: "b.label", grund: "technisch: Art der Suchbasis („Team-Ablage 1“, „synchronisierte Bibliothek 2“, „Microsoft-Suche“), Namen stehen in `place`" },
  { file: "src/graph/pull.ts", text: "item.name", grund: "technisch: Name der Bergwork-Datei (projekt.json …)" },
  { file: "src/graph/pull.ts", text: "name", grund: "technisch: Bereich des Abgleichs (`calendar:[mail]`, `drive` …)" },
  { file: "src/graph/pull.ts", text: "label", grund: "technisch: Art der Stundenlisten" },
];

function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return "";
}

/** Fließt ein Namensfeld in den Wert dieses Ausdrucks? Liefert den Ausschnitt des Fundes oder null */
export function nameFlow(node, sf) {
  if (!node) return null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) return nameFlow(node.expression, sf);
  if (ts.isConditionalExpression(node)) return nameFlow(node.whenTrue, sf) ?? nameFlow(node.whenFalse, sf);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(op)) return nameFlow(node.left, sf) ?? nameFlow(node.right, sf);
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return nameFlow(node.right, sf);
    return null;
  }
  if (ts.isTemplateExpression(node)) {
    for (const span of node.templateSpans) {
      const hit = nameFlow(span.expression, sf);
      if (hit) return hit;
    }
    return null;
  }
  if (ts.isIdentifier(node)) return NAME_FIELDS.has(node.text) ? node.getText(sf) : null;
  if (ts.isPropertyAccessExpression(node)) {
    if (node.name.text === "length" || node.name.text === "size") return null;
    // Art eines Fehlers (`error.name` = „TypeError“)
    if (node.name.text === "name" && ts.isIdentifier(node.expression) && /^(e|err|error|ex|reason)$/.test(node.expression.text)) return null;
    return NAME_FIELDS.has(node.name.text) ? node.getText(sf) : null;
  }
  if (ts.isCallExpression(node)) {
    const callee = calleeName(node.expression);
    if (SAFE_CALLS.has(callee)) return null;
    if (callee === "t" || callee === "tr") {
      const params = node.arguments[1];
      if (params && ts.isObjectLiteralExpression(params)) {
        for (const p of params.properties) {
          const key = p.name && ts.isIdentifier(p.name) ? p.name.text : "";
          if (ts.isShorthandPropertyAssignment(p) && NAME_PARAMS.has(key)) return p.getText(sf);
          if (ts.isPropertyAssignment(p) && NAME_PARAMS.has(key)) {
            const v = p.initializer;
            const safe = (ts.isCallExpression(v) && SAFE_CALLS.has(calleeName(v.expression))) || ((ts.isTemplateExpression(v) || ts.isNoSubstitutionTemplateLiteral(v)) && !nameFlow(v, sf));
            if (!safe && !ts.isStringLiteral(v) && !ts.isNumericLiteral(v)) return p.getText(sf);
          }
        }
      }
      return null;
    }
    // Methode auf einem Namen (`names.join(", ")`, `name.trim()`) bzw. Hilfsfunktion mit Namen (`lastSegment(name)`)
    if (ts.isPropertyAccessExpression(node.expression)) {
      const hit = nameFlow(node.expression.expression, sf);
      if (hit) return hit;
    }
    for (const a of node.arguments) {
      const hit = nameFlow(a, sf);
      if (hit) return hit;
    }
    return null;
  }
  return null;
}

/** Funde `{ file, line, text }` einer Datei */
export function scanSource(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = source.split("\n");
  const ok = new Set();
  lines.forEach((l, i) => {
    if (/protokoll-namen-ok:/.test(l)) ok.add(i).add(i + 1);
  });
  const out = [];
  const add = (node, text) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    if (ok.has(line)) return;
    if (OFFEN.some((o) => o.file === file && o.text === text)) return;
    out.push({ file, line: line + 1, text });
  };
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = calleeName(node.expression);
      if (callee in LOG_CALLS) {
        const arg = node.arguments[LOG_CALLS[callee]];
        const hit = nameFlow(arg, sf);
        if (hit) add(arg, hit);
      } else if (MELDE_CALLS.has(callee)) {
        const obj = node.arguments.find((a) => ts.isObjectLiteralExpression(a));
        if (obj) {
          const props = new Map(obj.properties.filter((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)).map((p) => [p.name.text, p.initializer]));
          const check = (key, unless) => {
            const v = props.get(key);
            if (!v || (unless && props.has(unless))) return;
            const hit = nameFlow(v, sf);
            if (hit) add(v, hit);
          };
          check("protokoll");
          check("detail");
          check("was", "protokoll");
          check("warum", "protokollWarum");
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) files.push(full);
  }
  return files;
}

export function scanApp(paths = [join(APP, "src")]) {
  const out = [];
  for (const p of paths) {
    const files = statSync(p).isDirectory() ? walk(p) : [p];
    for (const full of files) {
      const rel = relative(APP, full).replaceAll("\\", "/");
      if (EXCLUDE.some((re) => re.test(rel))) continue;
      out.push(...scanSource(rel, readFileSync(full, "utf8")));
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const paths = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const found = scanApp(paths.length ? paths : undefined);
  for (const f of found) console.log(`${f.file}:${f.line}  ${f.text}`);
  console.log(`${found.length} Funde`);
  process.exitCode = found.length ? 1 : 0;
}
