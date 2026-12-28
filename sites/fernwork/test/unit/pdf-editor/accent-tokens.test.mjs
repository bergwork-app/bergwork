// The tools are neutral (wave 17): their accent comes from the --accent-* tokens only, and those are greys
// (tool-accent-neutral.test.mjs). No tool file names Fernwork's green, and the token files declare green only for
// success (--success, --success-fill, --pdf-success). Exceptions below are colours of content, data or art (stamps
// written into PDFs, document styles, game art) or of success, each with its reason.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { themeVars, deriveColors } from '../../../assets/kit/tenant-color.js';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const repo = path.resolve(site, '..', '..');

const ROOTS = [
  'sites/fernwork/assets', 'sites/fernwork/tools', 'sites/fernwork/legal', 'sites/fernwork/index.html',
  'sites/fernwork/404.html', 'sites/fernwork/enterprise.html', 'sites/fernwork/image-pro',
  'packages/pdf-editor/src', 'packages/image-editor/src', 'packages/web-kit/src', 'packages/office-editor/src',
];
const SKIP_DIRS = new Set(['vendor', 'node_modules', 'games-assets', 'fonts', 'dist']);
const EXT = /\.(css|js|mjs|jsx|ts|tsx|html)$/;

// Fernwork's greens (Tailwind green-300…950 as used here, the legacy fern tones) as hex, rgb() triples and 0x numbers.
const HEX = ['15803d', '16a34a', '22c55e', '4ade80', '166534', '14532d', '0f6e42', '2fd17a', '0c5b36', '107a46', '86efac', '052e16', '047857'];
const TRIPLES = ['21, ?128, ?61', '34, ?197, ?94', '74, ?222, ?128', '22, ?163, ?74', '47, ?209, ?122'];
const GREEN = new RegExp(`(?:#|0x)(?:${HEX.join('|')})\\b|\\b(?:${TRIPLES.join('|')})\\b`, 'i');

/** Files whose custom-property declarations define the tokens. */
const TOKEN_FILES = new Set([
  'sites/fernwork/assets/kit/tokens.css', 'sites/fernwork/assets/style.css', 'packages/pdf-editor/src/pdf-tools-theme.css',
]);
const DECLARATION = /(?:^|;)\s*(--[\w-]+)\s*:([^;]*)/g;
// Token names that may be green: success and the plot series. Not --brand-* any more: Fernwork's shell takes the
// Graphit accent too (Rückmeldung 2026-12-21, auch auf fernwork.net soll der Akzent nicht mehr grün sein); only the fern logo
// (an image) and success stay green.
const GREEN_TOKEN = /^--(?:success|pdf-success|green|series-)/;
// `var(--token, #15803d)` or `cssColor('--token', '#15803d')`: a fallback of a token read, never shown while tokens load.
/** { file (prefix), line (RegExp), why } */
const EXCEPTIONS = [
  { file: 'sites/fernwork/tools/js/games/', line: /./, why: 'game art and game HUD colours' },
  { file: 'sites/fernwork/tools/games.css', line: /gm-hud__bar/, why: 'game HUD art' },
  { file: 'sites/fernwork/', line: /mask-icon/, why: 'Safari pinned-tab colour of the Fernwork logo in <head> (brand, not tool UI)' },
  { file: 'packages/pdf-editor/src/pdf-tools-shell.jsx', line: /'Green'/, why: 'the "Green" highlighter swatch: a colour written into the PDF, named by its colour' },
  { file: 'packages/pdf-editor/src/pdf-editor/ui/gallery/', line: /ColorWell/, why: 'sample value of a colour well in the gallery' },
];

function walk(rel, out) {
  const abs = path.join(repo, rel);
  if (!existsSync(abs)) return out;
  if (statSync(abs).isFile()) { if (EXT.test(rel)) out.push(rel); return out; }
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(`${rel}/${e.name}`, out); }
    else if (EXT.test(e.name)) out.push(`${rel}/${e.name}`);
  }
  return out;
}

