#!/usr/bin/env node
/**
 * The UI lock of the PDF editor (stage 0, `npm run check:ui`, part of `npm run verify` and .githooks/pre-push).
 * UI in packages/pdf-editor/src comes from the building blocks in src/pdf-editor/ui/ (AGENTS.md "PDF editor UI").
 *
 *  a) no raw <button>, <input>, <select>, <textarea> in *.jsx outside src/pdf-editor/ui/;
 *  b) every static class with the prefix oo-pdf- or oo-ui- in className="…", className={'…'}, className={`…`} and
 *     clsx()/cx() literals exists as a selector in the editor's CSS (src/**\/*.css);
 *  c) no CSS rule sets grid-template-* / grid-auto-* unless that rule, or another rule for the same selector, sets
 *     display: grid or inline-grid (grid-area and friends are item properties and are not checked);
 *  e) no raw <input type="number"> or <input inputMode="decimal|numeric"> outside ui/ (numbers go through NumberField,
 *     GeometryNumber or a numeric Input; exception: data-ui-exempt="reason"), no list;
 *  f) no merge conflict marker (<<<<<<<, =======, >>>>>>> at a line start) in the editor's CSS: the browser drops the
 *     rule after it without a word (a stray ======= in ui.css switched off the multi segment rule);
 *  d) the contracts of the blocks at their call sites: ToolOptionsBar has onClose, ProgressBanner has onCancel or
 *     controller, IconButton has label, ToggleButton has onPressedChange and a sticky reason (not sticky={true}),
 *     AnchoredPopover, Menu and Dialog have onClose. A tag with {...spread} props is not checked.
 *
 * Old code is listed in packages/pdf-editor/ui-legacy-controls.json. The list may only shrink: a finding that is not
 * listed (or more raw controls in a file than listed) fails; fewer than listed fails too, with "shrink the list" —
 * run `node scripts/check-ui-controls.mjs --shrink` and commit the smaller list. (d) has no list.
 *
 * Usage: node scripts/check-ui-controls.mjs [--shrink] [--report] [--json]
 *   --report  print every finding, listed ones included
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EDITOR = path.join(repo, 'packages/pdf-editor');
export const SOURCE = path.join(EDITOR, 'src');
export const LEGACY_FILE = path.join(EDITOR, 'ui-legacy-controls.json');
const UI_DIR = 'src/pdf-editor/ui/';
export const RAW_TAGS = ['button', 'input', 'select', 'textarea'];
const CLASS_PREFIX = /^oo-(pdf|ui)-[a-z0-9-]*[a-z0-9]$/u;

let lineCache = { text: null, starts: [] };
/** 1-based line of a character index (line starts are computed once per text). */
function lineAt(text, index) {
  if (lineCache.text !== text) {
    const starts = [0];
    for (let position = text.indexOf('\n'); position >= 0; position = text.indexOf('\n', position + 1)) starts.push(position + 1);
    lineCache = { text, starts };
  }
  const { starts } = lineCache;
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= index) low = middle; else high = middle - 1;
  }
  return low + 1;
}
const blank = text => text.replace(/[^\n]/gu, ' ');

/** Removes JS comments (block comments, JSX comments, // line comments) and keeps line numbers. */
export function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, blank)
    .replace(/(^|[\s;,(){}\]])\/\/[^\n]*/gmu, (match, lead) => lead + blank(match.slice(lead.length)));
}

/** a) Raw form controls per tag. */
export function countRawControls(source) {
  const counts = {};
  for (const match of stripJsComments(source).matchAll(/<(button|input|select|textarea)(?=[\s>/])/gu)) {
    counts[match[1]] = (counts[match[1]] || 0) + 1;
  }
  return counts;
}

/** Reads a balanced {…} or (…) starting at `start` (the opening character); skips strings and template literals. */
function balanced(text, start) {
  const open = text[start];
  const close = open === '{' ? '}' : ')';
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' || char === "'" || char === '`') {
      index = skipString(text, index);
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close && --depth === 0) return text.slice(start, index + 1);
  }
  return text.slice(start);
}

function skipString(text, start) {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\') { index += 1; continue; }
    if (quote === '`' && char === '$' && text[index + 1] === '{') { index += balanced(text, index + 1).length; continue; }
    if (char === quote) return index;
    if (quote !== '`' && char === '\n') return index;
  }
  return text.length;
}

