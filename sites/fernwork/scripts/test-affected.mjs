#!/usr/bin/env node
/**
 * Tier 2 (docs/testing/STRATEGY.md): the tests a change touches, picked from the diff instead of by hand.
 *
 *   npm run test:affected -w fernwork                  list what the diff against main touches, then run it on Oracle
 *   npm run test:affected -w fernwork -- --list        only list (with the reason for each spec)
 *   npm run test:affected -w fernwork -- --local       run it here instead (one worker unless --workers)
 *   npm run test:affected -w fernwork -- --laptop      run it on the laptop (only when asked: it is the user's machine)
 *   npm run test:affected -w fernwork -- --base <ref> --workers 3 [-- <more playwright args>]
 *   npm run test:affected -w fernwork -- --list --head <branch>   what a branch's diff would have run
 *
 * On any machine: where the Oracle tools are not (the laptop), the commit goes to the PC over ssh, and this tool runs there, with the map and the
 * run times it has (--list too). A lost connection does not end the run. --no-units leaves the unit tests out (a landing runs them anyway).
 *
 * Oracle (the default since 2026-12-18, docs/testing/ORACLE.md): the selection is made here, the working tree goes as
 * a snapshot commit (tracked and untracked files, never ignored ones; private PDFs stay here) through
 * ~/Workspace/fw-cloud/run-queued.sh <sha> affected, the result comes back to ~/Workspace/fw-cloud/results/ and the
 * test history. Exit 0 when no red test is new (test/known-failures.json) and the unit tests passed.
 *
 * The diff is the working tree (committed and uncommitted, plus untracked files) against the merge base with
 * origin/main. Spec files come from:
 *   1. changed spec files themselves and the specs a changed note (interne Notiz) names, both outside every budget, and the specs
 *      and unit tests that import a changed file (import graph);
 *   2. the impact map (FW_IMPACT_MAP, default ~/Workspace/fw-test-history/impact-map.json): for product code, the spec
 *      files whose coverage run executed one of the changed lines (lines translated from the map's commit to today's);
 *   3. the path rules in test/tiers.json (`rules`), for code the map cannot see (Web Workers, CSS, new files) and for
 *      escapes that were promoted to a rule. A rule with `always` is outside every budget and the ceiling: the everyday tests of text,
 *      Undo and the worker (2026-12-26: 10 of them red on main after a day of landings whose runs had all said "0 new");
 *   4. a cross-section: single tests that run a changed line and together the most different code (--breadth <minutes>, default
 *      20, 0 switches it off). A change in the core is run by nearly every test, then nearness says little.
 * Tests tagged @weekly are left out (they run in the full run). Specs that measure time or need a worker of their own
 * (SERIAL_SPECS, test/support/spec-sets.mjs) run in a second pass with one worker. Every Playwright result is written
 * to the test history (test/reporters/history.ts). The impact map is renewed by the nightly run (scripts/nightly/);
 * older than MAP_MAX_AGE_DAYS it warns and adds the critical set.
 */
import '../test/support/not-a-test.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { loadRuns, specDurations, testDurations } from '../test/impact/history-lib.mjs';
import { SERIAL_SPECS } from '../test/support/spec-sets.mjs';
import {
  crossSection, diffWords, globToRegExp, parseUnifiedDiff, relevance, runsContain, specsNamedIn, testsAtLine, testText, touchedOldLines, translateLines, wordScores,
} from '../test/impact/impact-lib.mjs';
import { browserForbidden } from '../test/support/rechner.mjs';
import { alsZeile, lies, offene } from '../../../packages/test-tempo/liste.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(site, '..', '..');
const args = process.argv.slice(2);
const dashdash = args.indexOf('--');
const own = dashdash >= 0 ? args.slice(0, dashdash) : args;
const passThrough = dashdash >= 0 ? args.slice(dashdash + 1) : [];
const option = (name, fallback) => {
  const at = own.indexOf(name);
  return at >= 0 ? own[at + 1] : fallback;
};
const flag = name => own.includes(name);
const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: repo, encoding: 'utf8', maxBuffer: 256 << 20 });
const tryGit = (...gitArgs) => { try { return git(...gitArgs); } catch { return null; } };
const MAX_IMPORTERS = Number(option('--max-importers', 40));
const NEAR = 15; // lines: an uncovered change takes the specs of the nearest covered lines within this distance
// Test-minutes for the specs picked from the impact map (the always-picked ones come on top); at 3 workers about
// a third of it in wall time. Every changed line that any spec runs is run by at least --cover of the picked specs.
const BUDGET_MS = Number(option('--budget', 20)) * 60_000;
// A file longer than this does not run whole for being close to the change: its closest tests do, up to SHARE_MS. pdf-everyday-text was the closest
// file to a change of the quick styles (2026-12-24), but 20 minutes long, so it never fitted and nothing of it ran.
const WHOLE_MS = 3 * 60_000, SHARE_MS = 60_000, START_MS = 1_500; // START_MS: opening the page, on top of a test's own time
const COVER = Number(option('--cover', 1));
const BREADTH_MS = Number(option('--breadth', 20)) * 60_000;
// --most <minutes>: a ceiling for everything together. What falls off is named, the full run has it.
const MOST_MS = Number(option('--most', 60)) * 60_000;
const changedLines = []; // { file, line, specs: spec files that run it, of: spec files that load the file }
const touching = new Set(); // ids of the tests that run a changed line (map.byTest)
const touchedLines = []; // { specs: ids of the tests at one changed line, of: tests that load the file }
const single = []; // [spec, test name]: tests that run without the rest of their file
const unmapped = []; // product files no spec is known for
const partly = new Map(); // spec -> number of its tests that run, of a file too long to run whole
const always = new Set(); // specs of rules with `always`: no budget and no ceiling takes them out
const alwaysTests = []; // [spec, test name]: single tests of such rules
const leftOut = []; // { spec, minutes, score }: run changed lines, but the budget was used up (always named, never dropped silently)

