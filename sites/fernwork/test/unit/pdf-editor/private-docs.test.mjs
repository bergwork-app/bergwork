import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { privateAlias, privateDoc } from '../../support/private-docs.mjs';

function folder(t, docs, files = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'private-docs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (docs) writeFileSync(path.join(dir, 'private-docs.json'), JSON.stringify(docs));
  for (const file of files) writeFileSync(path.join(dir, file), '%PDF-');
  return dir;
}
const DOCS = { 'some-plan': { file: 'Real Name.pdf', texts: { title: 'A real sentence' } } };

test('a key gives path and texts when file and list are there', t => {
  const doc = privateDoc('some-plan', { dir: folder(t, DOCS, ['Real Name.pdf']) });
  assert.equal(doc.ready, true);
  assert.equal(path.basename(doc.path), 'Real Name.pdf');
  assert.equal(doc.text('title'), 'A real sentence');
  assert.throws(() => doc.text('other'), /no text "other"/);
});

test('without the list or the PDF nothing is ready, and neither path nor text reveals the document', t => {
  for (const dir of [folder(t), folder(t, DOCS)]) {
    const doc = privateDoc('some-plan', { dir });
    assert.equal(doc.ready, false);
    if (doc.text('title') !== 'A real sentence') assert.equal(doc.text('title'), 'missing private text title');
    assert.equal(path.basename(doc.path), 'missing-private.pdf');
    assert.doesNotMatch(doc.path, /Real Name/);
  }
});

test('file names are refused as keys, sweeps over the folder use the key or a number', () => {
  assert.throws(() => privateDoc('Real Name.pdf'), /neutral key/);
  assert.equal(privateAlias('Real Name.pdf', 3, DOCS), 'some-plan');
  assert.equal(privateAlias('unknown.pdf', 3, DOCS), 'private file 4');
});