/** The static class tokens in an expression: string literals and the static parts of template literals. */
export function classTokens(expression) {
  const tokens = [];
  const add = (text, partialStart, partialEnd) => {
    const parts = text.split(/\s+/u);
    parts.forEach((part, index) => {
      if (!part) return;
      if (index === 0 && partialStart) return;
      if (index === parts.length - 1 && partialEnd) return;
      tokens.push(part);
    });
  };
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index];
    if (char !== '"' && char !== "'" && char !== '`') continue;
    const end = skipString(expression, index);
    const body = expression.slice(index + 1, end);
    if (char !== '`') add(body, false, false);
    else {
      // Static chunks between ${…}; a chunk glued to an expression is a partial name (oo-pdf-tool-${kind}).
      let chunk = '';
      let gluedStart = false;
      for (let position = 0; position < body.length; position += 1) {
        if (body[position] === '$' && body[position + 1] === '{') {
          add(chunk, gluedStart, !/\s$/u.test(chunk) && chunk.length > 0);
          const inner = balanced(body, position + 1);
          tokens.push(...classTokens(inner));
          position += inner.length;
          chunk = '';
          gluedStart = !/^\s/u.test(body.slice(position + 1));
          continue;
        }
        chunk += body[position];
      }
      add(chunk, gluedStart && chunk.length > 0 && !/^\s/u.test(chunk), false);
    }
    index = end;
  }
  return tokens;
}

/** b) Classes used in className attributes and clsx()/cx() calls, with their lines. */
export function usedClasses(source) {
  const text = stripJsComments(source);
  const found = [];
  const seen = new Set();
  const collect = (expression, index) => {
    const line = lineAt(text, index);
    for (const token of classTokens(expression)) {
      // className={cx('…')} is seen by both scans; count each name once per line.
      if (!CLASS_PREFIX.test(token) || seen.has(`${line}:${token}`)) continue;
      seen.add(`${line}:${token}`);
      found.push({ name: token, line });
    }
  };
  for (const match of text.matchAll(/\bclassName\s*=\s*(?=["'{])/gu)) {
    const start = match.index + match[0].length;
    const value = text[start] === '{' ? balanced(text, start) : text.slice(start, skipString(text, start) + 1);
    collect(value, match.index);
  }
  for (const match of text.matchAll(/\b(?:clsx|cx|classNames)\s*\(/gu)) {
    collect(balanced(text, match.index + match[0].length - 1), match.index);
  }
  return found;
}

/** Parses CSS into rules `{ selectors: string[], body, line }`; at-rules only nest. */
export function parseCss(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, blank);
  const rules = [];
  const stack = [];
  let buffer = '';
  let bufferStart = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' || char === "'") {
      const end = skipString(text, index);
      buffer += text.slice(index, end + 1);
      index = end;
      continue;
    }
    if (char === '{') {
      const prelude = buffer.trim();
      const offset = bufferStart + buffer.length - buffer.trimStart().length;
      stack.push(prelude.startsWith('@')
        ? { at: prelude.split(/\s/u)[0] }
        : { selectors: splitSelectors(prelude), line: lineAt(text, offset) });
      buffer = '';
      bufferStart = index + 1;
    } else if (char === '}') {
      const rule = stack.pop();
      if (rule?.selectors && !stack.some(parent => parent.at === '@keyframes' || parent.at === '@font-face')) {
        rules.push({ selectors: rule.selectors, body: buffer, line: rule.line });
      }
      buffer = '';
      bufferStart = index + 1;
    } else {
      if (!buffer) bufferStart = index;
      buffer += char;
    }
  }
  return rules;
}

/** Splits a selector list on top-level commas and normalises each selector's spacing. */
export function splitSelectors(prelude) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of prelude) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += char;
  }
  parts.push(current);
  return parts.map(normalizeSelector).filter(Boolean);
}

export function normalizeSelector(selector) {
  return selector.replace(/\s+/gu, ' ').replace(/\s*([>+~])\s*/gu, ' $1 ').replace(/\(\s+/gu, '(').replace(/\s+\)/gu, ')').trim();
}

/** Every class name that appears in a selector. */
export function selectorClasses(rules) {
  const names = new Set();
  for (const rule of rules) for (const selector of rule.selectors) {
    for (const match of selector.replace(/\[[^\]]*\]/gu, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/gu)) names.add(match[1]);
  }
  return names;
}

