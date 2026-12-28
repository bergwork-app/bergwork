// The comparison of two store addresses (scripts/compare-store.mjs) against two small servers: equal passes, and each way
// in which the new address could be wrong is told.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { test } from 'node:test';
import { allFiles, compare } from '../scripts/compare-store.mjs';
import { sha256 } from '../scripts/runtime-files.mjs';

const contents = ['one', 'two'].map((text) => Buffer.from(text.repeat(1000)));
const files = contents.map((bytes, i) => ({ name: `word/${i}.wasm`, sha256: sha256(bytes), bytes: bytes.length }));
const headers = { 'content-type': 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };

function store(t, change = {}) {
  const server = http.createServer((req, res) => {
    const hash = req.url.slice(1);
    const i = files.findIndex((f) => f.sha256 === hash);
    const status = change.status?.(hash, i) ?? (i < 0 ? 404 : 200);
    res.writeHead(status, i < 0 ? {} : { ...headers, ...change.headers });
    res.end(i < 0 ? 'not found' : change.body ?? contents[i]);
  });
  t.after(() => server.close());
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

test('two addresses with the same files and headers are equal', async (t) => {
  assert.deepEqual(await compare(await store(t), `${await store(t)}/`, files), []);
});

test('a missing file, other bytes, another header, a page instead of 404 and an unreachable address are told', async (t) => {
  const old = await store(t);
  const cases = [
    [{ status: (hash, i) => (i === 1 ? 404 : undefined) }, /word\/1\.wasm .*new address answers 404/],
    [{ body: 'something else' }, /new address serves other bytes/],
    [{ headers: { 'access-control-allow-origin': 'https://fernwork.net' } }, /access-control-allow-origin: old "\*", new "https:\/\/fernwork\.net"/],
    [{ status: (hash, i) => (i < 0 ? 200 : undefined) }, /answers 200 for a file that does not exist/],
    [{ status: () => 301 }, /new address answers 301/],
  ];
  for (const [change, pattern] of cases) assert.match((await compare(old, await store(t, change), files)).join('\n'), pattern);
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const gone = `http://127.0.0.1:${closed.address().port}`;
  await new Promise((resolve) => closed.close(resolve));
  assert.match((await compare(old, gone, files)).join('\n'), /new address answers ECONNREFUSED/);
  assert.match((await compare(old, old, [])).join('\n'), /an empty list proves nothing/);
});

// The older manifests come from the history; the export on the Oracle machine has none, on purpose (docs/testing/ORACLE.md). The push hook
// and the watcher after a landing run it.
const noHistory = spawnSync('git', ['log', '-1', '--format=%H'], { cwd: import.meta.dirname }).status !== 0 && 'NOT MEASURED here: no git history';
test('the list has the files of older manifests too', { skip: noHistory }, () => {
  const list = allFiles();
  assert.ok(list.length > 0 && list.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0));
  assert.equal(new Set(list.map((f) => f.sha256)).size, list.length);
});
