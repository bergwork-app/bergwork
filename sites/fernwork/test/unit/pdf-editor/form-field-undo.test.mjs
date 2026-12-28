import assert from 'node:assert/strict';
import test from 'node:test';

import {
  breakFieldRun, createFieldUndo, fieldEditKind, fieldUndoCaret, recordFieldChange, redoFieldChange, undoFieldChange,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-field-undo.js';

function type(state, from, text, start = 0) {
  let shown = from;
  for (const [i, ch] of [...text].entries()) {
    recordFieldChange(state, shown, { now: start + i * 30, kind: 'insert' });
    shown += ch;
  }
  return shown;
}

test('a typing run is one step, Redo brings it back', () => {
  const state = createFieldUndo();
  const typed = type(state, 'Zeile', 'abcdef');
  assert.equal(typed, 'Zeileabcdef');
  assert.equal(undoFieldChange(state, typed), 'Zeile');
  assert.equal(undoFieldChange(state, 'Zeile'), null);
  assert.equal(redoFieldChange(state, 'Zeile'), 'Zeileabcdef');
});

test('a pause, a caret move or a change of kind starts a new step', () => {
  const state = createFieldUndo();
  let shown = type(state, '', 'ab', 0);
  shown = type(state, shown, 'cd', 5000);
  breakFieldRun(state);
  shown = type(state, shown, 'ef', 5100);
  recordFieldChange(state, shown, { now: 5200, kind: 'delete' });
  shown = 'abcde';
  assert.equal(undoFieldChange(state, shown), 'abcdef');
  assert.equal(undoFieldChange(state, 'abcdef'), 'abcd');
  assert.equal(undoFieldChange(state, 'abcd'), 'ab');
  assert.equal(undoFieldChange(state, 'ab'), '');
});

test('a paste is a step of its own and a new change clears Redo', () => {
  const state = createFieldUndo();
  let shown = type(state, '', 'ab', 0);
  recordFieldChange(state, shown, { now: 100, kind: 'other' });
  shown = 'abPASTE';
  recordFieldChange(state, shown, { now: 150, kind: 'other' });
  shown = 'abPASTE2';
  assert.equal(undoFieldChange(state, shown), 'abPASTE');
  recordFieldChange(state, 'abPASTE', { now: 200, kind: 'insert' });
  assert.equal(redoFieldChange(state, 'abPASTEx'), null);
});

test('edit kinds and the caret after showing an entry', () => {
  assert.equal(fieldEditKind('insertText'), 'insert');
  assert.equal(fieldEditKind('insertLineBreak'), 'insert');
  assert.equal(fieldEditKind('deleteContentBackward'), 'delete');
  assert.equal(fieldEditKind('insertFromPaste'), 'other');
  assert.equal(fieldUndoCaret('Zeileabcdef', 'Zeile'), 5);
  assert.equal(fieldUndoCaret('Zeile', 'Zeileabcdef'), 11);
  assert.equal(fieldUndoCaret('Hallo Welt', 'Hallo schöne Welt'), 13);
});
