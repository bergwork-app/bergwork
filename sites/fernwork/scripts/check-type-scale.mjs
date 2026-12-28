#!/usr/bin/env node
/**
 * Keeps type and breakpoints on the kit scale (assets/kit/tokens.css):
 *  - every `font-size` in our CSS is a `var(--text-*)` token (also inside calc/clamp), a size relative to its parent
 *    (em, %) or a CSS keyword. Real document content (Office pages) may keep its own size when the declaration says
 *    `/* type: document content *\/`.
 *  - inline styles written by scripts follow the same rule (content rendered into a document marks its line);
 *  - every width in a media query, in CSS or in a JS matchMedia string, is one of the six tiers:
 *    max-width 359/479/639/767/1023/1279, min-width one more.
 * Generated vendor bundles and the PDF tool's own theme are outside its scope.
 * Usage: node scripts/check-type-scale.mjs   (exit 1 with a list of offenders)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'test', '.git', 'research', 'docs']);
const SKIP_FILES = new Set(['../../packages/pdf-editor/src/pdf-tools-theme.css']);
const MAX_TIERS = new Set([359, 479, 639, 767, 1023, 1279]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (!SKIP_DIRS.has(name)) walk(path, out); }
    else out.push(path);
  }
  return out;
}

const files = [
  ...walk(join(root, 'assets')),
  ...walk(join(root, 'tools')),
  ...readdirSync(join(root, 'vendor/build/src')).map(name => join(root, 'vendor/build/src', name)),
  // The PDF editor shared with berg:work (its top-level shell files).
  ...readdirSync(join(root, '../../packages/pdf-editor/src')).map(name => join(root, '../../packages/pdf-editor/src', name)),
].map(path => relative(root, path)).filter(path => /\.(css|js|jsx|html)$/.test(path) && !SKIP_FILES.has(path));

const problems = [];
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

for (const file of files) {
  const text = readFileSync(join(root, file), 'utf8');
  if (file.endsWith('.css')) {
    for (const match of text.matchAll(/font-size\s*:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      if (/var\(--text-/.test(value)) continue;
      if (/^(0|inherit|initial|unset|revert|smaller|larger)\b/.test(value)) continue;
      if (/^[\d.]+(em|%)(\s*!important)?$/.test(value)) continue;
      if (/type: document content/.test(value)) continue;
      problems.push(`${file}:${lineOf(text, match.index)}  font-size: ${value}  → use a var(--text-*) token`);
    }
  }
  // The PDF tool (its sources and bundle theme) is out of scope.
  if (/pdf-(tools|redact|text-edit)/.test(file)) continue;
  // Inline styles built in scripts follow the same scale; content rendered into a document says so on its line.
  if (!file.endsWith('.css')) {
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      const inline = line.match(/font-size:\s*[\d.]+(px|rem)/);
      if (inline && !/type: document content/.test(line + (lines[index - 1] || ''))) {
        problems.push(`${file}:${index + 1}  ${inline[0]}  → use var(--text-*) in inline styles too`);
      }
    });
  }
  // Media widths in CSS and in matchMedia strings in scripts.
  const mediaPattern = file.endsWith('.css') ? /@media[^{]*/g : /matchMedia\??\.?\(\s*['"`][^'"`]*['"`]/g;
  for (const media of text.matchAll(mediaPattern)) {
    for (const width of media[0].matchAll(/(max|min)-width\s*:\s*(\d+)px/g)) {
      const value = Number(width[2]);
      const edge = width[1] === 'max' ? value : value - 1;
      if (!MAX_TIERS.has(edge)) {
        problems.push(`${file}:${lineOf(text, media.index)}  ${width[0]}  → use a tier: max-width 359/479/639/767/1023/1279 (min-width +1)`);
      }
    }
  }
}

if (problems.length) {
  console.error(`Type scale check: ${problems.length} problem(s)\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`Type scale check: ${files.length} files on the scale.`);
