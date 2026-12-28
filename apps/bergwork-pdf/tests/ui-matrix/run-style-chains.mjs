#!/usr/bin/env node
// Style chains: every ordered pair of the styling actions (Bold, Italic, Underline, Strikethrough, Font, Size, Colour,
// Alignment, Typing, Moving), and a seeded sample of triples, on text in a standard font (smoke.pdf, Helvetica), an embedded
// font (Calibri) and a font that is not embedded (Arial, Courier New; both in the file of BERGWORK_PDF_EXTRA), on the whole text and on a
// part of it. The oracle knows no case: no error toast, console or page error; every single step and the whole chain Undo and
// Redo pixel for pixel; the saved file reopens as the screen shows it; the text stays as it was (or holds what was typed).
//
//   node apps/bergwork-pdf/tests/ui-matrix/run-style-chains.mjs [--pairs] [--triples N] [--seed N] [--minutes N] [--font std,embedded,plain]
//     [--scope whole,part] [--only bold>italic,...] [--no-save] [--out dir]
//
// Built on the walk's Walker (steps, per-step oracles, undo/redo and save checks). Exit 1 when a chain fails.
import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../headless/server.mjs';
import { launchBrowser, loadPlaywright } from '../../headless/host.mjs';
import { MatrixSession } from './lib/session.mjs';
import { Walker, makeRng } from './lib/walk.mjs';
import { candidates, select } from './lib/objects.mjs';
import { discoverControls } from './lib/controls.mjs';
import { ERROR_RECORDER } from '../lib/throw-sites.mjs';

const testsDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const appDir = path.dirname(testsDir);
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : fallback; };
const flag = name => argv.includes(name);

const seed = Number(arg('--seed', 1));
const minutes = Number(arg('--minutes', 40));
const tripleCount = Number(arg('--triples', 12));
const pairsOnly = flag('--pairs');
const outDir = path.resolve(arg('--out') || path.join(testsDir, '.out', `chains-${Date.now()}`));
await fs.mkdir(outDir, { recursive: true });

const ACTIONS = ['bold', 'italic', 'underline', 'strike', 'font', 'size', 'color', 'align', 'type', 'move'];
const FONTS = {
  std: { file: path.join(appDir, 'scripts', 'fixtures', 'smoke.pdf'), label: /Helvetica/i, text: /^Desks$/, label2: 'standard font' },
  embedded: { file: process.env.BERGWORK_PDF_EXTRA, label: /Calibri/i, label2: 'embedded font' },
  plain: { file: process.env.BERGWORK_PDF_EXTRA, label: /Arial|Courier/i, label2: 'font not embedded' },
};
const fontClasses = (arg('--font') || 'std,embedded,plain').split(',').filter(item => FONTS[item]);
const scopes = (arg('--scope') || 'whole,part').split(',');

const LABEL = {
  bold: /^Bold$/, italic: /^Italic$/, underline: /^Underline$/, strike: /^Strikethrough$/,
  size: /size/i, color: /colou?r/i, font: /^Font$/, align: /^(Center text|Align text right|Align text left)$/,
};
const SELECTION = { from: 0.2, len: 2 };
const TYPED = 'xé';

async function boot() {
  const manifest = JSON.parse(await fs.readFile(path.join(testsDir, 'corpus', 'manifest.json'), 'utf8'));
  void manifest;
  const browser = await launchBrowser(loadPlaywright(), 'chromium');
  const server = await startServer({ distDir: process.env.BERGWORK_PDF_DIST || path.join(appDir, 'dist'),
    harnessDir: path.join(testsDir, '.build'), corpusRoot: '/tmp', outDir: path.join(outDir, 'upload') });
  const session = new MatrixSession(browser, server.url);
  const second = new MatrixSession(browser, server.url);
  session.initScripts = second.initScripts = [ERROR_RECORDER];
  const walker = new Walker({ session, second, outDir, sites: [], workerSites: [], pairs: new Map(), actions: new Map(),
    thrown: new Map(), undoRate: 1, flickerRate: 0 });
  return { browser, server, session, second, walker };
}