// --- Running: the unit tests, then Playwright on the spec files (time-measuring specs in a pass of their own).
const isSerial = spec => SERIAL_SPECS.includes(path.basename(spec, '.spec.ts'));
function execute(list, units, critical, single = []) {
  // PW_MAX_WORKERS caps --workers (the launcher sets 1 when a run falls back to the 16 GB PC).
  const workers = String(Math.min(Number(option('--workers', process.env.PW_WORKERS ?? '1')), Number(process.env.PW_MAX_WORKERS || Infinity)));
  // FW_RESULTS_DIR (the Oracle job): the Playwright JSON of every pass and the status of each part go there. Without trace and video, as
  // in the full run: with them the pages are a little slower, and two races of 2026-12-24 did not show at all. The job runs the
  // red ones once more by themselves, with both.
  const results = process.env.FW_RESULTS_DIR;
  const env = { ...(results ? { PW_TRACE: 'off', PW_VIDEO: 'off' } : {}), ...process.env, FW_TEST_KIND: process.env.FW_TEST_KIND ?? 'affected' };
  let status = 0;
  const parts = {};
  const run = (name, cmd, cmdArgs, extraEnv = {}) => {
    // A folder of its own for the pictures and traces of its red tests: Playwright empties its default one at the start of every pass, so the
    // next pass and the repetition took them away (2026-12-24).
    if (results && cmd === 'npx') cmdArgs = [...cmdArgs.slice(0, 2), `--output=${path.join(results, `out-affected-${name}`)}`, ...cmdArgs.slice(2)];
    const json = results ? { PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(results, `playwright-affected-${name}.json`) } : {};
    console.log(`\n$ ${[cmd, ...cmdArgs].join(' ')}`);
    const result = spawnSync(cmd, cmdArgs, { cwd: site, stdio: 'inherit', env: { ...env, ...json, ...extraEnv } });
    parts[name] = result.status;
    if (result.status !== 0) status = 1;
  };
  if (units.size) run('units', process.execPath, ['scripts/test-known.mjs', ...[...units.keys()].map(file => path.relative(site, path.join(repo, file)))]);
  const pw = ['playwright', 'test', '--project=chromium', '--grep-invert', '@weekly'];
  const parallel = list.filter(spec => !isSerial(spec));
  const serial = list.filter(isSerial);
  if (parallel.length) run('parallel', 'npx', [...pw, `--workers=${workers}`, ...parallel.map(s => `test/e2e/${s}`), ...passThrough]);
  if (serial.length) run('serial', 'npx', [...pw, '--workers=1', ...serial.map(s => `test/e2e/${s}`), ...passThrough]);
  for (const [name, tests, count] of [['breadth', single.filter(([spec]) => !isSerial(spec)), workers], ['breadth-serial', single.filter(([spec]) => isSerial(spec)), '1']]) {
    if (!tests.length) continue;
    // One line per test, as Playwright's --test-list wants it: [project] › file › describe › title.
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'fw-affected-')), 'tests.txt');
    writeFileSync(file, `${tests.map(([spec, test]) => `[chromium] › ${spec} › ${test}`).join('\n')}\n`);
    run(name, 'npx', [...pw, `--workers=${count}`, `--test-list=${file}`, ...passThrough]);
    rmSync(path.dirname(file), { recursive: true, force: true });
  }
  if (critical) run('critical', process.execPath, ['scripts/test-critical.mjs', '--workers', workers, ...(passThrough.length ? ['--', ...passThrough] : [])], { FW_TEST_KIND: 'affected-critical' });
  if (results) writeFileSync(path.join(results, 'affected-status.json'), `${JSON.stringify({ status, parts })}\n`);
  return status;
}

// Single tests on a command line: their names hold spaces, quotes and "›", so they travel packed.
const pack = tests => gzipSync(JSON.stringify(tests)).toString('base64url');
const unpack = text => (text ? JSON.parse(gunzipSync(Buffer.from(text, 'base64url')).toString()) : []);
// --pack < "spec › name" per line: for a run of exactly these tests (affected --tests …).
if (flag('--pack')) { console.log(pack(readFileSync(0, 'utf8').split('\n').filter(Boolean).map(line => { const at = line.indexOf(' › '); return [line.slice(0, at), line.slice(at + 3)]; }))); process.exit(0); }
// A list chosen elsewhere (npm run test:affected -- --laptop chooses on the PC, where git and the impact map are, and
// runs this on the laptop): --from-list --specs a.spec.ts,b.spec.ts --units test/unit/x.test.mjs --critical
if (flag('--from-list')) {
  const split = name => (option(name, '') || '').split(',').filter(Boolean);
  process.exit(execute(split('--specs'), new Map(split('--units').map(unit => [unit, new Set()])), flag('--critical'), unpack(option('--tests', ''))));
}

// --- 1. The diff --------------------------------------------------------------------------------------------------
const upstream = ['origin/main', 'main'].find(ref => tryGit('rev-parse', '--verify', '-q', ref));
// --head <ref> looks at a commit instead of the working tree (to ask what a branch would have run).
const head = option('--head', null);
const base = option('--base', null) ?? tryGit('merge-base', head ?? 'HEAD', upstream)?.trim();
if (!base) { console.error('test-affected: no base (pass --base <ref>)'); process.exit(2); }
if (!['--local', '--laptop', '--json', '--print-args'].some(flag) && process.env.FW_NO_PC !== '1'
  && !existsSync(path.join(process.env.FW_CLOUD_DIR || path.join(os.homedir(), 'Workspace', 'fw-cloud'), 'run-queued.sh'))) {
  const code = onThePc(process.env.FW_PC || 'pc-hostname');
  if (code !== null) process.exit(code);
  console.log('  ! the PC does not answer: chosen here, with the map and the run times of this machine');
}
const diff = parseUnifiedDiff(git('diff', '-U0', '--no-color', '--no-ext-diff', base, ...(head ? [head] : [])));
if (!head) for (const file of git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) {
  diff.set(file, { old: [], new: [], added: true, deleted: false, oldPath: null });
}

// --- 2. Tiers: rules, weekly-only tests ---------------------------------------------------------------------------
const tiersFile = path.join(site, 'test', 'tiers.json');
const tiers = existsSync(tiersFile) ? JSON.parse(readFileSync(tiersFile, 'utf8')) : { rules: [] };
const rules = (tiers.rules ?? []).map(rule => ({ ...rule, patterns: rule.paths.map(globToRegExp) }));

