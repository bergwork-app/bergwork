// The catch-up run of the time guards (scripts/test-nachholen.mjs) with stand-ins for the Oracle tools: no browser on the PC
// that has them, a quiet window or nothing, and what the list looks like afterwards (docs/testing/STRATEGY.md).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { lies, offene } from '../../../../../packages/test-tempo/liste.mjs';
import { renamed, selection } from '../../support/nachholen.mjs';
import { browserForbidden } from '../../support/rechner.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: site, encoding: 'utf8' }).trim();
const FILE = 'pdf-zoom-sharpness.spec.ts';
const entry = more => ({ projekt: 'fernwork', test: `${FILE} › sharp [chromium]`, zeile: 12, ergebnis: 'nicht-gemessen', commit, host: 'x', zeit: '2026-12-22T03:00:00.000Z',
  wert_ms: 900, grenze_ms: 500, eich_vor_ms: 9, eich_nach_ms: 9, eich_ruhe_ms: 6, load_je_thread: 2, ...more });

/** A PC with Oracle tools. `quiet`: the window opens; `results`: the lines the Oracle run brings home; `knows`: run.sh has FW_IN_RUHE. */
function pc({ quiet = true, results = [], knows = true, code = 0, open = [entry()], args = ['--oracle'], tools = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fw-nachholen-'));
  try {
    const cloud = path.join(dir, 'cloud'), home = path.join(dir, 'history'), out = path.join(dir, 'result');
    const month = '2026-12';
    for (const folder of [cloud, path.join(home, 'runs', month), path.join(out, 'history', 'runs', month)]) mkdirSync(folder, { recursive: true });
    const lines = list => list.map(line => `${JSON.stringify(line)}\n`).join('');
    writeFileSync(path.join(home, 'runs', month, 'tempo-old.jsonl'), lines(open));
    writeFileSync(path.join(out, 'history', 'runs', month, 'tempo-new.jsonl'), lines(results));
    writeFileSync(path.join(out, 'playwright-spec.json'), JSON.stringify({ suites: [{ title: FILE, file: FILE, specs: [{ title: 'sharp', file: FILE, tests: [{ projectName: 'chromium' }] }] }] }));
    const script = (name, text) => { const file = path.join(cloud, name); writeFileSync(file, `#!/bin/bash\n${text}\n`); chmodSync(file, 0o755); return file; };
    if (tools) script('run-queued.sh', `echo "$@" > ${dir}/called; env | grep -E '^FW_(IN_RUHE|SOFORT|WORKERS)=' | sort | tr '\\n' ' ' >> ${dir}/called\necho "== fertig x rc=${code}, Ergebnisse: ${out}"; exit ${code}`);
    script('run.sh', knows ? '# FW_IN_RUHE' : '#');
    const ruhe = script('oracle-ruhe', `if [ "$1" = --ende ]; then touch ${dir}/ended; exit; fi\n${quiet ? `echo "03:00 Ruhe ab"; for i in $(seq 30); do [ -e ${dir}/ended ] && exit 0; sleep 0.1; done` : 'echo "keine Ruhe"; exit 1'}`);
    const env = { ...process.env, FW_CLOUD_DIR: cloud, FW_ORACLE_RUHE: ruhe, FW_TEST_HISTORY_DIR: home, FW_PC: '', FW_COMMIT: commit, FW_DIRTY: '0' };
    for (const name of ['TEMPO_DIR', 'FW_TEST_HISTORY', 'NODE_TEST_CONTEXT']) delete env[name];
    const run = spawnSync(process.execPath, ['scripts/test-nachholen.mjs', ...args], { cwd: site, env, encoding: 'utf8', timeout: 120_000 });
    return { code: run.status, text: run.stdout + run.stderr, called: existsSync(`${dir}/called`) ? readFileSync(`${dir}/called`, 'utf8') : '', ended: existsSync(`${dir}/ended`),
      open: offene(lies(home), { commit, enthaelt: (a, b) => a === b }).map(line => line.test) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the PC with the Oracle tools refuses to run a browser and names the way that works', () => {
  const run = pc({ args: [] });
  assert.equal(run.code, 2);
  assert.match(run.text, /No browser tests on this PC[\s\S]*--oracle/);
  assert.equal(run.called, '');
  assert.equal(run.open.length, 1);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fw-pc-'));
  try {
    assert.equal(browserForbidden({ FW_CLOUD_DIR: dir }), '', 'a machine without the tools may');
    writeFileSync(path.join(dir, 'run-queued.sh'), '');
    const env = { ...process.env, FW_CLOUD_DIR: dir };
    delete env.NODE_TEST_CONTEXT; // test/support/not-a-test.mjs
    for (const [args, text] of [[['scripts/test-critical.mjs', '--set', 'timing'], /No browser tests on this PC[\s\S]*--waechter/], [['scripts/test-critical.mjs'], /run-queued\.sh/]]) {
      const critical = spawnSync(process.execPath, args, { cwd: site, env, encoding: 'utf8', timeout: 120_000 });
      assert.equal(critical.status, 2);
      assert.match(critical.stderr, text);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Oracle: one worker inside the window, by line; a result takes the test off the list and the window ends', () => {
  const run = pc({ results: [entry({ ergebnis: 'gruen', zeit: '2026-12-22T04:00:00.000Z' })] });
  assert.equal(run.code, 0, run.text);
  assert.match(run.called, new RegExp(`^${commit} spec test/e2e/${FILE}:12\n`));
  assert.match(run.called, /FW_IN_RUHE=1 FW_SOFORT=1 FW_WORKERS=1/);
  assert.deepEqual(run.open, []);
  assert.equal(run.ended, true);
});

test('Oracle: red is red, still not measured stays on the list', () => {
  const red = pc({ code: 1, results: [entry({ ergebnis: 'rot', zeit: '2026-12-22T04:00:00.000Z' })] });
  assert.equal(red.code, 1);
  assert.deepEqual(red.open, []);
  const again = pc({ results: [entry({ zeit: '2026-12-22T04:00:00.000Z' })] });
  assert.equal(again.code, 3);
  assert.equal(again.open.length, 1);
});

test('time up while the job still runs on Oracle: what it measured counts, the window is not ended under it', () => {
  const run = pc({ code: 95, results: [entry({ ergebnis: 'gruen', zeit: '2026-12-22T04:00:00.000Z' })] });
  assert.equal(run.ended, false);
  assert.deepEqual(run.open, []);
  const refused = pc({ code: 97 });
  assert.match(refused.text, /Oracle refused/);
  assert.equal(refused.code, 3);
  assert.equal(refused.open.length, 1);
});

test('no quiet window, or tools that cannot run inside one: nothing runs and everything stays', () => {
  for (const [options, text] of [[{ quiet: false }, /no quiet window on Oracle/], [{ knows: false }, /does not know FW_IN_RUHE/]]) {
    const run = pc(options);
    assert.equal(run.code, 3, run.text);
    assert.match(run.text, text);
    assert.equal(run.called, '');
    assert.equal(run.open.length, 1);
  }
});

test('the laptop takes the list of the PC along; out of reach it says so and keeps to its own', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fw-laptop-'));
  try {
    // ssh stand-in: runs the remote command in a folder that plays the PC's home.
    mkdirSync(path.join(dir, 'pc/Workspace/fw-test-history/runs/2026-12'), { recursive: true });
    writeFileSync(path.join(dir, 'pc/Workspace/fw-test-history/runs/2026-12/tempo-a.jsonl'), `${JSON.stringify(entry())}\n`);
    writeFileSync(path.join(dir, 'ssh'), `#!/bin/bash\nfor last; do :; done\n[ -d ${dir}/pc ] || exit 255\ncd ${dir}/pc && exec bash -c "$last"\n`);
    chmodSync(path.join(dir, 'ssh'), 0o755);
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FW_PC: 'pc', FW_CLOUD_DIR: path.join(dir, 'none'), FW_TEST_HISTORY_DIR: path.join(dir, 'own') };
    for (const name of ['TEMPO_DIR', 'FW_TEST_HISTORY', 'NODE_TEST_CONTEXT']) delete env[name];
    const list = () => spawnSync(process.execPath, ['scripts/test-nachholen.mjs', '--liste'], { cwd: site, env, encoding: 'utf8', timeout: 120_000 });
    const with_ = list();
    assert.equal(with_.status, 3, with_.stderr);
    assert.match(with_.stdout, /1 time guard\(s\) not measured yet .*with the list of the PC/);
    rmSync(path.join(dir, 'pc'), { recursive: true });
    const without = list();
    assert.equal(without.status, 0, without.stderr);
    assert.match(without.stdout, /out of reach/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--oracle needs the tools; a deleted file leaves the list, a test under its Oracle name does not', () => {
  assert.equal(pc({ tools: false }).code, 2);
  const gone = pc({ open: [entry({ test: 'gone.spec.ts › x [chromium]' })] });
  assert.equal(gone.code, 0, gone.text);
  assert.match(gone.text, /no longer exists: gone/);
  // Another name than in the checkout (the export replaces words), found by its line and kept until it has a result.
  const masked = pc({ quiet: false, open: [entry({ test: `${FILE} › masked name [chromium]` })] });
  assert.deepEqual(masked.open, [`${FILE} › masked name [chromium]`]);
});

test('selection: by line while the file is unchanged, else the whole file once', () => {
  const pick = selection([entry(), entry({ zeile: 30 }), entry({ test: 'b.spec.ts › b [chromium]', commit: 'old' }), entry({ test: 'b.spec.ts › c [chromium]' }),
    entry({ test: 'c.spec.ts › c [chromium]', zeile: undefined }), entry({ test: 'gone.spec.ts › d [chromium]' }), entry({ test: `${FILE} › e [hidpi]` })],
  { exists: file => file !== 'gone.spec.ts', unchanged: from => from === commit });
  assert.deepEqual(pick.args, ['test/e2e/b.spec.ts', 'test/e2e/c.spec.ts', `test/e2e/${FILE}:12`, `test/e2e/${FILE}:30`]);
  assert.deepEqual([pick.gone.length, pick.elsewhere.length], [1, 1]);
});

test('a result under the real name answers the entry with the name of the export, only when the line is unambiguous', () => {
  const masked = entry({ test: `${FILE} › masked [chromium]` });
  const result = entry({ ergebnis: 'gruen' });
  assert.deepEqual(renamed([masked], [result]).map(line => [line.test, line.ergebnis]), [[masked.test, 'gruen']]);
  assert.deepEqual(renamed([masked], [result, { ...result, test: `${FILE} › other [chromium]` }]), []);
  assert.deepEqual(renamed([entry()], [result]), []);
});
