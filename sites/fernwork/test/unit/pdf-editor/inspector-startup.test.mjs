import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const end = source.indexOf('\n  const hierarchyScope = ');
const start = source.lastIndexOf('  const pageInspection = ', end);
assert.ok(start >= 0 && end > start, 'Use the actual Inspector page-inspection selection.');
const inspection = new Function('doc', 'pdfiumRuntime', 'pageId', `${source.slice(start, end)}; return pageInspection;`);

test('empty workbench and a pending runtime cannot dereference a missing session', () => {
  for (const doc of [null, undefined, {}, { id: '' }, { id: 'document-a' }]) {
    for (const runtime of [null, undefined, {}]) assert.equal(inspection(doc, runtime, 'page-a'), null);
  }
});

test('Inspector hierarchy only reads the exact current document and page', () => {
  const pageA = { pageEpoch: 3, objects: [] };
  const pageB = { pageEpoch: 7, objects: [] };
  const runtime = { documentId: 'document-a', pageInspections: new Map([['page-a', pageA], ['page-b', pageB]]) };
  assert.equal(inspection({ id: 'document-a' }, runtime, 'page-a'), pageA);
  assert.equal(inspection({ id: 'document-a' }, runtime, 'page-b'), pageB);
  assert.equal(inspection({ id: 'document-a' }, runtime, 'missing'), null);
  assert.equal(inspection({ id: 'document-b' }, runtime, 'page-a'), null);
  assert.equal(inspection({}, runtime, 'page-a'), null);
});
