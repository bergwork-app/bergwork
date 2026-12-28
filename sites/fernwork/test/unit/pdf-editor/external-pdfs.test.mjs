import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchExternalPdfs } from '../../fixtures/fetch-external-pdfs.mjs';

const PDF = Buffer.from('%PDF-1.4\n0123456789\n%%EOF\n');
const entry = (name, bytes, extra) => ({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), ...extra });
const files = [entry('external-a.pdf', PDF, { url: 'https://example.org/a.pdf' }),
  entry('external-a-cut.pdf', PDF.subarray(0, 12), { cutFrom: 'external-a.pdf' })];
const answer = (bytes, ok = true) => { const f = async () => { f.calls += 1; return { ok, status: ok ? 200 : 404, statusText: '', arrayBuffer: async () => bytes }; }; f.calls = 0; return f; };
function folder(t) { const dir = mkdtempSync(path.join(tmpdir(), 'external-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }

test('a verified download is stored, the cut file is made from it, and nothing is loaded twice', async t => {
  const dir = folder(t); const fetchImpl = answer(PDF);
  assert.deepEqual((await fetchExternalPdfs({ dir, manifest: { files }, fetchImpl })).missing, []);
  assert.equal(readFileSync(path.join(dir, 'external-a-cut.pdf')).length, 12);
  await fetchExternalPdfs({ dir, manifest: { files }, fetchImpl });
  assert.equal(fetchImpl.calls, 1);
});

test('other bytes or a dead source are reported by name and leave no file behind', async t => {
  for (const fetchImpl of [answer(Buffer.from('%PDF-1.4\nX123456789\n%%EOF\n')), answer(PDF, false)]) {
    const dir = folder(t);
    const { ready, missing } = await fetchExternalPdfs({ dir, manifest: { files }, fetchImpl });
    assert.deepEqual(ready, []);
    assert.deepEqual(missing.map(item => item.name), files.map(item => item.name));
    assert.match(missing[0].reason, /SHA-256 mismatch|HTTP 404/);
    assert.deepEqual(readdirSync(dir), []);
  }
});

test('a damaged file on disk is replaced', async t => {
  const dir = folder(t); writeFileSync(path.join(dir, 'external-a.pdf'), 'broken');
  await fetchExternalPdfs({ dir, manifest: { files }, fetchImpl: answer(PDF) });
  assert.deepEqual(readFileSync(path.join(dir, 'external-a.pdf')), PDF);
});

test('the manifest pins every file: https source or cut from an earlier entry, neutral name', () => {
  const real = JSON.parse(readFileSync(new URL('../../fixtures/external-pdfs.json', import.meta.url), 'utf8')).files;
  real.forEach((file, index) => {
    assert.match(file.name, /^external-[\w.-]+\.pdf$/);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.ok(file.url?.startsWith('https://') || real.slice(0, index).some(other => other.name === file.cutFrom), file.name);
    assert.ok(file.source && file.licence && file.usedBy.length, file.name);
  });
});