const { browser, server, session, second, walker } = await boot();

/** The text of this font class: found by the font the mini toolbar names for it. */
let open = { path: null, dirty: true };
const picked = new Map();
async function pickText(klass) {
  const wanted = FONTS[klass];
  const cacheKey = `${wanted.file}|${klass}`;
  if (picked.has(cacheKey)) return picked.get(cacheKey);
  await walker.begin({ profile: klass, path: wanted.file });
  open = { path: wanted.file, dirty: false };
  const list = (await candidates(session.page)).filter(item => item.type === 'text' && item.w > 20 && item.w < 260 && !item.locked);
  let found = null;
  for (const object of list.slice(0, 70)) {
    await select(session, object);
    await session.enterSurface('mini', object.key);
    const info = await session.page.evaluate(() => ({
      font: document.querySelector('.oo-pdf-mini-toolbar [role=combobox]')?.innerText || '',
      text: document.querySelector('[data-selection-key].is-selected')?.dataset.currentText || '',
    }));
    if (wanted.label.test(info.font) && (wanted.text ? wanted.text.test(info.text.trim()) : info.text.trim().length >= 6) && !/\s{2,}/u.test(info.text)) { found = object.key.replace(/^text:[^:]+/u, ''); break; }
  }
  picked.set(cacheKey, found);
  return found;
}

const controlFor = async (name) => {
  const controls = (await discoverControls(session.page)).filter(item => item.surface === 'mini' && !item.disabled);
  return controls.find(item => LABEL[name].test(item.label) && (name !== 'size' || item.kind === 'field') &&
    (name !== 'color' || item.kind === 'color') && (name !== 'font' || item.kind === 'combobox'));
};

/** Steps of one action; `part` keeps the on-page editor open with characters selected. */
async function stepsFor(action, part, state) {
  if (action === 'type') return [{ op: 'type', where: 'page', text: TYPED, sel: part ? SELECTION : null, keep: part, undoCheck: !part }];
  if (action === 'move') {
    const lead = part ? [{ op: 'commit' }] : [];
    state.open = false;
    return [...lead, { op: 'drag', dx: 40, dy: 24, undoCheck: true }];
  }
  const control = await controlFor(action);
  if (!control) return null;
  return [{ op: 'control', key: control.key, surface: 'mini', undoCheck: !part }];
}

async function runChain(klass, scope, chain) {
  const suffix = await pickText(klass);
  if (!suffix) return { skipped: `no ${FONTS[klass].label2} text found` };
  const part = scope === 'part';
  const failures = [];
  const note = (where, list) => { for (const item of list) failures.push({ where, sig: item.sig, detail: item.detail }); };
  const run = async step => {
    const result = await walker.step(step);
    note(step.op === 'control' ? step.key : step.op, result.failures.filter(item => !item.soft || /typed text/u.test(item.sig)));
    return result;
  };
  if (open.path !== FONTS[klass].file || open.dirty) {
    await walker.begin({ profile: klass, path: FONTS[klass].file });
    open = { path: FONTS[klass].file, dirty: false };
  }
  await walker.undoDown(walker.base.depth);
  await session.settled();
  await session.takeProblems();
  const object = (await candidates(session.page)).find(item => item.key.endsWith(suffix));
  if (!object) return { skipped: 'the text is not in view' };
  const key = object.key;
  await select(session, object);
  await session.enterSurface('mini', key);
  const before = await session.page.evaluate(selectionKey =>
    [...document.querySelectorAll('[data-selection-key]')].find(item => item.dataset.selectionKey === selectionKey)?.dataset.currentText || '', key);
  const state = { open: false };
  if (part) {
    await run({ op: 'type', where: 'page', text: '', sel: SELECTION, keep: true });
    state.open = true;
  }
  const used = [];
  for (const action of chain) {
    const steps = await stepsFor(action, part && state.open !== false && action !== 'move', state);
    if (!steps) { failures.push({ where: action, sig: 'not operable: the control is missing', detail: action }); break; }
    for (const step of steps) {
      // A control of the bars may close the on-page editor; the next one then opens it again on the same characters.
      if (part && action !== 'type' && action !== 'move' && !(await walker.dom()).editing) {
        await run({ op: 'type', where: 'page', text: '', sel: SELECTION, keep: true });
      }
      const result = await run(step);
      if (result.applied) used.push(action);
      if (result.failures.some(item => item.stop)) break;
    }
    if (failures.some(item => /undo|redo/u.test(item.sig))) break;
  }
  if ((await walker.dom()).editing) await run({ op: 'commit' });
  note('chain', await walker.step({ op: 'check', kind: 'undo-start' }).then(result => result.failures));
  if (!flag('--no-save')) note('save', await walker.step({ op: 'check', kind: 'save' }).then(result => result.failures));
  const after = await session.page.evaluate(selectionKey =>
    [...document.querySelectorAll('[data-selection-key]')].find(item => item.dataset.selectionKey === selectionKey)?.dataset.currentText ?? null, key);
  const typed = chain.includes('type');
  const squash = value => String(value).normalize('NFKC').replace(/\s+/gu, '');
  if (after !== null && !typed && squash(after) !== squash(before)) {
    failures.push({ where: 'chain', sig: 'text: the text changed without being edited', detail: `${JSON.stringify(before)} -> ${JSON.stringify(after)}` });
  }
  open.dirty = failures.length > 0;
  return { failures, used };
}

