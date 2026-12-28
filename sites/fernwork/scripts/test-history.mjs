#!/usr/bin/env node
/**
 * The test history (docs/testing/STRATEGY.md): reads the JSONL files test/reporters/history.ts writes to
 * ~/Workspace/fw-test-history/runs/ (FW_TEST_HISTORY_DIR) and answers the questions the tiers need.
 *
 *   node scripts/test-history.mjs summary [--days 28]          runs per machine and kind, slowest and reddest specs
 *   node scripts/test-history.mjs flaky [--days 28] [--min 2]   tests that flipped red/green on one commit: quarantine
 *   node scripts/test-history.mjs demote [--weeks 4]            slow tests never red for weeks: candidates for @weekly
 *   node scripts/test-history.mjs test <file[:line]|title>      every result of one test
 *   node scripts/test-history.mjs import <playwright.json> --kind weekly --host <name> --commit <sha> [--date <iso>]
 *       turns an older Playwright JSON report into a history file (the full runs before the history existed)
 * --json prints machine-readable output.
 */
import '../test/support/not-a-test.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { historyDir, loadRuns } from '../test/impact/history-lib.mjs';

const args = process.argv.slice(2);
const command = args[0] ?? 'summary';
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const asJson = args.includes('--json');
const dir = historyDir();

