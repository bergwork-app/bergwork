// Which unit tests a push runs (scripts/prepush-units.mjs). Checked on this repository's own files: a wrong guess here
// means a red test shows only after the landing.
import assert from 'node:assert/strict';
import test from 'node:test';

import { unitsFor } from '../../../scripts/prepush-units.mjs';

const UNIT = 'sites/fernwork/test/unit/pdf-editor/';
const SRC = 'packages/pdf-editor/src/';
const names = changed => [...unitsFor(changed).keys()].map(file => file.slice(UNIT.length));

test('a changed test, and the tests of a module, direct and through other modules', () => {
  assert.ok(names([`${UNIT}test-impact.test.mjs`]).includes('test-impact.test.mjs'));
  assert.ok(names(['sites/fernwork/test/impact/impact-lib.mjs']).includes('test-impact.test.mjs'));
  assert.ok(names([`${SRC}pdf-editor/persistence/document-ownership.js`]).includes('document-ownership.test.mjs'));
  // writer-lease.js is imported by document-ownership.js, not by its test.
  assert.ok(names([`${SRC}pdf-editor/persistence/writer-lease.js`]).includes('document-ownership.test.mjs'));
});

test('tests that read source as text, and tests that run the worker, also for the modules the worker loads', () => {
  const shell = names([`${SRC}pdf-tools-shell.jsx`]);
  assert.ok(shell.includes('annotation-command-payloads.test.mjs'));
  assert.ok(!shell.includes('document-ownership.test.mjs'), 'the shell does not reach a module that never names it');
  const worker = names([`${SRC}pdfium-worker.js`]);
  const module = names([`${SRC}pdf-editor/text/complex-text.js`]);
  assert.ok(worker.length > 100);
  assert.ok(worker.filter(name => /worker/.test(name)).every(name => module.includes(name)));
});

test('what reaches everything runs everything; another product runs only the tests that walk the folders', () => {
  assert.equal(names(['package-lock.json']).length, names(['packages/pdf-editor/pdfium/runtime/pdfium.wasm']).length);
  assert.ok(names(['package-lock.json']).length > 390);
  const other = names(['apps/bergwork-projects/src/graph/sync.ts']);
  assert.ok(other.length > 0 && other.length < 30, `${other.length}`);
  assert.ok(other.includes('private-pdf-names.test.mjs'));
});