export function findHardCodedAccents() {
  const files = ROOTS.flatMap((r) => walk(r, []));
  const hits = []; const used = new Set();
  for (const file of files) {
    const lines = readFileSync(path.join(repo, file), 'utf8').split('\n');
    lines.forEach((text, i) => {
      if (!GREEN.test(text)) return;
      if (TOKEN_FILES.has(file) && /^\s*--|;\s*--/.test(text)) {
        const wrong = [...text.matchAll(DECLARATION)].filter((m) => GREEN.test(m[2]) && !GREEN_TOKEN.test(m[1]));
        if (wrong.length) hits.push(`${file}:${i + 1}: ${wrong.map((m) => m[1]).join(', ')} is green`);
        return;
      }
      const ex = EXCEPTIONS.find((e) => file.startsWith(e.file) && e.line.test(text));
      if (ex) { used.add(ex); return; }
      hits.push(`${file}:${i + 1}: ${text.trim().slice(0, 140)}`);
    });
  }
  return { hits, unused: EXCEPTIONS.filter((e) => !used.has(e) && existsSync(path.join(repo, e.file))) };
}

test('no Fernwork green in tool sources, and only success tokens are green (wave 17)', () => {
  const { hits } = findHardCodedAccents();
  assert.deepEqual(hits, [], `Use a token (--accent-*, --success*, --pdf-accent…) instead of:\n${hits.join('\n')}`);
});

test('every exception still matches something (the list only shrinks)', () => {
  const { unused } = findHardCodedAccents();
  assert.deepEqual(unused.map((e) => e.file), []);
});

test('every token a company design sets is a brand token Fernwork defines', () => {
  const defined = new Set([...TOKEN_FILES].flatMap((f) => [...readFileSync(path.join(repo, f), 'utf8').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])));
  const vars = Object.keys(themeVars(deriveColors({ primary: '#8b1e2d', secondary: '#4b5563' }), 'light'));
  assert.deepEqual(vars.filter((v) => !defined.has(v)), []);
});

// Any green hue in the tools' CSS (not only Fernwork's greens): style sheets and <style> blocks of tool pages.
const CSS_FILE = /\.(css|html)$/;
const COLOUR = /#([0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi;
/** { file (prefix), line (RegExp), why } */
const HUE_EXCEPTIONS = [
  { file: 'sites/fernwork/assets/kit/tokens.css', line: /--success|--series-/, why: 'success and plot-series tokens (the brand is Graphit since 2026-12-21)' },
  { file: 'packages/pdf-editor/src/pdf-tools-theme.css', line: /--pdf-success|status-accepted|conic-gradient/, why: 'success, an accepted comment, the hue wheel of the colour picker' },
  { file: 'sites/fernwork/tools/office-canvas.css', line: /oo-style-success/, why: 'a document\'s "success" paragraph style (content)' },
  { file: 'sites/fernwork/tools/quick-tools.css', line: /linear-gradient\(to right, #f00/, why: 'hue slider of the colour tool' },
  { file: 'sites/fernwork/tools/games.css', line: /gm-hud__bar/, why: 'game HUD art' },
  { file: 'sites/fernwork/', line: /mask-icon/, why: 'Safari pinned-tab colour of the Fernwork logo (brand)' },
  { file: 'packages/image-editor/src/app/adjust/adjust.module.css', line: /tintTrack/, why: 'the tint slider runs from green to magenta' },
];
function greenHue(m) {
  let r; let g; let b;
  if (m[1]) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else [r, g, b] = [+m[2], +m[3], +m[4]];
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  if (max !== g || max - min < 50) return false;
  const hue = 60 * ((b - r) / (max - min) + 2);
  return hue >= 85 && hue <= 165;
}

test('no green hue in tool style sheets outside success and content (wave 17)', () => {
  const files = ROOTS.flatMap((r) => walk(r, [])).filter((f) => CSS_FILE.test(f) && !f.includes('/games/'));
  const hits = []; const used = new Set();
  for (const file of files) {
    readFileSync(path.join(repo, file), 'utf8').split('\n').forEach((text, i) => {
      if (![...text.matchAll(COLOUR)].some(greenHue)) return;
      const ex = HUE_EXCEPTIONS.find((e) => file.startsWith(e.file) && e.line.test(text));
      if (ex) { used.add(ex); return; }
      hits.push(`${file}:${i + 1}: ${text.trim().slice(0, 140)}`);
    });
  }
  assert.deepEqual(hits, [], `Use a neutral --accent-* token (or --success* for success) instead of:\n${hits.join('\n')}`);
  assert.deepEqual(HUE_EXCEPTIONS.filter((e) => !used.has(e)).map((e) => e.file), [], 'unused exception');
});