const key = r => `${r.file} › ${r.name} [${r.project}]`;
const median = values => { const s = [...values].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const final = run => {
  // The last attempt of each test in a run (retries).
  const out = new Map();
  for (const r of run.results) out.set(key(r), r);
  return [...out.values()].filter(r => r.status !== 'skipped');
};

// Coverage runs (instrumented, every spec with several workers) say nothing about wobbles or durations.
function perTest(runs) {
  const tests = new Map();
  for (const run of runs.filter(run => run.kind !== 'coverage')) for (const r of final(run)) {
    const k = key(r);
    const t = tests.get(k) ?? { key: k, file: r.file, name: r.name, project: r.project, results: [] };
    t.results.push({ ok: r.ok, ms: r.ms, commit: run.commit, at: run.startedAt, host: run.host, kind: run.kind, dirty: run.dirty, branch: run.branch, error: r.error });
    tests.set(k, t);
  }
  return [...tests.values()];
}

/** Flips: on the same commit (and a clean tree) the test was both red and green. */
function flips(test) {
  const byCommit = new Map();
  for (const r of test.results) {
    if (r.dirty) continue;
    const s = byCommit.get(r.commit) ?? new Set();
    s.add(r.ok);
    byCommit.set(r.commit, s);
  }
  return [...byCommit.values()].filter(s => s.size === 2).length;
}

const print = (rows, columns) => {
  if (asJson) { console.log(JSON.stringify(rows, null, 1)); return; }
  for (const row of rows) console.log(columns.map(([name, width]) => String(row[name] ?? '').padEnd(width).slice(0, Math.max(width, 0) || undefined)).join(' '));
};

if (command === 'summary') {
  const runs = loadRuns(Number(option('--days', 28)));
  const byKind = new Map();
  for (const run of runs) {
    const k = `${run.host} ${run.kind}`;
    const v = byKind.get(k) ?? { runs: 0, tests: 0, red: 0, minutes: 0 };
    v.runs++; v.tests += final(run).length; v.red += final(run).filter(r => !r.ok).length; v.minutes += (run.end?.ms ?? 0) / 60000;
    byKind.set(k, v);
  }
  console.log(`${runs.length} runs in ${dir}`);
  for (const [k, v] of byKind) console.log(`  ${k.padEnd(36)} ${String(v.runs).padStart(4)} runs ${String(v.tests).padStart(6)} results ${String(v.red).padStart(5)} red ${v.minutes.toFixed(0).padStart(5)} min`);
  const tests = perTest(runs);
  const specs = new Map();
  for (const t of tests) {
    const s = specs.get(t.file) ?? { file: t.file, ms: 0, runs: 0, red: 0, tests: 0 };
    s.tests++; s.ms += median(t.results.map(r => r.ms)); s.red += t.results.filter(r => !r.ok).length; s.runs = Math.max(s.runs, t.results.length);
    specs.set(t.file, s);
  }
  console.log('\nslowest spec files (median per test, summed):');
  print([...specs.values()].sort((a, b) => b.ms - a.ms).slice(0, 20).map(s => ({ ...s, min: (s.ms / 60000).toFixed(1) })),
    [['min', 6], ['tests', 5], ['red', 5], ['file', 60]]);
  const open = new Map();
  for (const run of runs) for (const r of run.results) if (r.nichtGemessen !== undefined) open.set(key(r), (open.get(key(r)) ?? 0) + 1);
  if (open.size) {
    console.log('\nnot measured, the machine was too full (neither red nor green):');
    print([...open].map(([name, times]) => ({ key: name, times })).sort((a, b) => b.times - a.times).slice(0, 25), [['times', 5], ['key', 110]]);
  }
  console.log('\nmost often red tests:');
  print(tests.map(t => ({ key: t.key, red: t.results.filter(r => !r.ok).length, of: t.results.length, flips: flips(t) }))
    .filter(t => t.red).sort((a, b) => b.red - a.red).slice(0, 25), [['red', 4], ['of', 4], ['flips', 6], ['key', 110]]);
} else if (command === 'flaky') {
  const min = Number(option('--min', 2));
  const rows = perTest(loadRuns(Number(option('--days', 28)))).map(t => ({ key: t.key, flips: flips(t), red: t.results.filter(r => !r.ok).length, of: t.results.length }))
    .filter(t => t.flips >= min).sort((a, b) => b.flips - a.flips);
  if (!asJson) console.log(`tests that were red and green on the same commit at least ${min}× (quarantine: test/known-failures.json, kind "flaky", with TODO and expiry):`);
  print(rows, [['flips', 6], ['red', 4], ['of', 4], ['key', 110]]);
} else if (command === 'demote') {
  const weeks = Number(option('--weeks', 4));
  const runs = loadRuns(weeks * 7);
  const spanDays = runs.length ? (Date.now() - Math.min(...runs.map(r => Date.parse(r.startedAt)))) / 86400_000 : 0;
  if (spanDays < weeks * 7 * 0.75 && !asJson) console.log(`note: the history covers only ${spanDays.toFixed(0)} of ${weeks * 7} days`);
  const rows = perTest(runs).filter(t => t.results.length >= 3 && t.results.every(r => r.ok))
    .map(t => ({ key: t.key, runs: t.results.length, s: (median(t.results.map(r => r.ms)) / 1000).toFixed(1) }))
    .filter(t => Number(t.s) >= Number(option('--min-seconds', 20))).sort((a, b) => b.s - a.s);
  if (!asJson) console.log(`green in every run for ${weeks} weeks and slower than ${option('--min-seconds', 20)} s: candidates for @weekly (decide in test/tiers.json, never for an escape's test)`);
  print(rows, [['s', 7], ['runs', 5], ['key', 110]]);
} else if (command === 'test') {
  const needle = args[1] ?? '';
  for (const t of perTest(loadRuns()).filter(t => t.key.includes(needle))) {
    console.log(t.key);
    for (const r of t.results) console.log(`  ${r.at.slice(0, 16)} ${r.ok ? 'green' : 'RED  '} ${String(Math.round(r.ms / 1000)).padStart(4)} s ${r.host} ${r.kind} ${r.commit.slice(0, 8)}${r.dirty ? '+' : ''} ${r.error ?? ''}`.slice(0, 200));
  }
} else if (command === 'import') {
  const file = args[1];
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const at = option('--date', report.stats?.startTime ?? new Date().toISOString());
  const host = option('--host', 'unknown');
  const run = `${at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${host}-import`;
  const lines = [{ type: 'run', run, startedAt: at, host, commit: option('--commit', ''), branch: option('--branch', ''), dirty: false,
    worktree: '', agent: option('--agent', 'import'), kind: option('--kind', 'weekly'), workers: report.config?.workers, imported: file }];
  const counts = {};
  const walk = (suite, titles) => {
    const here = suite.title && !/\.(spec|test)\.[tj]s$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) for (const result of test.results ?? []) {
      counts[result.status] = (counts[result.status] ?? 0) + 1;
      const error = (result.errors?.[0]?.message ?? result.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').map(l => l.trim()).find(Boolean);
      lines.push({ type: 'test', run, file: spec.file ?? suite.file, line: spec.line, name: [...here, spec.title].join(' › '), project: test.projectName,
        status: result.status, expected: test.expectedStatus, ok: result.status === test.expectedStatus || result.status === 'skipped',
        retry: result.retry ?? 0, ms: result.duration ?? 0, tags: spec.tags?.map(t => `@${t}`) ?? [], ...(error ? { error: error.slice(0, 200) } : {}) });
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  lines.push({ type: 'end', run, status: 'imported', ms: report.stats?.duration ?? 0, counts });
  const month = join(dir, 'runs', at.slice(0, 7));
  mkdirSync(month, { recursive: true });
  const out = join(month, `${run}-${(file.split('/').pop() ?? 'report').replace(/\.json$/, '')}.jsonl`);
  writeFileSync(out, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  console.log(`imported ${lines.length - 2} results -> ${out}`);
} else {
  console.error('usage: test-history.mjs summary|flaky|demote|test|import');
  process.exit(2);
}
