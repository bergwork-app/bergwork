// Reading the test history (docs/testing/STRATEGY.md): the JSONL files test/reporters/history.ts writes. Used by
// scripts/test-history.mjs and scripts/test-affected.mjs (spec durations for its time budget).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const historyDir = () => process.env.FW_TEST_HISTORY_DIR || join(homedir(), 'Workspace', 'fw-test-history');

/** All runs (header + results) newer than `days`. */
export function loadRuns(days = 3650, dir = historyDir()) {
  const since = Date.now() - days * 86400_000;
  const runs = [];
  const root = join(dir, 'runs');
  if (!existsSync(root)) return runs;
  for (const month of readdirSync(root).sort()) {
    for (const name of readdirSync(join(root, month)).filter(n => n.endsWith('.jsonl')).sort()) {
      let run = null;
      for (const line of readFileSync(join(root, month, name), 'utf8').split('\n')) {
        if (!line) continue;
        let record;
        try { record = JSON.parse(line); } catch { continue; }
        if (record.type === 'run') run = { ...record, results: [], file: name };
        else if (record.type === 'test' && run) run.results.push(record);
        else if (record.type === 'end' && run) run.end = record;
      }
      if (run && Date.parse(run.startedAt) >= since) runs.push(run);
    }
  }
  return runs;
}

/** "file\0name" -> milliseconds: the median duration of each chromium test. */
export function testDurations(runs) {
  const perTest = new Map();
  for (const run of runs.filter(run => run.kind !== 'coverage')) for (const r of run.results) {
    if (r.project !== 'chromium' || r.status === 'skipped') continue;
    const key = `${r.file}\u0000${r.name}`;
    if (!perTest.has(key)) perTest.set(key, []);
    perTest.get(key).push(r.ms);
  }
  return new Map([...perTest].map(([key, values]) => [key, values.sort((a, b) => a - b)[values.length >> 1]]));
}

/** Spec file -> milliseconds: the sum over its chromium tests of each test's median duration. */
export function specDurations(runs) {
  const out = new Map();
  for (const [key, ms] of testDurations(runs)) {
    const file = key.slice(0, key.indexOf('\u0000'));
    out.set(file, (out.get(file) ?? 0) + ms);
  }
  return out;
}
