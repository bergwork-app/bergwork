#!/usr/bin/env node
// Which spec files add no coverage of their own? Reads the per-worker files of a coverage run (playwright-coverage.ts),
// optionally the Playwright JSON results of a normal run for the time each spec file takes, and writes a Markdown table
// plus JSON. A spec file is "covered elsewhere" when every byte of first-party script it runs is also run by another
// spec file of the same run. Covered elsewhere is not the same as useless: a spec that asserts a contract (a TODO ID, a
// fixed report, @critical) checks something the others only execute. The script lists both and decides nothing.
//   node test/coverage/analyze.mjs <coverage dir> [--results a.json,b.json] [--out <file.md>]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const option = (name, fallback = '') => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const dir = resolve(process.argv[2] ?? '');
const resultFiles = option('--results').split(',').filter(Boolean);
const outFile = resolve(option('--out', join(dir, 'spec-coverage.md')));

// First-party code: our pages, the shell kit, the editor bundle. Third-party libraries under tools/vendor/ (pdf.js,
// pdf-lib, mathjs, three, …) say nothing about which spec tests what of ours.
const firstParty = path => !/^\/tools\/vendor\//.test(path) || /^\/tools\/vendor\/pdf-tools\//.test(path);

// 1. Merge the worker files.
const union = (a, b) => {
  const all = [...a, ...b].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [s, e] of all) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]);
  }
  return out;
};
const lengths = new Map();
const specs = new Map(); // key -> { tests, scripts: Map(path -> ranges) }
for (const name of readdirSync(dir).filter(n => /^worker-.*\.json$/.test(n))) {
  const data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  for (const [path, length] of Object.entries(data.scripts)) lengths.set(path, Math.max(lengths.get(path) ?? 0, length));
  for (const [key, spec] of Object.entries(data.specs)) {
    const row = specs.get(key) ?? { tests: 0, scripts: new Map() };
    row.tests += spec.tests;
    for (const [path, ranges] of Object.entries(spec.scripts)) {
      if (!firstParty(path)) continue;
      row.scripts.set(path, union(row.scripts.get(path) ?? [], ranges));
    }
    specs.set(key, row);
  }
}

// 2. Time per spec file and project from the results of a normal (uninstrumented) run.
const seconds = new Map();
const walk = (suite, file) => {
  for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
    const key = `${test.projectName}|${spec.file ?? file}`;
    seconds.set(key, (seconds.get(key) ?? 0) + (test.results ?? []).reduce((sum, r) => sum + (r.duration ?? 0), 0) / 1000);
  }
  for (const child of suite.suites ?? []) walk(child, suite.file ?? file);
};
for (const file of resultFiles) if (existsSync(file)) for (const suite of JSON.parse(readFileSync(file, 'utf8')).suites ?? []) walk(suite);

// 3. Own purpose: a TODO ID, a fixed report naming the spec, a @critical test, the default-ux list.
const reportsDir = join(site, 'test', 'reports');
const reportText = [];
const collectNotes = d => { for (const n of readdirSync(d, { withFileTypes: true })) {
  if (n.isDirectory()) collectNotes(join(d, n.name)); else if (n.name === 'note.md') reportText.push(readFileSync(join(d, n.name), 'utf8'));
} };
if (existsSync(reportsDir)) collectNotes(reportsDir);
const knownFailures = existsSync(join(site, 'test', 'known-failures.json')) ? readFileSync(join(site, 'test', 'known-failures.json'), 'utf8') : '';
const purpose = file => {
  const path = join(site, 'test', 'e2e', file);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const ids = [...new Set(text.match(/\b(?:PDF|BW|CONV|VIEW|CRAFT|PLAN|PRINT|REVIEW|UX|FW)(?:-[A-Z]+)?-[A-Z]?\d+\b/g) ?? [])];
  const reasons = [];
  if (ids.length) reasons.push(ids.slice(0, 6).join(' '));
  if (reportText.some(t => t.includes(basename(file)))) reasons.push('fixed report');
  if (/@critical/.test(text)) reasons.push('@critical');
  if (knownFailures.includes(basename(file))) reasons.push('known-failures');
  return reasons;
};

