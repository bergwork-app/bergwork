#!/usr/bin/env node
/**
 * Tier 1, the critical set (docs/testing/STRATEGY.md): every test tagged @critical (not @private-slow, not @weekly),
 * in two passes like the full run: everything that does not measure time with --workers N (default 1, or PW_WORKERS),
 * then the SERIAL_SPECS (test/support/spec-sets.mjs) with one worker. No trace in the first pass; red tests run once
 * more with a trace at the end (at most 10), so a wobble shows as such and a real red keeps its trace.
 *
 * The final check before a push runs the two parts apart (test/support/critical-plan.mjs):
 *   --set parallel   what may share the machine (normal `heavy` slot): the parallel pass, then the resource specs
 *   --set timing     the time guards alone (the dense plan guard, handoff oracle, time budgets: every test of
 *                    TIMING_SPECS that is not @weekly or @private-slow), no rerun: under `heavy --exclusive`, never on
 *                    the PC (docs/testing/STRATEGY.md, "Wo läuft was")
 * Without --set both parts run, as before (only the @critical tests).
 *
 *   npm run test:critical -w fernwork                         one worker (the PC)
 *   npm run test:critical -w fernwork -- --workers 4          the laptop
 *   npm run test:critical -w fernwork -- --set parallel --workers 4
 *   npm run test:critical -w fernwork -- --set timing
 *   PW_REPORTER=line npm run test:critical -w fernwork -- --workers 4
 *   FW_RESULTS_DIR=~/Workspace/fw-runs/results/<sha> npm run test:critical -w fernwork -- --set timing
 *     copies the Playwright JSON reports of every pass (and the rerun) there, plus critical-<set>.summary.json.
 */
import '../test/support/not-a-test.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  failures, finalStatus, notMeasured, parseCriticalArgs, passCommand, planPasses, saveResults, shouldRerun,
} from '../test/support/critical-plan.mjs';
import { browserForbidden } from '../test/support/rechner.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let options;
try { options = parseCriticalArgs(process.argv.slice(2), process.env); } catch (error) {
  console.error(`[critical] ${error.message}`);
  process.exit(2);
}
const { set, workers, rerun, passThrough, resultsDir } = options;
if (browserForbidden()) {
  console.error(`[critical] ${browserForbidden()} ${set === 'timing' ? 'Time guards: npm run test:nachholen -w fernwork -- --oracle --waechter (a quiet window on Oracle), or --set timing under `heavy --exclusive` on the laptop.' : 'On Oracle: run-queued.sh <sha> critical (docs/testing/ORACLE.md).'}`);
  process.exit(2);
}
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fw-critical-'));
const env = { ...process.env, FW_TEST_KIND: process.env.FW_TEST_KIND ?? (set === 'timing' ? 'critical-timing' : 'critical') };

const run = (pass, extraEnv = {}) => {
  const json = path.join(tmp, `${pass.name}.json`);
  const started = Date.now();
  const command = passCommand(pass, { passThrough, json, env: { ...env, ...extraEnv }, output: resultsDir && path.join(resultsDir, `out-critical-${pass.name}`) });
  const result = spawnSync('npx', command.args, { cwd: site, stdio: 'inherit', env: command.env });
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`[critical] ${pass.name}: exit ${result.status}, ${seconds} s`);
  return { pass, status: result.status, json, seconds };
};

const started = Date.now();
const results = planPasses({ set, workers }).map(pass => run(pass));
const red = results.filter(result => result.pass.rerunnable).flatMap(result => failures(result.json));
let again = null;
if (results.some(result => result.status) && shouldRerun(red, rerun)) {
  const list = path.join(tmp, 'rerun.txt');
  writeFileSync(list, `${red.join('\n')}\n`);
  console.log(`[critical] ${red.length} red, again with a trace and one worker:`);
  // The list names the tests, so no spec set (a red of the resource pass would be ignored under "parallel").
  const pass = { name: 'rerun', specSet: 'all', grep: [], workers: '1', rerunnable: false, extra: [`--test-list=${list}`] };
  again = run(pass, { FW_TEST_KIND: `${env.FW_TEST_KIND}-rerun` });
  results.push(again);
  if (again.status) console.log(`[critical] red again: ${failures(again.json).length}`);
}
const { status, wobbly } = finalStatus(results.filter(result => result !== again), again);
if (wobbly) console.log('[critical] green on the second try: wobbly, see the test history (scripts/test-history.mjs flaky)');
const open = results.flatMap(result => notMeasured(result.json));
if (open.length) {
  console.log(`[critical] NOT MEASURED: ${open.length} time guard(s), the machine had no capacity for a verdict. This run says nothing about them; catch up in quiet: npm run test:nachholen -w fernwork (from the PC with -- --oracle)`);
  for (const name of open) console.log(`[critical]   ${name}`);
}
const total = Math.round((Date.now() - started) / 1000);
console.log(`[critical] total ${total} s, workers ${workers}${set ? `, set ${set}` : ''}, exit ${status}`);

if (resultsDir) {
  const commit = (() => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: site, encoding: 'utf8' }).trim(); } catch { return process.env.FW_COMMIT ?? ''; } })();
  const saved = saveResults(resultsDir, set ?? 'all', results.map(result => ({ name: result.pass.name, json: result.json })), {
    set: set ?? 'all', commit, workers, status, wobbly, notMeasured: open, totalSeconds: total, finishedAt: new Date().toISOString(), host: os.hostname(),
    passes: results.map(result => ({ name: result.pass.name, status: result.status, seconds: result.seconds })),
  });
  console.log(`[critical] results: ${saved.length} files in ${resultsDir}`);
}
rmSync(tmp, { recursive: true, force: true });
process.exit(status);