// --- 3. Import graph (relative imports, test and product files alike) ---------------------------------------------
const IMPORT = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
const EXTENSIONS = ['', '.ts', '.mjs', '.js', '.jsx', '.tsx', '/index.js', '/index.ts'];
const importsOf = new Map();
const rel = file => path.relative(repo, file).split(path.sep).join('/');
const scan = file => {
  if (importsOf.has(file)) return;
  importsOf.set(file, []);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return; }
  const out = [];
  for (const match of text.matchAll(IMPORT)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (!spec?.startsWith('.')) continue;
    const target = EXTENSIONS.map(ext => path.resolve(path.dirname(file), spec) + ext)
      .find(candidate => existsSync(candidate) && statSync(candidate).isFile());
    if (target && !target.includes(`${path.sep}node_modules${path.sep}`)) { out.push(target); scan(target); }
  }
  importsOf.set(file, out);
};
const walk = (dir, test) => {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') out.push(...walk(full, test)); } else if (test(entry.name)) out.push(full);
  }
  return out;
};
const e2eDir = path.join(site, 'test', 'e2e');
const specFiles = walk(e2eDir, name => name.endsWith('.spec.ts'));
const unitFiles = [...walk(path.join(site, 'test', 'unit'), name => /\.test\.m?js$/.test(name))];
for (const file of [...specFiles, ...unitFiles]) scan(file);
const reachable = new Map(); // root test file -> Set of repo-relative files it imports, transitively
const closure = root => {
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const file = stack.pop();
    for (const next of importsOf.get(file) ?? []) if (!seen.has(next)) { seen.add(next); stack.push(next); }
  }
  return new Set([...seen].map(rel));
};
for (const file of [...specFiles, ...unitFiles]) reachable.set(file, closure(file));

// --- 4. Impact map ------------------------------------------------------------------------------------------------
const mapFile = process.env.FW_IMPACT_MAP || path.join(os.homedir(), 'Workspace', 'fw-test-history', 'impact-map.json');
const map = existsSync(mapFile) ? JSON.parse(readFileSync(mapFile, 'utf8')) : null;
const mapKnown = map && tryGit('cat-file', '-e', `${map.commit}^{commit}`) !== null;
// The nightly run renews the map once a week (scripts/nightly/fernwork-nightly.sh); an old map translates today's lines
// onto a code base that has moved on, and new files fall back to the critical set without a word. Past the limit:
// warn, and run the critical set as well.
const MAP_MAX_AGE_DAYS = Number(process.env.FW_IMPACT_MAP_MAX_AGE_DAYS ?? 14);
const mapAgeDays = map?.generatedAt ? (Date.now() - Date.parse(map.generatedAt)) / 86_400_000 : Infinity;
const mapStale = Boolean(map) && !(mapAgeDays <= MAP_MAX_AGE_DAYS);
const mapDiffs = new Map(); // file -> diff entry map.commit -> base (or null when unchanged)
const mapDiff = file => {
  if (!mapKnown) return null;
  if (!mapDiffs.has(file)) mapDiffs.set(file, parseUnifiedDiff(git('diff', '-U0', '--no-color', map.commit, base, '--', file)).get(file) ?? null);
  return mapDiffs.get(file);
};

// --- 5. Select ----------------------------------------------------------------------------------------------------
const specs = new Map(); // spec path relative to test/e2e -> Set of reasons
const units = new Map();
const warnings = [];
let critical = false;
if (mapStale) {
  critical = true;
  warnings.push(`impact map is ${Number.isFinite(mapAgeDays) ? Math.floor(mapAgeDays) : '?'} days old (limit ${MAP_MAX_AGE_DAYS}): the critical set runs as well; renew it with ~/Workspace/fw-cloud/run-queued.sh origin/main coverage (docs/testing/ORACLE.md)`);
}
const addSpec = (spec, reason) => { if (!specs.has(spec)) specs.set(spec, new Set()); specs.get(spec).add(reason); };
const addUnit = (file, reason) => { if (!units.has(file)) units.set(file, new Set()); units.get(file).add(reason); };
const specRel = file => path.relative(e2eDir, file).split(path.sep).join('/');
const IGNORED = /^(docs\/|sites\/fernwork\/scripts\/(test-|weekly\/)|.*\.md$|TODO\.md$|\.githooks\/|scripts\/(weekly|nightly)\/|sites\/fernwork\/test\/(reports|tiers\.json|known-failures\.json))/;

