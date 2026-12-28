#!/usr/bin/env node
// Rough inventory of user-visible English strings per area, for docs/i18n/PLAN.md. A heuristic, not a parser: it
// counts string literals and JSX/HTML text that look like words people read (letters, a capital or a space; no
// paths, URLs, selectors, CSS classes, identifiers or key names) and HTML attributes people read (title, aria-label,
// placeholder, alt, meta description). Expect about ±20 %. `node scripts/i18n-inventory.mjs [--json]`.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'test', 'tests', '__tests__', 'gallery', 'games-assets', 'wasm', 'build', 'target']);

function files(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  if (statSync(dir).isFile()) { out.push(dir); return out; }
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!SKIP_DIRS.has(name)) files(p, exts, out); }
    else if (exts.test(name) && !/\.(test|spec|gallery)\.|\.min\.js$|\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

const KEY_NAMES = new Set(['Escape', 'Enter', 'Tab', 'Backspace', 'Delete', 'Shift', 'Control', 'Alt', 'Meta', 'ArrowLeft',
  'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Space', 'GET', 'POST', 'UTF-8', 'Content-Type']);

/** Does this literal read like UI text? */
function looksLikeText(s) {
  const t = s.trim();
  if (t.length < 2 || !/[A-Za-z]{2}/.test(t)) return false;
  if (KEY_NAMES.has(t)) return false;
  const bare = t.replace(/\{x\}/g, '');
  if (/[;{}[\]]|^\(|\b0x[0-9a-f]|#\s*(if|endif|define|version)\b|\b(void|vec[234]|uniform)\b/i.test(bare)) return false;  // code, selectors, shaders
  if (/^[A-Z][a-z0-9]+([A-Z_][A-Za-z0-9]*)+$|^[A-Z]{2,}[a-z]\w*$|^\w+_\w+$/.test(t)) return false;   // PascalCase, FWName, snake_case
  if (/^(https?:|data:|blob:|mailto:|\.{0,2}\/|#|\.|\[|@|--|\$\{)/.test(t)) return false;  // URLs, paths, selectors, vars
  if (/^[a-z0-9]+([-_:.][a-z0-9]+)*$/.test(t)) return false;            // keys, classes, events, ids, mime parts
  if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(t)) return false;                // camelCase identifiers
  if (/^[A-Z0-9_]+$/.test(t) && t.length > 4) return false;             // CONSTANTS (keep short ones like "PDF")
  if (/^[\w-]+\/[\w.+-]+$/.test(t)) return false;                       // mime types
  if (/^[\w.-]+\.(m?js|css|json|wasm|png|svg|html|pdf|ts|tsx)$/i.test(t)) return false;
  if (/[{};]\s*$|^\s*</.test(t) && !/\s\w+\s/.test(t)) return false;    // code or markup fragments
  if (/^(rgba?|hsla?|var|calc|translate|matrix|url)\(/.test(t)) return false;
  if (/^[\d\s.,%px-]+$/.test(t)) return false;
  if (/^[a-z][\w-]*(\s+[a-z][\w-]*)+$/.test(t) && /[-_]/.test(t) && !/\s(a|the|to|of|and|or|in|on|is|for|with)\s/.test(t)) return false;  // class lists
  return /[A-Z]/.test(t[0]) || /\s/.test(t) || /[…?!:]$/.test(t);
}

/** Drops comments but keeps string literals (so 'image/*' does not open a comment). */
function stripComments(code) {
  return code.replace(/('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/[^\n]*/g,
    (m, str, pre) => str ?? (pre ?? ''));
}

function scanCode(code) {
  const found = [];
  const src = stripComments(code);
  for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const s = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '{x}');
    if (/<[a-z][\w-]*[\s>/]/i.test(s)) { found.push(...htmlText(s)); continue; }     // HTML templates and SVG markup
    if (looksLikeText(s) && !/^\s*import\b|^\s*export\b/.test(s)) found.push(s.trim());
  }
  for (const m of src.matchAll(/>\s*([^<>{}=;`]*[A-Za-z]{2}[^<>{}=;`]*?)\s*</g)) {         // JSX / template text
    const s = m[1].trim();
    if (s.length > 1 && looksLikeText(s) && !/\b(const|return|function|if|let|var)\b|=>|&&|\|\||\w\.\w+\(|^['"`,)]|['"`(]$|['"]\s*:\s*['"]/.test(s)) found.push(s);
  }
  return found;
}

/** Text nodes and the attributes people read, from a piece of HTML. */
function htmlText(html) {
  const found = [];
  for (const m of html.matchAll(/>([^<>]*[A-Za-z]{2}[^<>]*)</g)) {
    const s = m[1].replace(/\{x\}/g, '').replace(/\s+/g, ' ').trim();
    if (s && /[A-Za-z]{2}/.test(s) && !/[{};=]|=>/.test(s)) found.push(s);
  }
  for (const m of html.matchAll(/\b(?:title|aria-label|placeholder|alt|data-tooltip)="([^"]*[A-Za-z]{2}[^"]*)"/g)) if (!/^\{x\}$/.test(m[1])) found.push(m[1]);
  return found;
}

function scanHtml(html) {
  const found = [];
  const body = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  found.push(...htmlText(body));
  for (const m of body.matchAll(/<meta\s+(?:name="description"|property="og:(?:title|description)")\s+content="([^"]+)"/g)) found.push(m[1]);
  // Inline scripts of tool pages carry UI text too.
  for (const m of html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) found.push(...scanCode(m[1]));
  return found;
}

function count(paths) {
  const all = []; let n = 0;
  for (const p of paths) {
    n++;
    const text = readFileSync(p, 'utf8');
    all.push(...(/\.html$/.test(p) ? scanHtml(text) : scanCode(text)));
  }
  const unique = new Set(all);
  const words = [...unique].reduce((w, s) => w + s.split(/\s+/).filter((x) => /[A-Za-z]/.test(x)).length, 0);
  return { files: n, occurrences: all.length, unique: unique.size, words };
}

const S = 'sites/fernwork';
const T = `${S}/tools/js`;
const CODE = /\.(m?js|jsx|tsx?)$/;
const HTML = /\.html$/;
const pick = (dirs, exts = CODE) => dirs.flatMap((d) => files(join(root, d), exts));
const toolHtml = (re) => files(join(root, S, 'tools'), HTML).filter((p) => re.test(relative(join(root, S, 'tools'), p)));
const LANDING = /-(viewer|to-[a-z0-9]+|converter|editor)\.html$|^(merge|split|compress|rotate|sign|ocr|protect|unlock|edit|heic|jpg|png|webp|svg|mp4|mov)/;

const AREAS = [
  ['Site shell (app bar, rail, ⌘K, menus, notices, home, 404)', [...pick([`${S}/assets`]), ...files(join(root, S, 'index.html'), HTML), ...files(join(root, S, '404.html'), HTML)]],
  ['Tool registry (names, descriptions, synonyms)', pick([`${S}/assets/kit/registry.js`])],
  ['Legal pages (done: en + de)', files(join(root, S, 'legal'), HTML)],
  ['SEO landing pages (tools/*-viewer, *-to-*, …)', toolHtml(LANDING)],
  ['Tool pages (tools/*.html, not landing pages)', files(join(root, S, 'tools'), HTML).filter((p) => !LANDING.test(relative(join(root, S, 'tools'), p)))],
  ['PDF Tools page code (classic tools, text edit, redact)', pick([`${T}/pdf-tools.js`, `${T}/pdf-tools-shell.js`, `${T}/pdf-text-edit.js`, `${T}/pdf-redact.js`, `${T}/page-commands`])],
  ['Viewers (DXF, IFC, STL, point cloud, Shapefile, SVG, Markdown, DB …)', pick([`${T}/viewers`, `${T}/viewers.js`])],
  ['Converters (image, video, audio, table, document)', pick([`${T}/converters`, `${T}/converters.js`, `${T}/conversion-intents.js`, `${T}/file-engines`])],
  ['Image Tools (classic)', pick([`${T}/image-tools.js`, `${T}/image-resize-core.js`, `${T}/image-store.js`])],
  ['Canvas', pick([`${T}/canvas.js`, `${T}/canvas-export.js`, `${T}/canvas-shelf.js`, `${T}/canvas-store.js`])],
  ['Calculator', pick([`${T}/calculator.js`, `${T}/calculator-core.js`])],
  ['Unit converter', pick([`${T}/unit-converter.js`, `${T}/unit-expression.js`, `${T}/unit-pairs.js`])],
  ['Security / crypto', pick([`${T}/crypto.js`, `${T}/crypto-core.js`])],
  ['Text tools and utilities', pick([`${T}/text-tools.js`, `${T}/text-tools-core.js`, `${T}/utilities.js`, `${T}/utilities-core.js`, `${T}/quick-ui.js`])],
  ['Games', pick([`${T}/games`])],
  ['Office (to be removed, not translated)', pick([`${T}/office.js`])],
  ['PDF editor (packages/pdf-editor/src)', pick(['packages/pdf-editor/src'])],
  ['Image editor (packages/image-editor/src, without its German catalogue files)', pick(['packages/image-editor/src']).filter((p) => !/(i18n|[sS]trings)\.ts$/.test(p))],
  ['web-kit (toast, file paste, HEIC)', pick(['packages/web-kit/src'])],
  ['berg:work PDF host (apps/bergwork-pdf/web)', pick(['apps/bergwork-pdf/web'], /\.(m?js|jsx|tsx?|html)$/)],
  ['berg:work Image host (apps/bergwork-image/src)', pick(['apps/bergwork-image/src'], /\.(m?js|jsx|tsx?|html)$/)],
];

/** German entries the image editor already has (English key → German), from its string files. */
function imageEditorGerman() {
  const keys = new Set();
  for (const p of [...files(join(root, 'packages/image-editor/src/ui'), /i18n\.ts$|Strings\.ts$/), ...files(join(root, 'packages/image-editor/src/app'), /strings\.ts$/)]) {
    for (const m of readFileSync(p, 'utf8').matchAll(/^\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*:/gm)) keys.add(m[1] ?? m[2]);
    for (const m of readFileSync(p, 'utf8').matchAll(/,\s*'((?:[^'\\]|\\.)*)'\s*:\s*'/g)) keys.add(m[1]);
  }
  return keys.size;
}

// `--dump <area words>`: print one area's strings (to check the heuristic).
const dumpAt = process.argv.indexOf('--dump');
if (dumpAt > 0) {
  const area = AREAS.find(([name]) => name.toLowerCase().includes(process.argv[dumpAt + 1].toLowerCase()));
  const strings = new Set(area[1].flatMap((p) => { const t = readFileSync(p, 'utf8'); return /\.html$/.test(p) ? scanHtml(t) : scanCode(t); }));
  for (const str of strings) console.log(str);
  process.exit(0);
}

const rows = AREAS.map(([name, paths]) => ({ name, ...count(paths) }));
const total = rows.filter((r) => !/^Legal|^Office/.test(r.name)).reduce((t, r) => ({ files: t.files + r.files, occurrences: t.occurrences + r.occurrences, unique: t.unique + r.unique, words: t.words + r.words }), { files: 0, occurrences: 0, unique: 0, words: 0 });
const german = imageEditorGerman();

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ rows, total, imageEditorGermanEntries: german }, null, 2));
} else {
  console.log('| Area | Files | Strings (unique) | Occurrences | Words (unique strings) |');
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const r of rows) console.log(`| ${r.name} | ${r.files} | ${r.unique} | ${r.occurrences} | ${r.words} |`);
  console.log(`| **Total to translate** (without legal pages and Office) | ${total.files} | ${total.unique} | ${total.occurrences} | ${total.words} |`);
  console.log(`\nImage editor: ${german} German entries already in its catalogue (ui/i18n.ts and app/*/strings.ts).`);
}