// ------------------------------------------------------------------------------------------------------------------- plan
const rng = makeRng(seed);
const only = arg('--only')?.split(',').map(item => item.split('>'));
const pairs = ACTIONS.flatMap(first => ACTIONS.filter(second => second !== first).map(second => [first, second]));
const triples = Array.from({ length: tripleCount }, () => Array.from({ length: 3 }, () => ACTIONS[Math.floor(rng() * ACTIONS.length)]));
const chains = only || [...pairs, ...(pairsOnly ? [] : triples)];
const jobs = [];
for (const klass of fontClasses) for (const scope of scopes) for (const chain of chains) jobs.push({ klass, scope, chain });
for (let index = jobs.length - 1; index > 0; index -= 1) { const other = Math.floor(rng() * (index + 1)); [jobs[index], jobs[other]] = [jobs[other], jobs[index]]; }

const deadline = Date.now() + minutes * 60_000;
const results = [];
let done = 0;
let skipped = 0;
for (const job of jobs) {
  if (Date.now() > deadline) break;
  const name = `${job.klass}/${job.scope}/${job.chain.join('>')}`;
  let outcome;
  try { outcome = await runChain(job.klass, job.scope, job.chain); } catch (error) {
    outcome = { failures: [{ where: 'run', sig: `not operable: ${String(error.message).split('\n')[0].slice(0, 100)}`, detail: '' }] };
  }
  if (outcome.skipped) { skipped += 1; console.log(`skip ${name}: ${outcome.skipped}`); continue; }
  done += 1;
  const bad = outcome.failures;
  results.push({ name, failures: bad });
  console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name} [${(outcome.used || []).join(',')}]${bad.length ? `\n      ${[...new Set(bad.map(item => `${item.where}: ${flag('--verbose') ? item.detail : item.sig}`))].slice(0, 4).join('\n      ')}` : ''}`);
}

const failed = results.filter(item => item.failures.length);
await fs.writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));
const summary = `style chains: ${done} run, ${failed.length} failed, ${skipped} skipped, ${jobs.length - done - skipped} not reached (time) of ${jobs.length}`;
console.log(summary);
await fs.writeFile(path.join(outDir, 'summary.md'), `${summary}\n\n${failed.map(item => `- ${item.name}: ${[...new Set(item.failures.map(f => f.sig))].join('; ')}`).join('\n')}\n`);
await session.close(); await second.close(); await browser.close(); await server.close();
process.exit(failed.length ? 1 : 0);
