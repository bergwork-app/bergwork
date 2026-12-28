// A Playwright run only ever tests its own worktree (test/support/test-server.mjs): a server that already listens, as one
// left running by another worktree does, is never taken for the run's own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { testServer } from '../../support/test-server.mjs';
import { until } from '../../support/turns.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const status = url => fetch(url).then(answer => answer.status, () => 0);

/** Starts what the config would start; resolves once the process answered or ended. */
async function start({ command, url, env }) {
  const [program, ...args] = command.split(' ');
  const child = spawn(program, args, { cwd: site, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', part => { stderr += part; });
  const ended = once(child, 'close').then(([code]) => code);
  await until(async () => child.exitCode !== null || await status(url) === 200, 'the server to answer or end');
  return { child, ended, stderr: () => stderr, stop: async () => { child.kill(); await ended; } };
}

test('every run gets a port of its own; PW_PORT chooses it, the workers of a run find the same one', () => {
  const [one, two] = [{}, {}];
  const first = testServer(one);
  assert.notEqual(first.baseURL, testServer(two).baseURL);
  assert.equal(testServer(one).baseURL, first.baseURL, 'the config loaded again in a worker');
  assert.equal(testServer({ PW_PORT: '9090' }).baseURL, 'http://127.0.0.1:9090');
  assert.equal(first.webServer.reuseExistingServer, false);
  assert.deepEqual(testServer({ PW_BASE_URL: 'https://example.org' }), { baseURL: 'https://example.org', webServer: undefined });
});

test('the server of another run on the same port is not taken for the own one, and the own one refuses to start', async () => {
  const env = {};
  const foreign = testServer(env).webServer;
  const own = testServer(env).webServer;
  const running = await start(foreign);
  try {
    assert.equal(await status(foreign.url), 200, running.stderr());
    assert.equal(await status(own.url), 404, 'same port, other run');
    const refused = await start(own);
    assert.equal(await refused.ended, 1);
    assert.match(refused.stderr(), new RegExp(`port ${env.PW_PORT} is taken by another server`));
  } finally { await running.stop(); }
});

test('any other server that answers every path is not enough either: Playwright does not start a run on it', async () => {
  // An older serve.py or a dev server with a fallback page: 200 for everything. reuseExistingServer: false ends the run.
  const server = http.createServer((request, answer) => answer.end('<h1>another worktree</h1>'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fw-server-'));
  try {
    const config = path.join(site, `playwright.server-probe-${process.pid}.config.mjs`);
    writeFileSync(config, `import { testServer } from './test/support/test-server.mjs';
const { baseURL, webServer } = testServer();
export default { testDir: ${JSON.stringify(dir)}, use: { baseURL }, webServer, reporter: 'line' };\n`);
    writeFileSync(path.join(dir, 'a.spec.mjs'), `import { test } from ${JSON.stringify(path.join(site, '..', '..', 'node_modules', 'playwright', 'test.mjs'))};\ntest('ran', () => { console.log('THE TEST RAN'); });\n`);
    try {
      const env = { ...process.env, PW_PORT: String(server.address().port) };
      delete env.PW_BASE_URL; delete env.NODE_TEST_CONTEXT;
      const run = spawn(path.join(site, '..', '..', 'node_modules', '.bin', 'playwright'), ['test', '-c', config], { cwd: site, env });
      let text = '';
      run.stdout.on('data', part => { text += part; }); run.stderr.on('data', part => { text += part; });
      const [code] = await once(run, 'close');
      assert.equal(code, 1, text);
      assert.match(text, /is already used/);
      assert.doesNotMatch(text, /THE TEST RAN/);
    } finally { rmSync(config, { force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); server.close(); }
});

test('both configs take their server from testServer()', () => {
  for (const name of ['playwright.config.ts', 'playwright.smoke.config.ts']) {
    const text = readFileSync(path.join(site, name), 'utf8');
    assert.match(text, /= testServer\(\);/, name);
    assert.doesNotMatch(text, /reuseExistingServer|serve\.py/, name);
  }
});
