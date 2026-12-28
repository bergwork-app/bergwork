// Test-suite tooling (interne Notiz test-suite-speed): the pairwise generator behind matrix specs,
// the coverage byte ranges behind the duplicate-spec list, and the parallel/serial split of the full run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pairwise, missingPairs } from '../../e2e/support/pairwise.ts';
import { coveredRanges, union } from '../../coverage/ranges.ts';
import { RESOURCE, RESOURCE_SPECS, SERIAL_SPECS, specSetIgnore, TIMING, TIMING_SPECS } from '../../support/spec-sets.mjs';

const site = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('pairwise covers every pair of values with fewer cases than the full product', () => {
  const factors = {
    doc: ['text-basic', 'word-8p', 'skia-33p', 'sichtlinien'],
    op: ['move', 'blank', 'append-pdf', 'append-image', 'duplicate', 'delete', 'rotate'],
    order: ['edit-first', 'op-first'],
  };
  const cases = pairwise(factors);
  assert.deepEqual(missingPairs(factors, cases), []);
  assert.equal(cases.length, 28, 'doc x op is the largest pair set (4 x 7), and order fits into it');
  assert.deepEqual(pairwise(factors), cases, 'deterministic');
  const wide = { a: [1, 2, 3], b: [1, 2, 3], c: [1, 2, 3], d: [1, 2, 3], e: [true, false] };
  const wideCases = pairwise(wide);
  assert.deepEqual(missingPairs(wide, wideCases), []);
  assert.ok(wideCases.length <= 15, `${wideCases.length} cases instead of 162`);
  assert.equal(pairwise({ a: [1, 2], b: ['x', 'y', 'z'] }).length, 6, 'two factors: the full product');
  assert.ok(missingPairs(factors, cases.slice(1)).length > 0, 'dropping a case leaves a pair uncovered');
});

test('coverage ranges take the innermost V8 block count', () => {
  // function 0..100 ran; its block 20..40 did not; a nested block 25..30 inside it did (a loop body seen elsewhere).
  const entry = { url: 'x', functions: [
    { functionName: 'f', ranges: [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 20, endOffset: 40, count: 0 },
      { startOffset: 25, endOffset: 30, count: 2 }] },
    { functionName: 'g', ranges: [{ startOffset: 120, endOffset: 150, count: 0 }] },
  ] };
  assert.deepEqual(coveredRanges(entry), [[0, 20], [25, 30], [40, 100]]);
  assert.deepEqual(union([[0, 10], [20, 30]], [[5, 22], [40, 41]]), [[0, 30], [40, 41]]);
});

test('the full run splits the specs into a parallel and a serial set that together hold every spec', async () => {
  const config = readFileSync(join(site, 'playwright.config.ts'), 'utf8');
  assert.match(config, /from '\.\/test\/support\/spec-sets\.mjs'/, 'playwright.config.ts takes the sets from test/support/spec-sets.mjs');
  const specs = readdirSync(join(site, 'test', 'e2e')).filter(n => n.endsWith('.spec.ts')).map(n => n.replace(/\.spec\.ts$/, ''));
  for (const name of SERIAL_SPECS) assert.ok(specs.includes(name), `SERIAL_SPECS names ${name}.spec.ts, which does not exist`);
  // Specs that assert a time budget belong in the serial set: with four workers their numbers mean nothing.
  for (const name of specs.filter(n => /time-budgets|-latency$|-performance$/.test(n))) {
    assert.ok(SERIAL_SPECS.includes(name), `${name}.spec.ts measures time: add it to TIMING_SPECS`);
  }
});

test('serial specs are either time guards (exclusive) or resource specs, each with its reason', () => {
  assert.deepEqual(TIMING_SPECS.filter(name => RESOURCE_SPECS.includes(name)), [], 'a spec is in one set only');
  assert.deepEqual(SERIAL_SPECS, [...TIMING_SPECS, ...RESOURCE_SPECS]);
  for (const [name, why] of Object.entries({ ...TIMING, ...RESOURCE })) assert.ok(why.length > 20, `${name}: say why it runs alone`);
  // The guards the final check must keep exclusive: the dense plan A guard, the handoff oracle (CPU x4, milliseconds) and the budgets.
  for (const name of ['pdf-dirty-commit-tiles', 'pdf-hold-handoff', 'pdf-time-budgets']) assert.ok(TIMING_SPECS.includes(name), `${name} is a time guard`);
  const asserted = name => readFileSync(join(site, 'test', 'e2e', `${name}.spec.ts`), 'utf8');
  // A TIMING spec asserts milliseconds against a limit; a spec that does not belongs in RESOURCE (or has to say so here).
  for (const name of TIMING_SPECS) {
    assert.match(asserted(name), /(budget|Budget|BUDGET|[a-z]Ms\b|_MS\b|[Ll]atency|SLACK)/, `${name}.spec.ts asserts no time budget: RESOURCE_SPECS?`);
  }
});

