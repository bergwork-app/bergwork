// A test file that hangs is ended and red by name (test/support/stillstand.mjs, scripts/test-known.mjs).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkProgress } from '../../support/stillstand.mjs';

const script = path.resolve(import.meta.dirname, '../../../scripts/test-known.mjs');
const skip = process.platform !== 'linux';
const HEAD = "import test from 'node:test'; import { spawn, spawnSync } from 'node:child_process';\n";

/** Runs test-known.mjs on small test files, one after the other; { code, text }. */
async function known(t, files, limits) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stillstand-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = Object.entries(files).map(([name, text]) => { const file = path.join(dir, `${name}.test.mjs`); writeFileSync(file, HEAD + text); return file; });
  const env = { ...process.env, FW_SUITE_LOCKED: '1', FW_UNIT_THREADS: '2', FW_UNIT_LOOK_MS: '200', ...limits };
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[name];
  const child = spawn(process.execPath, [script, ...names], { env });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
  return { code: await new Promise(done => child.on('close', done)), text };
}

test('files that wait for ever are ended and named, the others still run', { skip, timeout: 120_000 }, async t => {
  const { code, text } = await known(t, {
    pipe: "test('done, but a pipe stays open', () => { spawn('sleep', ['600'], { stdio: 'pipe' }); });",
    blocked: "test('waits for a program', () => { spawnSync('sleep', ['600']); });",
    after: "test('the one after them', () => {});",
  }, { FW_UNIT_IDLE_S: '3' });
  assert.equal(code, 1, text);
  for (const name of ['pipe', 'blocked']) assert.match(text, new RegExp(`HANGS: \\S*${name}\\.test\\.mjs has done nothing for \\d+ s; stopped`));
  assert.match(text, /✔ the one after them/);
  assert.doesNotMatch(text, /HANGS: \S*after\.test/);
});

// Under load a real process may get less than 20 ticks in three seconds. Feed the same samples
// to the monitor regardless of the scheduler, including a sample exactly at the idle deadline.
test('a file that computes is no standstill, but ends at the longest time', () => {
  const entry = { used: 0, idle: 0, ran: 0 };
  for (const ticks of [6, 12, 20, 32, 40]) assert.equal(checkProgress(entry, ticks, 1, 3, 6), '');
  assert.equal(checkProgress(entry, 60, 1, 3, 6), 'runs for 6 s');
});

test('a few ticks below the progress threshold do not hide a standstill', () => {
  const entry = { used: 100, idle: 0, ran: 0 };
  assert.equal(checkProgress(entry, 110, 2, 3, 6), '');
  assert.equal(checkProgress(entry, 119, 1, 3, 6), 'has done nothing for 3 s');
});

test('the runner stops and names a computing file at the longest time', { skip, timeout: 120_000 }, async t => {
  const endless = "test('computes', () => { const end = Date.now() + 600000; while (Date.now() < end); });";
  const long = await known(t, { endless }, { FW_UNIT_MOST_S: '3' });
  assert.equal(long.code, 1, long.text);
  assert.match(long.text, /HANGS: \S*endless\.test\.mjs runs for \d+ s; stopped/);
});
