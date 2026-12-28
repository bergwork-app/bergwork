// scripts/test-critical.mjs: the two parts of the final check (--set parallel, --set timing), the results directory and
// when a green rerun clears a run (test/support/critical-plan.mjs, docs/testing/STRATEGY.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CRITICAL_GREP, GUARD_GREP, failures, finalStatus, parseCriticalArgs, passCommand, planPasses, saveResults, shouldRerun,
} from '../../support/critical-plan.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'fw-critical-plan-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

// A Playwright JSON report: file suite > describe > spec, with the status of its test ("expected", "unexpected", …).
const report = (...tests) => ({
  suites: [{ title: 'a.spec.ts', file: 'a.spec.ts', suites: [{ title: 'group', specs: tests.map(([title, status]) => ({
    title, file: 'a.spec.ts', tests: [{ projectName: 'chromium', status }],
  })) }] }],
});
const write = (name, json) => { const file = path.join(tmp, name); writeFileSync(file, JSON.stringify(json)); return file; };

test('arguments: --set, workers and the results directory', () => {
  assert.deepEqual(parseCriticalArgs([], {}), { set: undefined, workers: '1', rerun: true, passThrough: [], resultsDir: '' });
  const options = parseCriticalArgs(['--set', 'timing', '--workers', '4', '--no-rerun', '--', '--reporter=line'],
    { FW_RESULTS_DIR: '~/Workspace/fw-runs/results/abc' });
  assert.equal(options.set, 'timing');
  assert.equal(options.workers, '4');
  assert.equal(options.rerun, false);
  assert.deepEqual(options.passThrough, ['--reporter=line']);
  assert.equal(options.resultsDir, path.join(os.homedir(), 'Workspace/fw-runs/results/abc'));
  assert.equal(parseCriticalArgs(['--workers', '4'], { PW_MAX_WORKERS: '1' }).workers, '1', 'the laptop launcher caps the workers');
  assert.equal(parseCriticalArgs([], { PW_WORKERS: '3' }).workers, '3');
  assert.throws(() => parseCriticalArgs(['--set', 'serial'], {}), /--set must be parallel or timing, not serial/);
  assert.throws(() => parseCriticalArgs(['--set'], {}), /--set needs a value/);
  // After `--` everything belongs to Playwright, even a flag of the same name.
  assert.equal(parseCriticalArgs(['--', '--set', 'x'], {}).set, undefined);
});

test('without --set both passes run as before, only the @critical tests', () => {
  const passes = planPasses({ set: undefined, workers: '4' });
  assert.deepEqual(passes.map(pass => [pass.name, pass.specSet, pass.workers]), [['parallel', 'parallel', '4'], ['serial', 'serial', '1']]);
  for (const pass of passes) assert.deepEqual(pass.grep, CRITICAL_GREP);
  assert.equal(passes[0].trace, false, 'no trace in the first pass');
});

test('--set parallel: the part that may share the machine, resource specs with one worker', () => {
  const passes = planPasses({ set: 'parallel', workers: '3' });
  assert.deepEqual(passes.map(pass => [pass.name, pass.specSet, pass.workers]), [['parallel', 'parallel', '3'], ['resource', 'resource', '1']]);
  assert.ok(passes[1].extra.includes('--pass-with-no-tests'), 'no @critical test in a resource spec is not an error');
  assert.ok(passes.every(pass => pass.rerunnable));
});

test('--set timing: only the time guards, whatever their tag, one worker, no rerun', () => {
  const passes = planPasses({ set: 'timing', workers: '4' });
  assert.equal(passes.length, 1);
  assert.deepEqual([passes[0].name, passes[0].specSet, passes[0].workers, passes[0].rerunnable], ['timing', 'timing', '1', false]);
  assert.deepEqual(passes[0].grep, GUARD_GREP);
  assert.ok(!passes[0].grep.includes('@critical'), 'the dense plan A guard and the handoff oracle are not @critical');
  assert.ok(passes[0].grep.join(' ').includes('@private-slow|@weekly'), 'what the weekly run covers stays out');
});

