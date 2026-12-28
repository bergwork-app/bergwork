// An empty or wrong list of test files is red, never "everything" and never green: on 2026-12-22 `node --test $(grep …)` found no
// file, ran whatever lies in the folder and started a browser on the PC (test/support/not-a-test.mjs, scripts/test-known.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const site = path.resolve(import.meta.dirname, '../../..');
const run = (args, more = {}) => {
  const env = { ...process.env, FW_SUITE_LOCKED: '1', ...more };
  if (!more.NODE_TEST_CONTEXT) delete env.NODE_TEST_CONTEXT;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: site, env, encoding: 'utf8', timeout: 60_000 });
  return { status, text: stdout + stderr };
};

test('test-known: no name, a missing file and a pattern without a match end red before anything runs', () => {
  const real = 'test/unit/pdf-editor/accent-tokens.test.mjs';
  for (const files of [[], [''], ['test/unit/gone.test.mjs'], ['test/unit/gone-*.test.mjs'], [real, 'test/unit/gone.test.mjs']]) {
    const { status, text } = run(['scripts/test-known.mjs', ...files]);
    assert.equal(status, 2, `${JSON.stringify(files)}\n${text}`);
    assert.doesNotMatch(text, /✔|no unexpected failures/);
  }
});

test('a script that starts a suite or a browser ends at once when `node --test` picks it up', () => {
  const walk = dir => readdirSync(path.join(site, dir), { withFileTypes: true }).flatMap(entry => (entry.isDirectory()
    ? (['unit', 'e2e', 'smoke', 'node_modules'].includes(entry.name) ? [] : walk(`${dir}/${entry.name}`)) : [`${dir}/${entry.name}`]));
  const picked = [...readdirSync(path.join(site, 'scripts')).filter(name => /^test-.*\.[cm]?js$/.test(name)).map(name => `scripts/${name}`),
    ...walk('test').filter(file => /\.[cm]?js$/.test(file) && /\.launch\(/.test(readFileSync(path.join(site, file), 'utf8')))];
  assert.ok(picked.includes('scripts/test-critical.mjs') && picked.includes('test/ui-audit.mjs'), picked.join(' '));
  for (const file of picked) {
    const first = /^import .*$/m.exec(readFileSync(path.join(site, file), 'utf8'))?.[0] ?? '';
    assert.match(first, /\/not-a-test\.mjs'/, `${file}: import test/support/not-a-test.mjs first`);
  }
  const { status, text } = run(['scripts/test-critical.mjs'], { NODE_TEST_CONTEXT: 'child-v8' });
  assert.equal(status, 1);
  assert.match(text, /no test file[\s\S]*Nothing ran/);
});

test('on the PC with the Oracle tools a unit test that starts a browser gets none and is red', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'no-browser-'));
  try {
    mkdirSync(path.join(dir, 'cloud')); writeFileSync(path.join(dir, 'cloud', 'run-queued.sh'), '');
    writeFileSync(path.join(dir, 'x.test.mjs'), `import test from 'node:test'; import { createRequire } from 'node:module';
const { chromium } = createRequire(${JSON.stringify(path.join(site, 'package.json'))})('@playwright/test');
test('wants a browser', async () => { const browser = await chromium.launch(); await browser.close(); });\n`);
    const { status, text } = run(['scripts/test-known.mjs', path.join(dir, 'x.test.mjs')], { FW_CLOUD_DIR: path.join(dir, 'cloud') });
    assert.equal(status, 1, text);
    assert.match(text, /no-browser-on-this-machine/);
    assert.match(text, /x\.test\.mjs › wants a browser/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