const GRID_CONTAINER = /(?:^|[;{\s])grid-(?:template(?:-columns|-rows|-areas)?|auto-(?:rows|columns|flow))\s*:/u;
const DISPLAY_GRID = /(?:^|[;{\s])display\s*:\s*(?:inline-)?grid\b/u;

/** The simple selectors of a selector's last compound (its subject), or null when the selector has combinators. */
function subject(selector) {
  const compounds = selector.split(/ [>+~] | /u);
  const last = compounds.at(-1);
  const parts = last.match(/:(?:not|is|where|has)\([^)]*\)|::?[\w-]+(?:\([^)]*\))?|\.[\w-]+|#[\w-]+|\[[^\]]*\]|^[\w*-]+/gu) || [];
  return { parts, single: compounds.length === 1 };
}

/**
 * c) Grid container properties on a selector that never becomes a grid. `files`: [{ file, rules }]. A selector is a
 * grid when a rule for the same selector says display: grid, or when a rule for a plain compound selector made of
 * some of its subject's parts does (`.oo-pdf-shell { display: grid }` covers `.oo-pdf-shell.is-x { grid-… }`).
 */
export function gridWithoutDisplay(files) {
  const grids = new Set();
  const general = [];
  for (const { rules } of files) for (const rule of rules) {
    if (!DISPLAY_GRID.test(rule.body)) continue;
    for (const selector of rule.selectors) {
      grids.add(selector);
      const { parts, single } = subject(selector);
      if (single && parts.length) general.push(parts);
    }
  }
  const isGrid = selector => {
    if (grids.has(selector)) return true;
    const { parts } = subject(selector);
    return general.some(required => required.every(part => parts.includes(part)));
  };
  const found = [];
  for (const { file, rules } of files) for (const rule of rules) {
    if (!GRID_CONTAINER.test(rule.body) || DISPLAY_GRID.test(rule.body)) continue;
    for (const selector of rule.selectors) if (!isGrid(selector)) found.push({ file, selector, line: rule.line });
  }
  return found;
}

/** The opening tags of a component with their attribute text (`null` when the tag spreads props). */
function openingTags(text, name) {
  const tags = [];
  for (const match of text.matchAll(new RegExp(`<${name}(?=[\\s/>])`, 'gu'))) {
    let index = match.index + match[0].length;
    let attributes = '';
    while (index < text.length && text[index] !== '>') {
      const char = text[index];
      if (char === '{') { const block = balanced(text, index); attributes += block; index += block.length; continue; }
      if (char === '"' || char === "'") { const end = skipString(text, index); attributes += text.slice(index, end + 1); index = end + 1; continue; }
      attributes += char;
      index += 1;
    }
    tags.push({ line: lineAt(text, match.index), attributes: /\{\s*\.\.\./u.test(attributes) ? null : attributes });
  }
  return tags;
}

const has = (attributes, name) => new RegExp(`(?:^|\\s)${name}\\s*=`, 'u').test(attributes);

/** Whether a module uses the building block `name` (imports it from ui/, or is part of ui/ itself). */
function usesBlock(text, name, inUi) {
  if (inUi) return true;
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gu)) {
    if (!/(^|\/)ui(\/|$)/u.test(match[2])) continue;
    if (match[1].split(',').some(item => item.trim().split(/\s+as\s+/u).at(-1) === name)) return true;
  }
  return false;
}

