// test/known-failures.json for Playwright (docs/testing/STRATEGY.md, "Rot heißt neu"), shared by the reporter
// (test/reporters/history.ts: which reds are new, which listed tests are green again) and the fixture of
// test/support/playwright-test.ts (a listed red test gets a short timeout). Unit-tested in
// test/unit/pdf-editor/known-failures.test.mjs.
import { readFileSync } from 'node:fs';
import path from 'node:path';

// A known red that fails by timeout used to hold a worker for its own test.setTimeout (60-250 s). Every listed red that
// ever turned green on the history was done within 16 s, so 30 s still lets it pass when it is fixed; an entry names
// a different `timeoutMs` when its test needs longer green. FW_KNOWN_RED_TIMEOUT_MS=<ms> changes the default, `off` or
// `0` switches the short timeout off (a run that wants the known reds with their real timeout).
export const DEFAULT_RED_TIMEOUT_MS = 30_000;

export function loadKnownFailures(site, env = process.env) {
  const file = env.FW_KNOWN_FAILURES_FILE ? path.resolve(site, env.FW_KNOWN_FAILURES_FILE) : path.join(site, 'test', 'known-failures.json');
  try { return JSON.parse(readFileSync(file, 'utf8')).failures ?? []; } catch { return []; }
}

// "describe › title" of a test from its title path. The reporter's TestCase has ['', project, file, ...describes, title],
// a worker's testInfo.titlePath only [file, ...describes, title]: the names follow the file's title in both.
export function testNameFromTitlePath(titlePath) {
  const at = titlePath.findIndex(part => /\.(spec|test)\.[cm]?[tj]sx?$/.test(part));
  return titlePath.slice(at + 1).join(' › ');
}

// `test`: { file: 'test/e2e/<name>.spec.ts', name: 'describe › title', project }
export const matchesKnown = (entry, test) => test.file === entry.file && (!entry.project || entry.project === test.project)
  && (entry.name ? entry.name === test.name : test.name.startsWith(entry.namePrefix ?? '\u0000'));

// The timeout in ms for a listed `kind: red` test, undefined for every other test.
export function redTimeoutMs(entries, test, env = process.env) {
  const setting = env.FW_KNOWN_RED_TIMEOUT_MS;
  if (setting === 'off' || setting === '0') return undefined;
  const entry = entries.find(candidate => candidate.kind === 'red' && matchesKnown(candidate, test));
  if (!entry) return undefined;
  if (Number(entry.timeoutMs) > 0) return Number(entry.timeoutMs);
  return Number(setting) > 0 ? Number(setting) : DEFAULT_RED_TIMEOUT_MS;
}

// What the end of a run says. `results`: final result per test { file, name, project, outcome: 'red' | 'passed' | 'skipped' }.
// fresh: red and not listed. known: red and listed. expired: listed entries past `expires` that are still red.
// greenAgain: a test of a `kind: red` entry that passed: the entry (or the part of its prefix) can go, a listed red
// that turned green must not stay quiet.
export function summarizeKnown(entries, results, today) {
  const red = results.filter(result => result.outcome === 'red');
  const known = red.filter(result => entries.some(entry => matchesKnown(entry, result)));
  const fresh = red.filter(result => !known.includes(result));
  const expired = entries.filter(entry => entry.expires && entry.expires < today && red.some(result => matchesKnown(entry, result)));
  const greenAgain = [];
  for (const result of results.filter(candidate => candidate.outcome === 'passed')) {
    const entry = entries.find(candidate => candidate.kind === 'red' && matchesKnown(candidate, result));
    if (entry) greenAgain.push({ entry, result });
  }
  return { fresh, known, expired, greenAgain };
}
