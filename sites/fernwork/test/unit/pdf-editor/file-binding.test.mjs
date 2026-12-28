import test from 'node:test';
import assert from 'node:assert/strict';
import { keepingItsFile } from '../../../../../packages/pdf-editor/src/pdf-editor/model/file-binding.js';

const before = { path: '/a.pdf', stamp: 1 }, after = { path: '/a.pdf', stamp: 2 };

test('a change of the document as it is now stays as it is', () => {
  const doc = { nativeFile: after, savedEditVersion: 3, editVersion: 3 }, changed = { ...doc, text: 'new' };
  assert.equal(keepingItsFile(doc, changed), changed);
  const web = { text: 'new' };
  assert.equal(keepingItsFile({}, web), web);
});

test('a change begun before a save keeps the file of the save, also under a new name, and is unsaved', () => {
  const doc = { nativeFile: after, unconfirmedFile: undefined, name: 'copy.pdf', savedEditVersion: 5, savedStateKey: undefined, editVersion: 5, text: 'old' };
  const stale = { nativeFile: before, name: 'plan.pdf', savedEditVersion: 2, savedStateKey: 'x', editVersion: 4, text: 'new' };
  for (const apply of [undefined, next => ({ ...next, editVersion: 5 })]) {
    const next = keepingItsFile(doc, stale, apply);
    assert.deepEqual([next.nativeFile, next.name, next.savedEditVersion, next.savedStateKey, next.text], [after, 'copy.pdf', 5, undefined, 'new']);
    assert.ok(next.editVersion > next.savedEditVersion, 'never taken for saved');
  }
});
