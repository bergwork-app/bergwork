// What scripts/test-critical.mjs runs, as data (unit-tested in test/unit/pdf-editor/critical-plan.test.mjs).
//
//   (no --set)     parallel pass with --workers N, then the serial pass (timing + resource specs) with one worker: as
//                  before, only the @critical tests
//   --set parallel the part that may share the machine (the normal heavy slot): the parallel pass, then the resource
//                  specs with one worker, red tests again with a trace
//   --set timing   the time guards alone (TIMING_SPECS, every test that is not @weekly or @private-slow, so the
//                  dense plan A guard and the handoff oracle too), one worker, for `heavy --exclusive`
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SETS = ['parallel', 'timing'];
export const CRITICAL_GREP = ['--grep', '@critical', '--grep-invert', '@private-slow|@weekly'];
export const GUARD_GREP = ['--grep-invert', '@private-slow|@weekly'];
const MAX_RERUN = 10;

export function parseCriticalArgs(argv, env = {}) {
  const dashdash = argv.indexOf('--');
  const own = dashdash >= 0 ? argv.slice(0, dashdash) : argv;
  const passThrough = dashdash >= 0 ? argv.slice(dashdash + 1) : [];
  const value = flag => {
    const at = own.indexOf(flag);
    if (at < 0) return undefined;
    if (at + 1 >= own.length || own[at + 1].startsWith('--')) throw new Error(`${flag} needs a value`);
    return own[at + 1];
  };
  const set = value('--set');
  if (set !== undefined && !SETS.includes(set)) throw new Error(`--set must be ${SETS.join(' or ')}, not ${set}`);
  // PW_MAX_WORKERS caps it (the laptop launcher sets 1 when a run falls back to the 16 GB PC).
  const workers = String(Math.min(Number(value('--workers') ?? env.PW_WORKERS ?? '1'), Number(env.PW_MAX_WORKERS || Infinity)));
  const dir = env.FW_RESULTS_DIR ? env.FW_RESULTS_DIR.replace(/^~(?=\/|$)/, os.homedir()) : '';
  return { set, workers, rerun: !own.includes('--no-rerun'), passThrough, resultsDir: dir ? path.resolve(dir) : '' };
}

// Passes in running order. `rerunnable`: a red test of this pass runs once more with a trace and one worker, so a
// wobble shows as such and a real red keeps its trace. The time guards are not rerun: a second try would hide a miss.
export function planPasses({ set, workers }) {
  const parallel = { name: 'parallel', specSet: 'parallel', grep: CRITICAL_GREP, workers, trace: false, rerunnable: true };
  if (set === 'timing') return [{ name: 'timing', specSet: 'timing', grep: GUARD_GREP, workers: '1', rerunnable: false }];
  if (set === 'parallel') {
    // --pass-with-no-tests: no @critical test lives in a resource spec today, which Playwright reports as an error.
    return [parallel, { name: 'resource', specSet: 'resource', grep: CRITICAL_GREP, workers: '1', rerunnable: true, extra: ['--pass-with-no-tests'] }];
  }
  return [parallel, { name: 'serial', specSet: 'serial', grep: CRITICAL_GREP, workers: '1', rerunnable: false }];
}

// The Playwright command line and environment of one pass.
export function passCommand(pass, { passThrough = [], json, env = {}, output }) {
  return {
    args: ['playwright', 'test', '--project=chromium', ...pass.grep, `--workers=${pass.workers}`, ...(output ? [`--output=${output}`] : []), ...(pass.extra ?? []), ...passThrough],
    env: { ...env, PW_SPEC_SET: pass.specSet, ...(pass.trace === false ? { PW_TRACE: 'off' } : {}), PLAYWRIGHT_JSON_OUTPUT_NAME: json },
  };
}

// A rerun list in Playwright's --test-list format: "[project] › file › describe › title" (as run-weekly.mjs).
export function failures(file) {
  if (!existsSync(file)) return [];
  const out = [];
  const walk = (suite, titles) => {
    const here = suite.title && !/\.(spec|test)\.[tj]s$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
      if (test.status === 'unexpected') out.push(`[${test.projectName}] › ${spec.file ?? suite.file} › ${[...here, spec.title].join(' › ')}`);
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of JSON.parse(readFileSync(file, 'utf8')).suites ?? []) walk(suite, []);
  return out;
}

// Time guards that found the machine too full to measure (test/support/tempo.ts): neither red nor green.
export function notMeasured(file) {
  if (!existsSync(file)) return [];
  const out = [];
  const walk = (suite, titles) => {
    const here = suite.title && !/\.(spec|test)\.[tj]s$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
      const last = test.results?.at(-1);
      if (last?.status !== 'skipped') continue;
      if ([...(test.annotations ?? []), ...(last.annotations ?? [])].some(annotation => annotation.type === 'nicht-gemessen')) {
        out.push(`[${test.projectName}] › ${spec.file ?? suite.file} › ${[...here, spec.title].join(' › ')}`);
      }
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of JSON.parse(readFileSync(file, 'utf8')).suites ?? []) walk(suite, []);
  return out;
}

// Exit status once all passes ran. `results`: [{ pass, status, json }]; `again`: the rerun ({ status }) or null.
export function finalStatus(results, again) {
  const failed = results.filter(result => result.status);
  if (!failed.length) return { status: 0, wobbly: false };
  // A green rerun clears the run only if every failing pass was one whose reds were rerun: a pass that failed without
  // a red test (a crash, a missing browser) or a time guard stays a failure.
  const covered = failed.every(result => result.pass.rerunnable && failures(result.json).length > 0);
  if (again && covered && !again.status) return { status: 0, wobbly: true };
  return { status: 1, wobbly: false };
}

export const shouldRerun = (reds, rerun) => rerun && reds.length > 0 && reds.length <= MAX_RERUN;

// FW_RESULTS_DIR: keep the Playwright JSON reports of every pass (and the rerun) plus a summary line per set, e.g.
// ~/Workspace/fw-runs/results/<sha>/. The caller names the directory; passes of other sets in it stay.
export function saveResults(dir, setName, passes, summary) {
  mkdirSync(dir, { recursive: true });
  const saved = [];
  for (const pass of passes) {
    if (!pass.json || !existsSync(pass.json)) continue;
    const target = path.join(dir, `playwright-${pass.name}.json`);
    copyFileSync(pass.json, target);
    saved.push(target);
  }
  const file = path.join(dir, `critical-${setName}.summary.json`);
  writeFileSync(file, `${JSON.stringify({ ...summary, files: saved.map(f => path.basename(f)) }, null, 2)}\n`);
  return [...saved, file];
}
