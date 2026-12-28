#!/usr/bin/env node
/**
 * Catch-up run of the time guards (docs/testing/STRATEGY.md, "Tempo-Tests"): the tests that found the machine too full to
 * measure on this commit or one before it (packages/test-tempo/liste.mjs) run again with one worker while nothing else
 * runs. Green or red takes a test off the list; without quiet, or when it still could not be measured, it stays on it.
 *
 *   npm run test:nachholen -w fernwork -- --oracle     from the PC with the Oracle tools: takes a quiet window on Oracle
 *                                                      (oracle-ruhe: calibration and lock) and runs them there. No browser
 *                                                      starts on that PC, without --oracle the script refuses to run on it.
 *   npm run test:nachholen -w fernwork                 second choice, the laptop: `heavy --exclusive`, once other
 *                                                      processes leave it quiet. FW_PC=<ssh name of the PC> takes that
 *                                                      PC's list along and sends the results back to it.
 *   … -- --liste      only shows the list (exit 3 when it is not empty), on any machine
 *   … -- --waechter   all time guards (TIMING_SPECS) instead of the open ones, as `test:critical --set timing`
 *
 * Exit: 0 nothing open any more, 1 a red test, 2 not on this machine, 3 tests still without a measurement.
 * Env: FW_CLOUD_DIR (Oracle tools), FW_ORACLE_RUHE (the script that takes the window), FW_RUHE_MIN (its minutes, 45).
 */
import '../test/support/not-a-test.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FREI } from '../../../packages/test-tempo/browser.mjs';
import { fenster } from '../../../packages/test-tempo/fremdlast.mjs';
import { alsZeile, lies, melde, offene, zeilenAus } from '../../../packages/test-tempo/liste.mjs';
import { renamed, selection, specOf, testsIn } from '../test/support/nachholen.mjs';
import { browserForbidden, oracleTools } from '../test/support/rechner.mjs';
import { TIMING_SPECS } from '../test/support/spec-sets.mjs';

const flag = name => process.argv.includes(name);
const say = text => console.log(`[nachholen] ${text}`);
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: site, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const commit = git('rev-parse', 'HEAD');
const started = new Date().toISOString();
const history = process.env.TEMPO_DIR || process.env.FW_TEST_HISTORY_DIR || path.join(os.homedir(), 'Workspace', 'fw-test-history');
const tools = oracleTools();
const pc = tools ? '' : process.env.FW_PC ?? '';
const remoteRuns = 'Workspace/fw-test-history/runs'; // on the PC, from its home folder

const remote = pc ? remoteList() : [];
const list = () => offene([...lies(), ...remote].sort((a, b) => (a.zeit < b.zeit ? -1 : 1)), { commit, projekt: 'fernwork' });
const open = list();
say(`${open.length} time guard(s) not measured yet at ${commit.slice(0, 12)}${pc ? ' (with the list of the PC)' : ''}`);
for (const entry of open) console.log(`  ${alsZeile(entry)}, since ${entry.seit.slice(0, 16)}${entry.mal > 1 ? `, ${entry.mal} times` : ''}`);
if (flag('--liste')) process.exit(open.length ? 3 : 0);

if (flag('--oracle') && !tools) { say('--oracle needs the Oracle tools (docs/testing/ORACLE.md); they are not on this machine'); process.exit(2); }
if (browserForbidden() && !flag('--oracle')) {
  say(`${browserForbidden()} Use \`-- --oracle\` (a quiet window on Oracle) or run it on the laptop.`);
  process.exit(2);
}
if (!open.length && !flag('--waechter')) process.exit(0);

const unchanged = (from, file) => from === commit
  || spawnSync('git', ['diff', '--quiet', from, commit, '--', `test/e2e/${file}`], { cwd: site, stdio: 'ignore' }).status === 0;
const pick = flag('--waechter') ? { args: [...TIMING_SPECS.map(name => `test/e2e/${name}.spec.ts`), '--grep-invert', '@weekly'], gone: [], elsewhere: [] }
  : selection(open, { exists: file => existsSync(path.join(site, 'test', 'e2e', file)), unchanged });
drop(pick.gone);
for (const entry of pick.elsewhere) say(`only by hand, not the chromium project: ${entry.test}`);

let red = false;
if (pick.args.length) red = flag('--oracle') ? await onOracle() : await here();

const rest = list();
say(`${rest.length} still not measured${rest.length ? ':' : ''}`);
for (const entry of rest) console.log(`  ${alsZeile(entry)}`);
process.exit(red ? 1 : rest.length ? 3 : 0);

/** A renamed or deleted test can never be measured again: say so and take it off the list. */
function drop(entries) {
  for (const entry of entries) {
    say(`no longer exists: ${entry.test}`);
    melde({ projekt: 'fernwork', test: entry.test, ergebnis: 'entfallen' });
  }
}