// A fixed limit in milliseconds means nothing on a machine that is full (docs/testing/STRATEGY.md, "Tempo-Tests").
test('a time limit in a spec measures the machine as well: tempo.start() and unter(), never expect(ms).toBeLess…', () => {
  const dir = join(site, 'test', 'e2e');
  const direct = /expect(?:\.soft)?\((?=[^\n]*(?:Ms\b|\bms\b|\belapsed\b|\bseconds\b|\b[lL]atenc))[^\n]*\)\.toBeLess\w*\(/;
  const found = readdirSync(dir).filter(name => name.endsWith('.spec.ts')).flatMap(name =>
    readFileSync(join(dir, name), 'utf8').split('\n').flatMap((line, at) => direct.test(line) ? [`${name}:${at + 1} ${line.trim().slice(0, 120)}`] : []));
  assert.deepEqual(found, []);
  for (const name of TIMING_SPECS) {
    assert.match(readFileSync(join(dir, `${name}.spec.ts`), 'utf8'), /tempo\.start\(\)/, `${name}.spec.ts is a time guard without tempo.start()`);
  }
});

// Four unit tests with a fixed "within 200 ms" turned the pre-push red on a full machine in December 2026.
const unitTimeLimits = source => [
  [/Promise\.race\(\[[^\n]*setTimeout/g, () => true],
  [/\btimeout:\s*([\d_]+)/g, ms => ms < 60_000],
  [/Date\.now\(\)\s*\+\s*([\d_]+)/g, ms => ms < 60_000],
  // A limit on a measured time is fine for the test's own computing time: uhr() of packages/test-tempo.
  [/\b(?:elapsed|took|\w*(?:[eE]lapsed|[dD]uration|[a-z]Ms))\s*<=?\s*([\d_]+)/g, ms => !source.includes('uhr()') && ms < 60_000],
].flatMap(([pattern, bad]) => [...source.matchAll(pattern)].filter(match => bad(Number((match[1] ?? '').replaceAll('_', ''))))
  .map(match => `${source.slice(0, match.index).split('\n').length} ${match[0]}`));

test('a unit test has no short time limit: it counts, sets the clock or waits for a state (test/support/turns.mjs)', () => {
  const dir = join(site, 'test', 'unit');
  const found = readdirSync(dir, { recursive: true }).map(String).filter(name => /\.test\.m?js$/.test(name) && !name.endsWith('test-suite-tooling.test.mjs'))
    .flatMap(name => unitTimeLimits(readFileSync(join(dir, name), 'utf8')).map(hit => `${name}:${hit}`));
  assert.deepEqual(found, []);
  for (const old of ['await Promise.race([job, new Promise(done => setTimeout(done, 200))])', "test('x', { timeout: 5_000 }, run)",
    'deadlineAt: Date.now() + 5_000', 'assert.ok(elapsedMs < 2000)', 'hanging.duration < 5000']) {
    assert.equal(unitTimeLimits(old).length, 1, old);
  }
});

test('every spec set of the config ignores exactly the other specs', () => {
  const spec = name => `/x/test/e2e/${name}.spec.ts`;
  const kept = set => {
    const ignore = specSetIgnore(set);
    return ['pdf-time-budgets', 'pdf-tile-flicker', 'pdf-links'].filter(name => !ignore?.test(spec(name)));
  };
  assert.deepEqual(kept('all'), ['pdf-time-budgets', 'pdf-tile-flicker', 'pdf-links']);
  assert.deepEqual(kept('parallel'), ['pdf-links']);
  assert.deepEqual(kept('serial'), ['pdf-time-budgets', 'pdf-tile-flicker']);
  assert.deepEqual(kept('timing'), ['pdf-time-budgets']);
  assert.deepEqual(kept('resource'), ['pdf-tile-flicker']);
  assert.throws(() => specSetIgnore('nope'), /PW_SPEC_SET must be/);
});