// 4. How many spec keys run each byte, and each spec's bytes that no other spec key runs.
const perScript = new Map(); // path -> { count: Uint16Array, ones: Int32Array prefix of count === 1 }
for (const [path, length] of lengths) {
  if (!firstParty(path)) continue;
  const diff = new Int32Array(length + 1);
  for (const spec of specs.values()) for (const [s, e] of spec.scripts.get(path) ?? []) { diff[s] += 1; diff[Math.min(e, length)] -= 1; }
  const count = new Uint16Array(length);
  let running = 0;
  for (let i = 0; i < length; i++) { running += diff[i]; count[i] = running; }
  perScript.set(path, { count });
}
const uniqueBytes = (spec, threshold = 1) => {
  let total = 0;
  for (const [path, ranges] of spec.scripts) {
    const count = perScript.get(path)?.count;
    if (!count) continue;
    for (const [s, e] of ranges) for (let i = s; i < e && i < count.length; i++) if (count[i] <= threshold) total++;
  }
  return total;
};
const coveredBytes = spec => [...spec.scripts.values()].reduce((sum, ranges) => sum + ranges.reduce((a, [s, e]) => a + e - s, 0), 0);

// Module names in an unminified esbuild bundle (FERNWORK_BUNDLE_MINIFY=0): "// src/foo.jsx" comments start each module.
const modules = new Map();
const moduleAt = (path, offset) => {
  if (!modules.has(path)) {
    const file = join(site, path);
    const marks = [];
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/^\/\/ ((?:\.\.\/)*(?:src|node_modules|packages)\/[^\n]+)$/gm)) marks.push([m.index, m[1]]);
    }
    modules.set(path, marks);
  }
  const marks = modules.get(path);
  let lo = 0, hi = marks.length - 1, found = path;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (marks[mid][0] <= offset) { found = marks[mid][1]; lo = mid + 1; } else hi = mid - 1; }
  return found.replace(/^(\.\.\/)+/, '');
};
const uniqueModules = spec => {
  const byModule = new Map();
  for (const [path, ranges] of spec.scripts) {
    const count = perScript.get(path)?.count;
    if (!count) continue;
    for (const [s, e] of ranges) for (let i = s; i < e && i < count.length; i++) if (count[i] === 1) {
      const name = moduleAt(path, i);
      byModule.set(name, (byModule.get(name) ?? 0) + 1);
    }
  }
  return [...byModule].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, bytes]) => `${name} ${bytes}`).join(', ');
};

const rows = [...specs].map(([key, spec]) => {
  const [project, file] = key.split('|');
  return { key, project, file, tests: spec.tests, covered: coveredBytes(spec), unique: uniqueBytes(spec),
    seconds: Math.round(seconds.get(key) ?? 0), purpose: purpose(file), spec };
}).filter(r => r.covered > 0);

// 5. A set that can go together without losing a byte: greedy, slowest first, each removal lowers the counts.
const removable = [];
for (const row of [...rows].filter(r => r.unique === 0).sort((a, b) => b.seconds - a.seconds)) {
  let ok = true;
  outer: for (const [path, ranges] of row.spec.scripts) {
    const count = perScript.get(path)?.count;
    if (!count) continue;
    for (const [s, e] of ranges) for (let i = s; i < e && i < count.length; i++) if (count[i] < 2) { ok = false; break outer; }
  }
  if (!ok) continue;
  for (const [path, ranges] of row.spec.scripts) {
    const count = perScript.get(path)?.count;
    if (count) for (const [s, e] of ranges) for (let i = s; i < e && i < count.length; i++) count[i] -= 1;
  }
  removable.push(row);
}
const removableKeys = new Set(removable.map(r => r.key));

const lines = [];
lines.push(`# Spec coverage: what each spec file runs that no other runs`, '');
lines.push(`Coverage data \`${dir}\`, ${specs.size} project/spec pairs with a measured page, first-party scripts only ` +
  `(${[...perScript.keys()].length} scripts). Bytes are bytes of script source that ran at least once.`, '');
lines.push(`Removable together without losing a covered byte (greedy, slowest first): ${removable.length} pairs, ` +
  `${Math.round(removable.reduce((a, r) => a + r.seconds, 0) / 60)} min of test time.`, '');
lines.push('| spec | project | tests | s | covered bytes | own bytes | own purpose | removable together | own code (top modules) |', '|---|---|---|---|---|---|---|---|---|');
for (const r of rows.sort((a, b) => a.unique - b.unique || b.seconds - a.seconds)) {
  lines.push(`| ${r.file} | ${r.project} | ${r.tests} | ${r.seconds} | ${r.covered} | ${r.unique} | ${r.purpose.join('; ') || '–'} | ` +
    `${removableKeys.has(r.key) ? 'yes' : ''} | ${r.unique ? uniqueModules(r.spec) : ''} |`);
}
writeFileSync(outFile, lines.join('\n') + '\n');
writeFileSync(outFile.replace(/\.md$/, '.json'), JSON.stringify(rows.map(({ spec, ...r }) => ({ ...r, removable: removableKeys.has(r.key) })), null, 1));
console.log(`spec coverage: ${rows.length} pairs, ${rows.filter(r => r.unique === 0).length} without own bytes, ${removable.length} removable together -> ${outFile}`);
