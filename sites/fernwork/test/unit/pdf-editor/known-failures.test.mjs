// Known reds in Playwright runs (test/support/known-failures.mjs, test/support/playwright-test.ts, the history reporter):
// a listed red gets a short timeout, stays visible when it turns green, and "red means new" still names new reds
// (docs/testing/STRATEGY.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_RED_TIMEOUT_MS, loadKnownFailures, matchesKnown, redTimeoutMs, summarizeKnown, testNameFromTitlePath,
} from '../../support/known-failures.mjs';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const spec = name => ({ file: 'test/e2e/a.spec.ts', project: 'chromium', name });
const entries = [
  { file: 'test/e2e/a.spec.ts', name: 'group › exact red', kind: 'red', todo: 'T1', expires: '2026-12-01' },
  { file: 'test/e2e/a.spec.ts', namePrefix: 'rotate-', kind: 'red', todo: 'T2' },
  { file: 'test/e2e/a.spec.ts', name: 'group › slow red', kind: 'red', timeoutMs: 90_000, todo: 'T3' },
  { file: 'test/e2e/a.spec.ts', name: 'group › wobbler', kind: 'flaky', todo: 'T4' },
  { file: 'test/e2e/a.spec.ts', name: 'group › other project', kind: 'red', project: 'default-ux', todo: 'T5' },
  { file: 'test/unit/games/x.test.mjs', name: 'unit entry', todo: 'T6' },
];

test('an entry matches by exact name or prefix, file and project', () => {
  assert.ok(matchesKnown(entries[0], spec('group › exact red')));
  assert.ok(!matchesKnown(entries[0], spec('group › exact red too')));
  assert.ok(matchesKnown(entries[1], spec('rotate-90: drag')));
  assert.ok(!matchesKnown(entries[1], spec('not rotate-90')));
  assert.ok(!matchesKnown(entries[0], { ...spec('group › exact red'), file: 'test/e2e/b.spec.ts' }));
  assert.ok(!matchesKnown(entries[4], spec('group › other project')), 'another project');
  assert.ok(matchesKnown(entries[4], { ...spec('group › other project'), project: 'default-ux' }));
  assert.ok(!matchesKnown({ file: 'test/e2e/a.spec.ts', todo: 'x' }, spec('anything')), 'an entry without a name matches nothing');
});

test('a test is named the same in the reporter and in a worker', () => {
  assert.equal(testNameFromTitlePath(['', 'chromium', 'a.spec.ts', 'group', 'title']), 'group › title', 'TestCase.titlePath() of the reporter');
  assert.equal(testNameFromTitlePath(['a.spec.ts', 'group', 'title']), 'group › title', 'testInfo.titlePath of a worker');
  assert.equal(testNameFromTitlePath(['a.spec.ts', 'title']), 'title');
  assert.equal(testNameFromTitlePath(['', 'default-ux', 'sub/b.test.mjs', 'x › y', 'title']), 'x › y › title');
});

test('only a listed kind: red test gets a short timeout; the entry can ask for another', () => {
  assert.equal(redTimeoutMs(entries, spec('group › exact red'), {}), DEFAULT_RED_TIMEOUT_MS);
  assert.equal(redTimeoutMs(entries, spec('rotate-80: drag'), {}), DEFAULT_RED_TIMEOUT_MS);
  assert.equal(redTimeoutMs(entries, spec('group › slow red'), {}), 90_000);
  assert.equal(redTimeoutMs(entries, spec('group › wobbler'), {}), undefined, 'a quarantined wobbler runs with its own timeout');
  assert.equal(redTimeoutMs(entries, spec('group › not listed'), {}), undefined);
  assert.equal(redTimeoutMs(entries, spec('group › other project'), {}), undefined);
  assert.equal(redTimeoutMs(entries, spec('group › exact red'), { FW_KNOWN_RED_TIMEOUT_MS: '12000' }), 12_000);
  assert.equal(redTimeoutMs(entries, spec('group › slow red'), { FW_KNOWN_RED_TIMEOUT_MS: '12000' }), 90_000);
  for (const off of ['off', '0']) assert.equal(redTimeoutMs(entries, spec('group › exact red'), { FW_KNOWN_RED_TIMEOUT_MS: off }), undefined);
});