// The critical set belongs to every change of the PDF editor (3 minutes): a last run before a landing went without it, and only its author noticed (2026-12-24).
const PDF_EDITOR = /^packages\/pdf-editor\/(?!test\/)/;
// A fix names its test in its note, and the map does not see a worker: the run before the landing of the link frame fix went without
// the link test (2026-12-26). Such a test, like a changed spec, is outside the budget and the ceiling.
const readNow = file => head ? tryGit('show', `${head}:${file}`) ?? '' : readFileSync(path.join(repo, file), 'utf8');
for (const [file, entry] of diff) {
  if (entry.deleted || !/^docs\/notes\/.*\.md$/.test(file)) continue;
  for (const spec of specsNamedIn(readNow(file), specFiles.map(specRel))) { addSpec(spec, `named in ${file}`); always.add(spec); }
}
for (const [file, entry] of diff) {
  if (IGNORED.test(file)) continue;
  critical ||= PDF_EDITOR.test(file);
  const abs = path.join(repo, file);
  let found = 0;
  if (file.startsWith('sites/fernwork/test/e2e/') && file.endsWith('.spec.ts')) {
    if (!entry.deleted) { addSpec(specRel(abs), 'changed spec'); always.add(specRel(abs)); found++; }
    continue;
  }
  if (/^sites\/fernwork\/test\/unit\/.*\.test\.m?js$/.test(file)) { if (!entry.deleted) addUnit(file, 'changed test'); continue; }
  // Importers (specs that load a helper or product module on the Node side, unit tests that import product code).
  const importers = [...reachable].filter(([, files]) => files.has(file)).map(([root]) => root);
  const specImporters = importers.filter(f => f.endsWith('.spec.ts'));
  for (const unit of importers.filter(f => !f.endsWith('.spec.ts'))) { addUnit(rel(unit), `imports ${file}`); found++; }
  if (specImporters.length > MAX_IMPORTERS) {
    critical = true;
    warnings.push(`${file} is imported by ${specImporters.length} spec files: running the critical set instead (the full run covers the rest)`);
  } else for (const spec of specImporters) { addSpec(specRel(spec), `imports ${file}`); found++; }
  // Test data (fixtures, baselines, PDFs): the specs that name the file.
  if (/^sites\/fernwork\/test\//.test(file) && !/\.(m?js|ts)$/.test(file)) {
    const name = path.basename(file);
    for (const spec of specFiles) if (readFileSync(spec, 'utf8').includes(name)) { addSpec(specRel(spec), `names ${name}`); found++; }
  }
  // The impact map.
  const covered = map?.files?.[file];
  if (covered && !entry.added) {
    const lines = translateLines(touchedOldLines(entry), mapDiff(file));
    // Per changed line, the spec files that ran it (or, when none did, those of the nearest line within NEAR that
    // some spec ran). Which of them run is decided below, over all files together.
    const runAt = line => Object.keys(covered).filter(index => runsContain(covered[index], line))
      .map(index => map.specs[index]).filter(spec => existsSync(path.join(e2eDir, spec)));
    let near = 0;
    const none = [];
    for (const line of lines) {
      let specsHere = runAt(line);
      for (let distance = 1; !specsHere.length && distance <= NEAR; distance++) {
        specsHere = [...new Set([...runAt(line - distance), ...runAt(line + distance)])];
        if (specsHere.length) near++;
      }
      if (specsHere.length) { changedLines.push({ file, line, specs: specsHere, of: Object.keys(covered).length }); found++; } else none.push(line);
      const perTest = map.byTest?.files?.[file];
      if (perTest) for (let distance = 0; distance <= NEAR; distance++) {
        const here = [...testsAtLine(perTest, line - distance), ...testsAtLine(perTest, line + distance)];
        for (const id of here) touching.add(id);
        if (here.length) { touchedLines.push({ specs: [...new Set(here)], of: map.byTest.tests.length }); break; }
      }
    }
    if (near) warnings.push(`${file}: ${near} changed line(s) no spec runs; took the specs of the code around them`);
    if (none.length) warnings.push(`${file}: no spec runs lines ${none.slice(0, 6).join(', ')}${none.length > 6 ? ' …' : ''} or the code around them – write a test`);
  }
  // Path rules (tiers.json).
  for (const rule of rules) {
    if (!rule.patterns.some(re => re.test(file))) continue;
    for (const spec of rule.specs ?? []) {
      if (spec === '@critical') { critical = true; continue; }
      const re = globToRegExp(spec);
      for (const match of specFiles.map(specRel).filter(name => re.test(name))) { addSpec(match, rule.always ? 'always runs with such a change (tiers.json)' : `rule: ${rule.why ?? rule.paths[0]}`); if (rule.always) always.add(match); found++; }
    }
    for (const [spec, names] of Object.entries(rule.tests ?? {})) for (const name of names) {
      if (!alwaysTests.some(([file, test]) => file === spec && test === name)) alwaysTests.push([spec, name]);
      found++;
    }
    for (const unit of rule.units ?? []) { addUnit(unit, `rule: ${rule.why ?? rule.paths[0]}`); found++; }
  }
  if (!found && /^(packages|sites\/fernwork)\//.test(file) && !/\/test\//.test(file)) {
    unmapped.push(file);
    if (!map) warnings.push(`no impact map at ${mapFile}: ${file} gets the critical set`);
    else if (!covered) warnings.push(`${file} is not in the impact map (new file, worker code or not loaded by any spec): critical set`);
    critical = critical || !covered;
  }
}

for (const [spec, name] of alwaysTests) if (!specs.has(spec)) single.push([spec, name]);