/** d) Contracts of the building blocks at their call sites. `inUi`: the file is part of src/pdf-editor/ui/. */
export function contractProblems(source, { inUi = false } = {}) {
  const text = stripJsComments(source);
  const problems = [];
  const each = (name, check) => {
    if (!usesBlock(text, name, inUi)) return;
    for (const tag of openingTags(text, name)) {
      if (tag.attributes == null) continue;
      const message = check(tag.attributes);
      if (message) problems.push({ line: tag.line, message: `<${name}> ${message}` });
    }
  };
  each('ToolOptionsBar', attrs => (has(attrs, 'onClose') ? null : 'needs onClose (every bar can be closed)'));
  each('ProgressBanner', attrs => (has(attrs, 'onCancel') || has(attrs, 'controller') ? null : 'needs onCancel or controller (every job can be cancelled)'));
  each('IconButton', attrs => (has(attrs, 'label') ? null : 'needs label (tooltip and accessible name)'));
  each('ToggleButton', attrs => {
    if (!has(attrs, 'onPressedChange')) return 'needs onPressedChange';
    if (/(?:^|\s)sticky(?=\s|$|\/)/u.test(attrs) || /(?:^|\s)sticky\s*=\s*\{\s*true\s*\}/u.test(attrs)) {
      return 'sticky needs a reason: sticky="…why the second click keeps it on…"';
    }
    return null;
  });
  for (const name of ['AnchoredPopover', 'Menu', 'Dialog']) each(name, attrs => (has(attrs, 'onClose') ? null : 'needs onClose'));
  // e) A number is typed into NumberField, GeometryNumber or a numeric Input (arrows, ↑/↓, Shift/Alt steps), never into
  // a raw <input type="number"> or <input inputMode="decimal|numeric">. A deliberate exception says why: data-ui-exempt="…".
  if (!inUi) {
    for (const tag of openingTags(text, 'input')) {
      if (tag.attributes == null || has(tag.attributes, 'data-ui-exempt')) continue;
      if (/(?:^|\s)type\s*=\s*["'{]+\s*number\b/iu.test(tag.attributes) || /(?:^|\s)inputMode\s*=\s*["'{]+\s*(?:decimal|numeric)\b/iu.test(tag.attributes)) {
        problems.push({ line: tag.line, message: '<input> for a number: use NumberField or a numeric Input from src/pdf-editor/ui/ (arrows and ↑/↓), or say why not with data-ui-exempt="…"' });
      }
    }
  }
  return problems;
}

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

/** Lines (1-based) that start with a merge conflict marker. */
export function mergeMarkerLines(text) {
  const lines = [];
  text.split('\n').forEach((line, index) => { if (/^(?:<{7}|={7}|>{7})(?:\s|$)/u.test(line)) lines.push(index + 1); });
  return lines;
}

/** Every finding of the editor source as it is on disk. */
export async function collectFindings(root = EDITOR) {
  const source = path.join(root, 'src');
  const raw = {};
  const used = [];
  const contracts = [];
  const cssFiles = [];
  for await (const file of walk(source)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (/\.css$/u.test(file)) {
      const css = await readFile(file, 'utf8');
      for (const line of mergeMarkerLines(css)) contracts.push({ file: relative, line, message: 'merge conflict marker (the browser drops the next rule)' });
      cssFiles.push({ file: relative, rules: parseCss(css) });
      continue;
    }
    if (!/\.(jsx?|mjs)$/u.test(file)) continue;
    const text = await readFile(file, 'utf8');
    if (relative.endsWith('.jsx') && !relative.startsWith(UI_DIR)) {
      const counts = countRawControls(text);
      if (Object.keys(counts).length) raw[relative] = counts;
    }
    for (const entry of usedClasses(text)) used.push({ file: relative, ...entry });
    for (const problem of contractProblems(text, { inUi: relative.startsWith(UI_DIR) })) contracts.push({ file: relative, ...problem });
  }
  const defined = new Set();
  for (const { rules } of cssFiles) for (const name of selectorClasses(rules)) defined.add(name);
  const missing = {};
  for (const entry of used) {
    if (defined.has(entry.name)) continue;
    (missing[entry.file] ||= new Map()).set(entry.name, (missing[entry.file].get(entry.name) || []).concat(entry.line));
  }
  const grid = {};
  for (const entry of gridWithoutDisplay(cssFiles)) (grid[entry.file] ||= new Map()).set(entry.selector, entry.line);
  return {
    rawControls: raw,
    missingClasses: Object.fromEntries(Object.entries(missing).map(([file, names]) => [file, names])),
    gridWithoutDisplay: Object.fromEntries(Object.entries(grid).map(([file, selectors]) => [file, selectors])),
    contracts,
  };
}

/** Compares findings with the legacy list. Returns `{ errors, shrink }` as message lines. */
export function compareWithLegacy(findings, legacy) {
  const errors = [];
  const shrink = [];
  const listedRaw = legacy.rawControls || {};
  for (const file of new Set([...Object.keys(findings.rawControls), ...Object.keys(listedRaw)])) {
    for (const tag of RAW_TAGS) {
      const now = findings.rawControls[file]?.[tag] || 0;
      const listed = listedRaw[file]?.[tag] || 0;
      if (now > listed) errors.push(`${file}: ${now} raw <${tag}> (listed ${listed}). Use the building blocks in src/pdf-editor/ui/.`);
      else if (now < listed) shrink.push(`${file}: ${now} raw <${tag}>, listed ${listed}.`);
    }
  }
  for (const [kind, label, hint] of [
    ['missingClasses', 'class', 'is used but no CSS selector of the editor defines it'],
    ['gridWithoutDisplay', 'selector', 'sets grid-template/grid-auto properties, but no rule makes it display: grid'],
  ]) {
    const listed = legacy[kind] || {};
    for (const file of new Set([...Object.keys(findings[kind]), ...Object.keys(listed)])) {
      const now = findings[kind][file] || new Map();
      const allowed = new Set(listed[file] || []);
      for (const [name, where] of now) {
        if (!allowed.has(name)) errors.push(`${file}:${[].concat(where)[0]}: ${label} "${name}" ${hint}.`);
      }
      for (const name of allowed) if (!now.has(name)) shrink.push(`${file}: ${label} "${name}" is fixed.`);
    }
  }
  for (const problem of findings.contracts) errors.push(`${problem.file}:${problem.line}: ${problem.message}.`);
  return { errors, shrink };
}

/** The legacy list with everything fixed removed; it never grows. */
export function shrunkLegacy(findings, legacy) {
  const rawControls = {};
  for (const [file, counts] of Object.entries(legacy.rawControls || {})) {
    const next = {};
    for (const tag of RAW_TAGS) {
      const value = Math.min(counts[tag] || 0, findings.rawControls[file]?.[tag] || 0);
      if (value) next[tag] = value;
    }
    if (Object.keys(next).length) rawControls[file] = next;
  }
  const keep = kind => Object.fromEntries(Object.entries(legacy[kind] || {})
    .map(([file, names]) => [file, names.filter(name => findings[kind][file]?.has(name))])
    .filter(([, names]) => names.length));
  return { ...legacy, rawControls, missingClasses: keep('missingClasses'), gridWithoutDisplay: keep('gridWithoutDisplay') };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const started = Date.now();
  const findings = await collectFindings();
  const legacy = JSON.parse(await readFile(LEGACY_FILE, 'utf8'));
  if (args.has('--report') || args.has('--json')) {
    const report = {
      rawControls: findings.rawControls,
      missingClasses: Object.fromEntries(Object.entries(findings.missingClasses).map(([file, names]) => [file, Object.fromEntries(names)])),
      gridWithoutDisplay: Object.fromEntries(Object.entries(findings.gridWithoutDisplay).map(([file, names]) => [file, Object.fromEntries(names)])),
      contracts: findings.contracts,
    };
    console.log(JSON.stringify(report, null, 2));
    if (args.has('--json')) return;
  }
  const { errors, shrink } = compareWithLegacy(findings, legacy);
  if (args.has('--shrink')) {
    await writeFile(LEGACY_FILE, `${JSON.stringify(shrunkLegacy(findings, legacy), null, 2)}\n`);
    console.log(`check-ui: shrank ${path.relative(repo, LEGACY_FILE)} (${shrink.length} entries fixed).`);
    if (!errors.length) return;
  }
  const totals = RAW_TAGS.map(tag => `${Object.values(findings.rawControls).reduce((sum, counts) => sum + (counts[tag] || 0), 0)} <${tag}>`);
  if (errors.length) {
    console.error(`check-ui: ${errors.length} new UI problem(s) in packages/pdf-editor (see AGENTS.md "PDF editor UI"):\n  ${errors.join('\n  ')}`);
  }
  if (shrink.length && !args.has('--shrink')) {
    console.error(`check-ui: shrink the list — fixed since packages/pdf-editor/ui-legacy-controls.json was written:\n  ${shrink.join('\n  ')}\n  Run: node scripts/check-ui-controls.mjs --shrink`);
  }
  if (errors.length || (shrink.length && !args.has('--shrink'))) process.exit(1);
  console.log(`check-ui: no new raw controls, unknown classes or grids without display (legacy: ${totals.join(', ')}; ${Date.now() - started} ms).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exit(2); });
}