test('red means new: new reds are named, known reds and expired entries too', () => {
  const results = [
    { ...spec('group › exact red'), outcome: 'red' },
    { ...spec('rotate-90: drag'), outcome: 'red' },
    { ...spec('group › brand new'), outcome: 'red' },
    { ...spec('group › fine'), outcome: 'passed' },
    { ...spec('group › wobbler'), outcome: 'skipped' },
  ];
  const summary = summarizeKnown(entries, results, '2026-12-02');
  assert.deepEqual(summary.fresh.map(test => test.name), ['group › brand new']);
  assert.deepEqual(summary.known.map(test => test.name), ['group › exact red', 'rotate-90: drag']);
  assert.deepEqual(summary.expired.map(entry => entry.todo), ['T1'], 'past its date and still red');
  assert.deepEqual(summarizeKnown(entries, results, '2026-11-14').expired, []);
  assert.deepEqual(summary.greenAgain, []);
});

test('a listed red that turns green is still reported, a quarantined wobbler is not', () => {
  const summary = summarizeKnown(entries, [
    { ...spec('group › exact red'), outcome: 'passed' },
    { ...spec('rotate-80: drag'), outcome: 'passed' },
    { ...spec('rotate-90: drag'), outcome: 'red' },
    { ...spec('group › wobbler'), outcome: 'passed' },
    { ...spec('group › not listed'), outcome: 'passed' },
  ], '2026-11-14');
  assert.deepEqual(summary.greenAgain.map(item => [item.result.name, item.entry.todo]), [['group › exact red', 'T1'], ['rotate-80: drag', 'T2']]);
  assert.deepEqual(summary.fresh, []);
  assert.deepEqual(summary.known.map(test => test.name), ['rotate-90: drag']);
});

test('the list is read from FW_KNOWN_FAILURES_FILE or test/known-failures.json; a missing file is an empty list', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fw-known-'));
  try {
    writeFileSync(path.join(dir, 'k.json'), JSON.stringify({ failures: [{ file: 'f', name: 'n' }] }));
    assert.deepEqual(loadKnownFailures(dir, { FW_KNOWN_FAILURES_FILE: 'k.json' }), [{ file: 'f', name: 'n' }]);
    assert.deepEqual(loadKnownFailures(dir, {}), []);
    assert.ok(loadKnownFailures(site, {}).length > 0, 'the real list');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('known-failures.json: a timeoutMs is a number between 1 s and 4 min', () => {
  for (const entry of loadKnownFailures(site, {}).filter(entry => 'timeoutMs' in entry)) {
    assert.ok(entry.kind === 'red' && Number.isInteger(entry.timeoutMs) && entry.timeoutMs >= 1000 && entry.timeoutMs <= 240_000,
      `${entry.file} › ${entry.name ?? entry.namePrefix}: timeoutMs only on kind red, 1000..240000`);
  }
});

// The whole chain in a real Playwright run without a browser or web server: tsconfig maps "@playwright/test" to
// test/support/playwright-test.ts, its automatic fixture shortens the timeout of the probe's listed reds although their
// bodies ask for 150 s (test/known-red-probe/known-red-timeout.spec.ts).
const playwright = path.join(site, '..', '..', 'node_modules', '.bin', 'playwright');
test('Playwright: a listed red test ends at its short timeout, every other test keeps its own', { skip: !existsSync(playwright) && 'no Playwright install' }, () => {
  const run = spawnSync(playwright, ['test', '-c', 'playwright.known-red-probe.config.ts', '--reporter=json'], {
    cwd: site, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FW_TEST_HISTORY: 'off', PW_REPORTER: 'json', FORCE_COLOR: '0' },
  });
  let json;
  try { json = JSON.parse(run.stdout); } catch { assert.fail(`no JSON report (exit ${run.status}):\n${run.stdout.slice(0, 800)}\n${run.stderr.slice(0, 800)}`); }
  const results = new Map();
  const walk = suite => {
    for (const item of suite.specs ?? []) results.set(item.title, item.tests[0].results[0]);
    for (const child of suite.suites ?? []) walk(child);
  };
  json.suites.forEach(walk);
  assert.equal(results.size, 5, JSON.stringify([...results.keys()]));
  const status = title => results.get(title).status;
  for (const title of ['red with an own timeout stays at the entry\'s timeout', 'red by prefix: the default of the fixture', 'flaky keeps the timeout of the test', 'a test that is not listed sets its own timeout']) {
    assert.equal(status(title), 'passed', `${title}: ${JSON.stringify(results.get(title).error ?? '')}`);
  }
  const hanging = results.get('a red test that hangs ends at its short timeout');
  assert.equal(hanging.status, 'timedOut');
  // The runner names the limit that ended the test; how long the cut took on a full machine says nothing.
  assert.match(hanging.error?.message ?? '', /Test timeout of 1500ms exceeded/u, 'cut at the entry\'s limit, not at the 60 s the body asks for');
  assert.ok(readFileSync(path.join(site, 'test', 'support', 'playwright-test.ts'), 'utf8').includes("from 'playwright/test'"), 'the wrapper imports the real package');
});