// --- Oracle, started from the PC -----------------------------------------------------------------------------------
async function onOracle() {
  const windowTool = process.env.FW_ORACLE_RUHE || path.join(os.homedir(), 'Workspace', 'leitstand', 'oracle-ruhe');
  if (!existsSync(windowTool)) { say(`no quiet window: ${windowTool} is missing`); return false; }
  // Without this switch the job would wait for the very lock the window holds, and start alone after its end.
  if (!readFileSync(path.join(tools, 'run.sh'), 'utf8').includes('FW_IN_RUHE')) { say('no quiet window: run.sh of the Oracle tools does not know FW_IN_RUHE yet'); return false; }
  const minutes = process.env.FW_RUHE_MIN ?? '45';
  let finished = true;
  say(`asking for a quiet window of ${minutes} min on Oracle`);
  const holder = spawn(windowTool, [minutes, 'fernwork-nachholen'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = new Promise(resolve => { holder.on('close', resolve); holder.on('error', resolve); });
  const quiet = await Promise.race([closed.then(() => false), new Promise(resolve => {
    let text = '';
    holder.stdout.on('data', part => { process.stdout.write(part); text += part; if (/Ruhe ab/.test(text)) resolve(true); });
  })]);
  if (!quiet) { say('no quiet window on Oracle, everything stays on the list'); return false; }
  const opened = Date.now();
  try {
    let output = '';
    const run = spawn(path.join(tools, 'run-queued.sh'), [commit, 'spec', ...pick.args], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { FW_REPO: git('rev-parse', '--show-toplevel'), ...process.env, FW_IN_RUHE: '1', FW_SOFORT: '1', FW_WORKERS: '1',
        FW_RUN_LIMIT: String(Math.max(60, Number(minutes) * 60 - Math.ceil((Date.now() - opened) / 1000) - 60)) },
    });
    run.stdout.on('data', part => { process.stdout.write(part); output += part; });
    const code = await new Promise(resolve => { run.on('close', resolve); run.on('error', () => resolve(1)); });
    // 95: the time was up and the job still runs on Oracle; what it measured so far counts.
    finished = code !== 95;
    const dir = /^== fertig .* Ergebnisse: (.+)$/m.exec(output)?.[1];
    if (!dir) { say(`no result from Oracle (exit ${code})`); return false; }
    fetchHistory(dir);
    if (code >= 88) { say(code === 97 ? 'Oracle refused: the window is not open or another job waits' : `Oracle ended without a verdict (exit ${code})`); return false; }
    const report = path.join(dir, 'playwright-spec.json');
    // Only of files that ran as a whole: there a test that is missing from the report is gone.
    if (existsSync(report)) {
      const ran = testsIn(JSON.parse(readFileSync(report, 'utf8')));
      drop(open.filter(entry => pick.args.includes(`test/e2e/${specOf(entry.test)}`) && !ran.has(entry.test)));
    }
    return code === 1;
  } finally {
    // The window ends early only once the job is over; otherwise it ends by itself with its minutes.
    if (finished) spawnSync(windowTool, ['--ende'], { stdio: 'ignore' });
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 180_000))]);
    holder.kill();
  }
}

/** The history lines of a result folder come home, the catch-up list is made from them. */
function fetchHistory(dir) {
  const runs = path.join(dir, 'history', 'runs');
  for (const month of existsSync(runs) ? readdirSync(runs) : []) {
    mkdirSync(path.join(history, 'runs', month), { recursive: true });
    for (const file of readdirSync(path.join(runs, month))) copyFileSync(path.join(runs, month, file), path.join(history, 'runs', month, file));
  }
}

// --- this machine (the laptop) --------------------------------------------------------------------------------------
async function here() {
  // The queue knows only its own jobs: wait up to 30 min for a machine that is quiet for 10 s before asking for it alone.
  for (const until = Date.now() + 30 * 60_000; ;) {
    const end = fenster();
    await new Promise(resolve => setTimeout(resolve, 10_000));
    const share = end();
    if (!share || share.fremd + share.steal <= FREI) break;
    const full = `others use ${Math.round((share.fremd + share.steal) * 100)} % of this machine`;
    if (Date.now() > until) { say(`${full}, no quiet within 30 min: nothing measured`); return false; }
    say(`${full}, waiting (${new Date().toTimeString().slice(0, 8)})`);
    await new Promise(resolve => setTimeout(resolve, 50_000));
  }
  if (git('status', '--porcelain', '--untracked-files=no')) say('uncommitted changes: the results do not take the commit off the list');
  const heavy = path.join(os.homedir(), '.agents', 'bin', 'heavy');
  const alone = existsSync(heavy) ? [heavy, '--exclusive', '--label', 'fernwork-nachholen', '--'] : [];
  if (!alone.length) say('no `heavy` on this machine: nothing keeps other jobs away');
  const [program, ...args] = [...alone, 'npx', 'playwright', 'test', '--project=chromium', '--workers=1', ...pick.args];
  const { status } = spawnSync(program, args, { cwd: site, stdio: 'inherit',
    env: { ...process.env, FW_TEST_KIND: 'nachholen', TEMPO_STRENG: '1', PW_SPEC_SET: 'all' } });
  if (pc) sendResults();
  return status !== 0;
}

function remoteList() {
  const got = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', pc, `cat ${remoteRuns}/*/tempo-*.jsonl`], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (got.status !== 0) { say(`the list of ${pc} is out of reach, only this machine's own`); return []; }
  return zeilenAus(got.stdout);
}

/** This run's results go to the PC's list, under the names that list uses. */
function sendResults() {
  const results = lies().filter(line => line.zeit >= started && line.projekt === 'fernwork');
  const lines = [...results, ...renamed(open, results)];
  if (!lines.length) return;
  remote.push(...lines);
  const month = started.slice(0, 7);
  const file = `tempo-${started.replace(/[-:.]/g, '')}-nachholen-${process.pid}.jsonl`;
  const sent = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', pc, `mkdir -p ${remoteRuns}/${month} && cat > ${remoteRuns}/${month}/${file}`],
    { input: lines.map(line => `${JSON.stringify(line)}\n`).join('') });
  say(sent.status === 0 ? `${lines.length} result(s) sent to ${pc}` : `the results could not be sent to ${pc}, its list keeps the entries`);
}