test('a pass becomes a Playwright command line with its spec set and JSON report', () => {
  const [parallel, serial] = planPasses({ set: undefined, workers: '4' });
  const first = passCommand(parallel, { passThrough: ['--reporter=line'], json: '/x/parallel.json', env: { A: '1' } });
  assert.deepEqual(first.args.slice(0, 3), ['playwright', 'test', '--project=chromium']);
  assert.ok(first.args.includes('--workers=4') && first.args.includes('--reporter=line'));
  assert.deepEqual([first.env.PW_SPEC_SET, first.env.PW_TRACE, first.env.A, first.env.PLAYWRIGHT_JSON_OUTPUT_NAME], ['parallel', 'off', '1', '/x/parallel.json']);
  const second = passCommand(serial, { json: '/x/serial.json' });
  assert.deepEqual([second.env.PW_SPEC_SET, second.env.PW_TRACE], ['serial', undefined]);
});

test('failures() lists the unexpected tests in the --test-list format', () => {
  const file = write('failures.json', report(['red one', 'unexpected'], ['green', 'expected'], ['skipped', 'skipped'], ['red two', 'unexpected']));
  assert.deepEqual(failures(file), ['[chromium] › a.spec.ts › group › red one', '[chromium] › a.spec.ts › group › red two']);
  assert.deepEqual(failures(path.join(tmp, 'missing.json')), [], 'a pass that wrote no report has no reds');
});

test('a green rerun clears reds of the rerunnable passes, never a time guard or a crash', () => {
  const red = write('red.json', report(['t', 'unexpected']));
  const none = write('none.json', report(['t', 'expected']));
  const [parallel, serial] = planPasses({ set: undefined, workers: '4' });
  const [timing] = planPasses({ set: 'timing', workers: '1' });
  assert.deepEqual(finalStatus([{ pass: parallel, status: 0, json: none }, { pass: serial, status: 0, json: none }], null), { status: 0, wobbly: false });
  assert.deepEqual(finalStatus([{ pass: parallel, status: 1, json: red }, { pass: serial, status: 0, json: none }], { status: 0 }), { status: 0, wobbly: true });
  assert.equal(finalStatus([{ pass: parallel, status: 1, json: red }, { pass: serial, status: 0, json: none }], { status: 1 }).status, 1, 'red again');
  assert.equal(finalStatus([{ pass: parallel, status: 1, json: red }, { pass: serial, status: 0, json: none }], null).status, 1, 'too many reds: no rerun');
  assert.equal(finalStatus([{ pass: parallel, status: 1, json: red }, { pass: serial, status: 1, json: red }], { status: 0 }).status, 1, 'the serial pass has no rerun');
  assert.equal(finalStatus([{ pass: parallel, status: 1, json: none }], { status: 0 }).status, 1, 'failed without a red test: a crash');
  assert.equal(finalStatus([{ pass: timing, status: 1, json: red }], null).status, 1, 'a missed time guard stays red');
  const [, resource] = planPasses({ set: 'parallel', workers: '4' });
  assert.equal(finalStatus([{ pass: parallel, status: 0, json: none }, { pass: resource, status: 1, json: red }], { status: 0 }).wobbly, true, 'a red resource spec is rerun too');
});

test('a rerun needs reds, and not more than ten', () => {
  assert.equal(shouldRerun([], true), false);
  assert.equal(shouldRerun(['a'], false), false);
  assert.equal(shouldRerun(Array(10).fill('a'), true), true);
  assert.equal(shouldRerun(Array(11).fill('a'), true), false);
});

test('FW_RESULTS_DIR keeps the JSON reports of every pass and a summary', () => {
  const dir = path.join(tmp, 'results', 'abc123');
  const parallel = write('p.json', report(['t', 'expected']));
  const saved = saveResults(dir, 'parallel', [
    { name: 'parallel', json: parallel }, { name: 'rerun', json: parallel }, { name: 'resource', json: path.join(tmp, 'never-written.json') },
  ], { set: 'parallel', status: 0 });
  assert.deepEqual(saved.map(file => path.basename(file)), ['playwright-parallel.json', 'playwright-rerun.json', 'critical-parallel.summary.json']);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'playwright-rerun.json'), 'utf8')), report(['t', 'expected']));
  const summary = JSON.parse(readFileSync(path.join(dir, 'critical-parallel.summary.json'), 'utf8'));
  assert.deepEqual([summary.set, summary.status, summary.files], ['parallel', 0, ['playwright-parallel.json', 'playwright-rerun.json']]);
  // The timing part of the same sha goes next to it.
  saveResults(dir, 'timing', [{ name: 'timing', json: parallel }], { set: 'timing', status: 0 });
  for (const name of ['playwright-parallel.json', 'playwright-timing.json', 'critical-parallel.summary.json', 'critical-timing.summary.json']) {
    assert.ok(existsSync(path.join(dir, name)), name);
  }
});