// --- 5b. Pick from the impact map ---------------------------------------------------------------------------------
// Greedy cover: take the spec that runs the most still-uncovered changed lines per minute of its run time (from the
// test history), until every line is run by COVER picked specs; then, while the budget lasts, the specs most about the
// change: they run changed lines few others run, and their text shares the diff's words (impact-lib.mjs, relevance).
// Measured on the 79 commits of December 2026 that changed the editor and an existing spec: at 12 test-minutes this
// order picks 79 of the 109 specs (72 %), the order before (specific hits per minute) 65 (60 %); at 20 minutes 78 %. A spec picked for
// another reason counts as picked already. What does not fit is listed by name.
if (changedLines.length) {
  const durations = specDurations(loadRuns(56));
  const cost = spec => Math.max(5_000, durations.get(spec) ?? 60_000);
  const need = changedLines.map(entry => Math.min(COVER, entry.specs.length));
  const picked = new Set([...specs.keys()]);
  const covers = spec => changedLines.reduce((n, entry, i) => n + (need[i] > 0 && entry.specs.includes(spec) ? 1 : 0), 0);
  for (const spec of picked) changedLines.forEach((entry, i) => { if (entry.specs.includes(spec)) need[i]--; });
  let spent = 0;
  const candidates = [...new Set(changedLines.flatMap(entry => entry.specs))].filter(spec => !picked.has(spec));
  while (need.some(n => n > 0)) {
    let best = null, bestGain = 0;
    for (const spec of candidates) {
      if (picked.has(spec)) continue;
      const gain = covers(spec) / cost(spec);
      if (gain > bestGain) { best = spec; bestGain = gain; }
    }
    if (!best) break;
    picked.add(best);
    spent += cost(best);
    const files = new Set();
    changedLines.forEach((entry, i) => { if (entry.specs.includes(best)) { if (need[i] > 0) files.add(entry.file); need[i]--; } });
    addSpec(best, `runs changed lines of ${[...files].join(', ')}`);
  }
  const coverMs = spent;
  const productFiles = [...diff.keys()].filter(file => /^(packages|sites\/fernwork)\//.test(file) && !/\/test\//.test(file) && !IGNORED.test(file));
  const query = diffWords(git('diff', '-U0', '--no-color', '--no-ext-diff', base, ...(head ? [head] : []), '--', ...productFiles));
  const score = relevance(changedLines, wordScores(query, new Map(specFiles.map(file => [specRel(file), readFileSync(file, 'utf8')]))));
  const ranked = candidates.filter(spec => !picked.has(spec)).sort((a, b) => score.get(b) - score.get(a));
  const perTest = testDurations(loadRuns(56)), idsOf = new Map();
  for (const id of touching) { const spec = map.specs[map.byTest.tests[id][0]]; if (!idsOf.has(spec)) idsOf.set(spec, []); idsOf.get(spec).push(id); }
  const nameOf = id => map.byTest.tests[id][1];
  const closest = spec => { // its tests that run a changed line, the ones most about the change first
    const ids = idsOf.get(spec) ?? [], own = new Set(ids), text = readFileSync(path.join(e2eDir, spec), 'utf8');
    const byText = wordScores(query, new Map(ids.map(id => [nameOf(id), testText(text, nameOf(id))])));
    const lines = touchedLines.map(line => ({ of: line.of, specs: line.specs.filter(id => own.has(id)) })).filter(line => line.specs.length);
    const order = relevance(lines, new Map(ids.map(id => [id, byText.get(nameOf(id))])));
    return ids.sort((a, b) => order.get(b) - order.get(a) || a - b);
  };
  for (const spec of ranked) {
    if (spent >= BUDGET_MS) break;
    if (cost(spec) <= WHOLE_MS) {
      if (spent + cost(spec) > BUDGET_MS) continue;
      picked.add(spec);
      spent += cost(spec);
      addSpec(spec, 'about the change (within the budget)');
      continue;
    }
    let share = 0;
    for (const id of isSerial(spec) ? [] : closest(spec)) {
      const ms = START_MS + (perTest.get(`${spec}\u0000${nameOf(id)}`) ?? 15_000);
      if (single.some(([file, name]) => file === spec && name === nameOf(id))) continue;
      if (share + ms > SHARE_MS || spent + ms > BUDGET_MS) continue;
      share += ms; spent += ms; single.push([spec, nameOf(id)]);
      partly.set(spec, (partly.get(spec) ?? 0) + 1);
    }
  }
  for (const [spec, n] of partly) console.log(`test:affected: ${n} of the ${(idsOf.get(spec) ?? []).length} tests in ${spec} that run a changed line, the closest (the whole file takes ${(cost(spec) / 60_000).toFixed(1)} min)`);
  for (const spec of ranked) if (!picked.has(spec) && !partly.has(spec)) leftOut.push({ spec, minutes: cost(spec) / 60_000, score: score.get(spec) });
  if (coverMs > BUDGET_MS) warnings.push(`covering every changed line takes ${(coverMs / 60_000).toFixed(1)} test-minutes, over the budget of ${BUDGET_MS / 60_000}`);
}

if (flag('--no-units')) units.clear();

// --- 5c. A cross-section of single tests (impact-lib.mjs, crossSection) --------------------------------------------
// Editor code the map cannot see (the PDF worker): every test of the editor may run it, so the cross-section is taken from all of them.
const unseen = map?.byTest ? [...diff.keys()].filter(file => /^packages\/pdf-editor\/(src|pdfium)\//.test(file) && !/\.css$/.test(file) && !map.byTest.files[file]) : [];
if (unseen.length) for (const [file, packed] of Object.entries(map.byTest.files)) if (/^packages\/pdf-editor\/src\/pdf-tools-shell\.jsx$/.test(file)) {
  for (let i = 0; i < packed.runs.length; i += 3) for (const id of testsAtLine(packed, packed.runs[i])) touching.add(id);
}
const near = new Set(single.map(([spec, name]) => `${spec}\u0000${name}`));
if (touching.size && BREADTH_MS > 0) {
  const { tests: all, files: perFile } = map.byTest, durations = testDurations(loadRuns(56)), present = new Set(specFiles.map(specRel));
  const cost = id => START_MS + Math.max(500, durations.get(`${map.specs[all[id][0]]}\u0000${all[id][1]}`) ?? 15_000);
  const area = new Set([...diff.keys()].filter(file => perFile[file] || unseen.includes(file)).map(file => file.split('/').slice(0, 2).join('/')));
  const candidates = [...touching].filter(id => { const spec = map.specs[all[id][0]]; return present.has(spec) && !specs.has(spec) && !isSerial(spec) && !near.has(`${spec}\u0000${all[id][1]}`); });
  const { picked, spent } = crossSection({ files: Object.entries(perFile).filter(([file]) => area.has(file.split('/').slice(0, 2).join('/'))).map(([, packed]) => packed),
    count: all.length, candidates, cost, budgetMs: BREADTH_MS });
  for (const id of picked) single.push([map.specs[all[id][0]], all[id][1]]);
  if (!picked.length) console.log(`test:affected: no cross-section, the ${touching.size} tests that run a changed line are in the chosen files already`);
  else console.log(`test:affected: cross-section of ${picked.length} single tests from ${new Set(picked.map(id => all[id][0])).size} spec files, ${(spent / 60_000).toFixed(1)} test-minutes (${touching.size} tests run a changed line)`);
} else if (changedLines.length && BREADTH_MS > 0 && !map.byTest) warnings.push('the impact map has no single tests (older than 2026-12-24): no cross-section');

// --- 5d. The ceiling: whole files go, the longest of the least telling kind first; the cross-section and what runs a changed line stay longest.
const overLimit = []; // { spec, minutes }
if (MOST_MS < Infinity) {
  const durations = specDurations(loadRuns(56)), perTest = testDurations(loadRuns(56));
  const cost = spec => Math.max(5_000, durations.get(spec) ?? 60_000);
  const rank = spec => { const why = [...specs.get(spec)].join(' '); return /changed spec|runs changed lines/.test(why) ? 0 : /rule:/.test(why) ? 1 : /about the change/.test(why) ? 2 : 3; };
  // What always runs comes on top: a big diff had used up the ceiling, and the everyday files, the longest ones, went first.
  let total = [...specs.keys()].filter(spec => !always.has(spec)).reduce((sum, spec) => sum + cost(spec), 0) + single.reduce((sum, [spec, name]) => sum + START_MS + (perTest.get(`${spec}\u0000${name}`) ?? 15_000), 0);
  for (const spec of [...specs.keys()].filter(name => !always.has(name)).sort((a, b) => rank(b) - rank(a) || cost(b) - cost(a))) {
    if (total <= MOST_MS) break;
    total -= cost(spec); specs.delete(spec); overLimit.push({ spec, minutes: cost(spec) / 60_000 });
  }
  const fixed = [...always].reduce((sum, spec) => sum + cost(spec), 0);
  console.log(`test:affected: ${(total / 60_000).toFixed(0)} test-minutes, ceiling ${MOST_MS / 60_000}${fixed ? `; plus ${(fixed / 60_000).toFixed(0)} that always run with such a change (${always.size} spec files)` : ''}`);
}

// --- 6. Report and run --------------------------------------------------------------------------------------------
const list = [...specs.keys()].sort();
console.log(`test:affected: diff ${base.slice(0, 10)}..${head ?? 'working tree'}, ${diff.size} files; impact map ${map ? `${map.commit.slice(0, 10)} (${map.generatedAt.slice(0, 10)})${mapKnown ? '' : ', commit unknown here: lines untranslated'}` : 'missing'}`);
for (const spec of list) console.log(`  ${spec}  ← ${[...specs.get(spec)].slice(0, 3).join('; ')}${specs.get(spec).size > 3 ? ' …' : ''}`);
for (const unit of [...units.keys()].sort()) console.log(`  unit ${unit}`);
for (const [spec, name] of single) console.log(`  one test: ${spec} › ${name}`);
if (critical) console.log('  + the critical set (@critical)');
for (const warning of warnings) console.log(`  ! ${warning}`);
const sum = entries => entries.reduce((total, entry) => total + entry.minutes, 0).toFixed(0);
if (leftOut.length) {
  // Every one by name: the closest with their run time, the rest in one block.
  console.log(`  NOT RUN (budget ${BUDGET_MS / 60_000} test-minutes): ${leftOut.length} more spec files run changed lines, ${sum(leftOut)} test-minutes. Closest to the change first; --budget <minutes> takes more, tonight's full run has them all:`);
  for (const entry of leftOut.slice(0, 10)) console.log(`    not run: ${entry.spec} (${entry.minutes.toFixed(1)} min)`);
  if (leftOut.length > 10) console.log(`    not run: ${leftOut.slice(10).map(entry => entry.spec.replace(/\.spec\.ts$/, '')).join(', ')}`);
}
for (const entry of overLimit) console.log(`  OVER THE CEILING, left to the full run: ${entry.spec} (${entry.minutes.toFixed(1)} min)`);
if (!list.length && !units.size && !critical && !single.length) console.log('  nothing to run');
// process.exit drops what a pipe has not taken yet: with a long list the caller got no last line ("unbekannter Satz: test:", 2026-12-24).
const written = () => new Promise(done => process.stdout.write('', done));
if (flag('--list') || flag('--json')) {
  if (!flag('--json')) console.log(notRunSummary());
  if (flag('--json')) console.log(JSON.stringify({ base, specs: list, units: [...units.keys()], single, critical, warnings, notRun: [...leftOut, ...overLimit].map(entry => entry.spec), partly: [...partly.keys()], unseen: [...new Set([...unseen, ...unmapped])] }));
  await written();
  process.exit(0);
}

// For a caller that queues the run itself (scripts/nightly/fernwork-betroffen.sh): the arguments of run-queued.sh in one line, last.
if (flag('--print-args')) {
  const held = new Set(readFileSync(path.join(process.env.FW_CLOUD_DIR || path.join(os.homedir(), 'Workspace', 'fw-cloud'), 'pc-only-specs.txt'), 'utf8').split('\n').map(line => line.split('#')[0].trim()).filter(Boolean));
  const files = list.filter(spec => !held.has(spec)), tests = single.filter(([spec]) => !held.has(spec));
  console.log(files.length || units.size || tests.length || critical ? oracleArgs(git('rev-parse', '--verify', `${head ?? 'HEAD'}^{commit}`).trim(), files, units, critical, tests).join(' ') : 'nothing');
  await written();
  process.exit(0);
}

if (flag('--laptop')) {
  // Heavy runs go to the laptop (docs/testing/STRATEGY.md): the same selection, run there with the launcher.
  // The agents' copy on the PC, else the versioned one (scripts/weekly/run-laptop.sh; both are kept the same).
  const launcher = [process.env.FW_LAPTOP_LAUNCHER, path.join(os.homedir(), 'Workspace', 'fernwork-pdf-rc', 'run-laptop.sh'),
    path.join(repo, 'scripts', 'weekly', 'run-laptop.sh')].find(file => file && existsSync(file));
  if (!launcher) {
    console.error('test:affected --laptop: no laptop launcher (run-laptop.sh) here. Run without --laptop (Oracle) or with --local.');
    process.exit(2);
  }
  const name = process.env.FW_LAPTOP_NAME || path.basename(repo).replace(/^fw-/, '');
  const log = option('--log', path.join(os.homedir(), 'Workspace', 'fw-runs', 'affected', `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`));
  const remote = ['node', 'sites/fernwork/scripts/test-affected.mjs', '--from-list', '--workers', option('--workers', '3'),
    ...(list.length ? ['--specs', list.join(',')] : []), ...(units.size ? ['--units', [...units.keys()].join(',')] : []),
    ...(single.length ? ['--tests', pack(single)] : []), ...(critical ? ['--critical'] : []), ...(passThrough.length ? ['--', ...passThrough] : [])];
  console.log(`\ntest:affected on the laptop as "${name}", log ${log}`);
  const result = spawnSync('bash', [launcher, repo, name, log, ...remote], { stdio: 'inherit', env: process.env });
  const tail = existsSync(log) ? readFileSync(log, 'utf8') : '';
  console.log(tail.split('\n').filter(line => /\d+ (failed|flaky|passed|skipped|did not run)|Red means new|NEW |EXPIRED|\[critical\]|^exit=/.test(line.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''))).join('\n'));
  process.exit(result.status === 0 && /exit=0\s*$/.test(tail) ? 0 : 1);
}
if (flag('--local') && browserForbidden() && (list.length || critical || single.length)) { console.error(`test:affected --local: ${browserForbidden()} Leave --local out (Oracle).`); process.exit(2); }
if (flag('--local')) process.exit(execute(list, units, critical, single));
process.exit(runOnOracle(list, units, critical, single));

// --- Oracle (default) ---------------------------------------------------------------------------------------------
// The commit to send: --head as given, HEAD when the working tree is clean, otherwise a snapshot commit of the working
// tree (a temporary index: tracked changes and untracked files, never ignored ones such as test/pdfs/). It is not on a
// branch and goes away with git's garbage collection.
function snapshotCommit() {
  if (head) return git('rev-parse', '--verify', `${head}^{commit}`).trim();
  const headSha = git('rev-parse', 'HEAD').trim();
  if (!git('status', '--porcelain', '--untracked-files=all').trim()) return headSha;
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'fw-affected-'));
  try {
    const index = path.join(tmp, 'index');
    const realIndex = path.resolve(repo, git('rev-parse', '--git-path', 'index').trim());
    if (existsSync(realIndex)) copyFileSync(realIndex, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    execFileSync('git', ['add', '-A', '--', '.'], { cwd: repo, env });
    const tree = execFileSync('git', ['write-tree'], { cwd: repo, env, encoding: 'utf8' }).trim();
    return execFileSync('git', ['commit-tree', tree, '-p', headSha, '-m', 'test:affected: snapshot of the working tree'],
      { cwd: repo, encoding: 'utf8' }).trim();
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

function oracleArgs(sha, specList, unitMap, runCritical, tests) {
  return [sha, 'affected', ...(specList.length ? ['--specs', specList.join(',')] : []),
    ...(unitMap.size ? ['--units', [...unitMap.keys()].join(',')] : []), ...(tests.length ? ['--tests', pack(tests)] : []), ...(runCritical ? ['--critical'] : []),
    ...(passThrough.length ? ['--', ...passThrough] : [])];
}
function runOnOracle(specList, unitMap, runCritical, tests) {
  if (!specList.length && !unitMap.size && !runCritical && !tests.length) return 0;
  const cloud = process.env.FW_CLOUD_DIR || path.join(os.homedir(), 'Workspace', 'fw-cloud');
  const runQueued = path.join(cloud, 'run-queued.sh');
  if (!existsSync(runQueued)) {
    console.error(`test:affected: ${runQueued} is missing and the PC does not answer over ssh. Run it there, or here with --local (a machine that may start a browser).`);
    return 2;
  }
  // Specs the tool runs only on the PC (fw-cloud/pc-only-specs.txt: "<spec>\t# reason"): they read what the export
  // leaves out (legal/ and de/ with the user's details, private PDFs, image baselines) or measure time. Sent to Oracle
  // they failed with ENOENT (legal-pages, 2026-12-19); they stay out and are named for --local here.
  const pcOnlyFile = path.join(cloud, 'pc-only-specs.txt');
  const pcOnlyText = existsSync(pcOnlyFile) ? readFileSync(pcOnlyFile, 'utf8') : '';
  const pcOnly = new Set(pcOnlyText.split('\n').map(line => line.split('#')[0].trim()).filter(Boolean));
  const heldBack = specList.filter(spec => pcOnly.has(spec));
  tests = tests.filter(([spec]) => !pcOnly.has(spec));
  if (heldBack.length) {
    console.log(`  ! these specs are held back from Oracle: ${heldBack.join(', ')} (${pcOnlyFile}); no browser runs on the PC, so nothing covers them in this run`);
    specList = specList.filter(spec => !pcOnly.has(spec));
    if (!specList.length && !unitMap.size && !runCritical && !tests.length) return 0;
  }
  // Specs whose tests read private PDFs skip them on Oracle (the PDFs never leave the PC).
  const privateSpecs = specList.filter(spec => /privatePdf\(|FERNWORK_[A-Z0-9_]+_PDF|test\/pdfs\//.test(readFileSync(path.join(e2eDir, spec), 'utf8')));
  if (privateSpecs.length) console.log(`  ! tests with private PDFs: ${privateSpecs.join(', ')}. They run on Oracle where its checkout holds the PDF, else they skip (skipped-private in the summary)`);
  const sha = snapshotCommit();
  const args = oracleArgs(sha, specList, unitMap, runCritical, tests);
  console.log(`\ntest:affected on Oracle: ${sha.slice(0, 12)}${head ? ` (--head ${head})` : sha === tryGit('rev-parse', 'HEAD')?.trim() ? '' : ' (snapshot of the working tree)'}`);
  const started = Date.now();
  const workers = option('--workers', null);
  const result = spawnSync('bash', [runQueued, ...args], { stdio: 'inherit',
    env: { ...process.env, FW_REPO: repo, ...(workers ? { FW_WORKERS: workers } : {}) } });
  // The result folder run.sh wrote: results/<sha>-affected-<time>, the newest one started after us.
  const resultsDir = path.join(cloud, 'results');
  const dir = (existsSync(resultsDir) ? readdirSync(resultsDir) : []).filter(name => name.startsWith(`${sha}-affected-`))
    .map(name => path.join(resultsDir, name)).filter(full => statSync(full).mtimeMs >= started - 120_000)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!dir) { console.error('test:affected: no result folder from Oracle'); return result.status || 1; }
  const read = file => { try { return readFileSync(path.join(dir, file), 'utf8'); } catch { return ''; } };
  const rc = Number(read('exit-code').trim() || 95);
  // The history lines come home, so test:history sees Oracle runs too.
  const history = path.join(dir, 'history', 'runs');
  const home = process.env.FW_TEST_HISTORY_DIR || path.join(os.homedir(), 'Workspace', 'fw-test-history');
  if (existsSync(history)) for (const month of readdirSync(history)) {
    mkdirSync(path.join(home, 'runs', month), { recursive: true });
    for (const file of readdirSync(path.join(history, month))) copyFileSync(path.join(history, month, file), path.join(home, 'runs', month, file));
  }
  console.log(`\n${read('summary.txt').split('\n').filter(line => !/^\s+failed\s/.test(line)).join('\n')}`);
  const notMeasured = offene(lies(path.join(dir, 'history')));
  if (notMeasured.length) {
    console.log(`Not measured: ${notMeasured.length} time guard(s), Oracle had no capacity for a verdict. Neither red nor green; measure them in a quiet window (npm run test:nachholen -w fernwork -- --oracle):`);
    for (const entry of notMeasured) console.log(`  NICHT GEMESSEN  ${alsZeile(entry)}`);
  }
  console.log(notRunSummary(heldBack));
  console.log(`Result: ${dir}`);
  if (rc > 1) { console.error(`test:affected: Oracle ended with ${rc} (no verdict: machine, export or build; docs/testing/ORACLE.md)`); return rc; }
  let verdict = null, status = null;
  try { verdict = JSON.parse(read('summary.json')).verdict; } catch { /* no summary */ }
  try { status = JSON.parse(read('affected-status.json')); } catch { /* old job */ }
  const unitsRed = status?.parts?.units ? 1 : 0;
  if (unitsRed) console.log('test:affected: unit tests red (log-affected.txt)');
  const fresh = verdict ? verdict.new.length : (rc ? 1 : 0), open = verdict?.open_on_main;
  // "0 new" alone was read as "all is well" while the nightly run had 22 unjudged red tests on main (2026-12-26).
  if (verdict) console.log(`\nVERDICT: ${fresh} new${open?.tests?.length ? `, main has ${open.tests.length} unresolved red (nightly run on ${open.sha.slice(0, 9)}, named above)` : ''}`);
  return fresh || unitsRed ? 1 : 0;
}

/** The last thing before the verdict: what this run did not look at. (Until 2026-12-26 a list of the same name hid it: it was never printed.) */
function notRunSummary(heldBack = []) {
  const whole = [...leftOut, ...overLimit].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)), names = entries => entries.map(entry => entry.spec.replace(/\.spec\.ts$/, '')).join(', ');
  const parts = [...partly].map(([spec, count]) => `${spec.replace(/\.spec\.ts$/, '')} (${count} tests of it ran)`);
  // The map sees no Web Worker: 6 of 22 landings of 2026-12-25 changed only the PDF worker and were told that nothing was left out.
  const blind = [...new Set([...unseen, ...unmapped])];
  if (!whole.length && !parts.length && !heldBack.length && !blind.length) return '\nNOT RUN: nothing; every spec file that runs a changed line ran.';
  const lines = ['', whole.length ? `NOT RUN: ${whole.length} spec files that run changed lines (${sum(whole)} test-minutes), left to the nightly full run. Green above says nothing about them:` : 'NOT RUN, left to the nightly full run. Green above says nothing about it:'];
  if (blind.length) lines.push(`  unknown for ${blind.join(', ')}: the impact map does not see this code (Web Worker, new file). Of the other spec files only the cross-section ran.`);
  if (whole.length) lines.push(`  ${names(whole)}`);
  if (parts.length) lines.push(`  only in part: ${parts.join(', ')}`);
  if (heldBack.length) lines.push(`  held back from Oracle: ${heldBack.join(', ')}`);
  return lines.join('\n');
}

/**
 * From a machine without the Oracle tools: the commit goes to the PC, and this tool runs there in a checkout of it, in a unit of its own.
 * Returns the exit code, or null when the PC does not answer (then it goes on here).
 */
function onThePc(pc) {
  const ssh = (script, options = {}) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', pc, script], { encoding: 'utf8', maxBuffer: 64 << 20, ...options });
  if (ssh('test -x Workspace/fw-cloud/run-queued.sh').status !== 0) return null;
  const sha = snapshotCommit(), since = git('merge-base', base, sha).trim(), name = `affected-${sha.slice(0, 12)}-${Date.now().toString(36)}`;
  const ref = `refs/affected/${name}`, folder = 'Workspace/fw-betroffen/agenten', tmp = mkdtempSync(path.join(os.tmpdir(), 'fw-affected-'));
  const own = [...args.filter((arg, i) => !['--base', '--head'].includes(arg) && !['--base', '--head'].includes(args[i - 1]))];
  if (own.some(arg => !/^[\w@%+=:,./-]+$/.test(arg))) { console.error('test:affected: the PC takes only plain arguments (no spaces or quotes)'); return 2; }
  const agent = (process.env.FW_AGENT || path.basename(repo)).replace(/[^\w.-]/g, '-');
  try {
    git('update-ref', ref, sha);
    try { if (!upstream || tryGit('merge-base', '--is-ancestor', sha, upstream) === null) git('bundle', 'create', '-q', path.join(tmp, `${name}.bundle`), ref, ...(upstream ? [`^${upstream}`] : [])); } finally { tryGit('update-ref', '-d', ref); }
    writeFileSync(path.join(tmp, `${name}.sh`), `#!/bin/bash
# Ended or not, its checkout goes; what was killed too hard for that goes after two days.
trap 'cd ~/source/fernwork; git worktree remove --force ~/${folder}/${name} 2>/dev/null' EXIT; trap 'exit 143' TERM INT
find ~/${folder} -mindepth 1 -maxdepth 1 -name 'affected-*' -mtime +2 -exec rm -rf {} + ; cd ~/source/fernwork && git fetch -q origin main || exit 2
[ ! -e ~/${folder}/${name}.bundle ] || git fetch -q ~/${folder}/${name}.bundle ${ref} || exit 2
git worktree add -q --detach ~/${folder}/${name} ${sha} || exit 2
cd ~/${folder}/${name} && node sites/fernwork/scripts/test-affected.mjs --base ${since} --head ${sha} ${own.join(' ')}; rc=$?
echo "test:affected exit=$rc"\n`);
    if (ssh(`mkdir -p ${folder}`).status !== 0) return null;
    const sent = [`${name}.sh`, `${name}.bundle`].map(file => path.join(tmp, file)).filter(file => existsSync(file));
    if (spawnSync('scp', ['-q', '-o', 'BatchMode=yes', ...sent, `${pc}:${folder}/`], { stdio: 'inherit' }).status !== 0) return null;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const begun = ssh(`systemd-run --user --quiet --collect --unit=${name} --setenv=PATH="$PATH" --setenv=FW_AGENT=${agent} bash -c "bash ~/${folder}/${name}.sh > ~/${folder}/${name}.log 2>&1" && systemctl --user show -p MainPID --value ${name}`);
  const pid = Number(begun.stdout?.trim());
  if (begun.status !== 0 || !pid) { console.error(`test:affected: could not start it on ${pc}\n${begun.stderr}`); return 2; }
  if (!flag('--list')) console.log(`test:affected runs on ${pc} as ${name} (log there: ~/${folder}/${name}.log). This waits for it; a lost connection does not end it.`);
  let text = '';
  for (let lost = 0; lost < 40; lost += 1) { // ssh returns when the run ends, or when the connection is lost: then look again
    ssh(`tail --pid=${pid} -f /dev/null`);
    text = ssh(`cat ${folder}/${name}.log`).stdout ?? '';
    if (/^test:affected exit=\d+$/m.test(text)) break;
    spawnSync('sleep', ['30']);
  }
  console.log(text.replace(/^test:affected exit=\d+\n?/m, ''));
  return Number(/^test:affected exit=(\d+)$/m.exec(text)?.[1] ?? 95);
}
