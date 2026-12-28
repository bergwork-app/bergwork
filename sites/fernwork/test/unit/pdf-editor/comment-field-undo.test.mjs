import assert from 'node:assert/strict';
import test from 'node:test';
import { beginCommentTyping, commentFieldUndoes, noteCommentTyping } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/comment-field-undo.js';
import { topLeftEditToPdfBounds } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

const type = (field, value, inputType = 'insertText') => { field.value = value; noteCommentTyping(field, inputType); };

test('nothing typed: Undo and Redo are the document\'s', () => {
  const field = { value: 'a' };
  assert.equal(commentFieldUndoes(field, 'undo'), false);
  beginCommentTyping(field);
  assert.equal(commentFieldUndoes(field, 'undo'), false);
  assert.equal(commentFieldUndoes(field, 'redo'), false);
});

test('typed text is taken back and brought again in the field, then the document goes on', () => {
  const field = { value: 'a' };
  beginCommentTyping(field);
  type(field, 'ab'); type(field, 'abc');
  assert.equal(commentFieldUndoes(field, 'undo'), true);
  assert.equal(commentFieldUndoes(field, 'redo'), false);
  type(field, 'a', 'historyUndo');
  assert.equal(commentFieldUndoes(field, 'undo'), false);
  assert.equal(commentFieldUndoes(field, 'redo'), true);
  type(field, 'abc', 'historyRedo');
  assert.equal(commentFieldUndoes(field, 'undo'), true);
  assert.equal(commentFieldUndoes(field, 'redo'), false);
});

test('a comment is written with the size of PDFium\'s icon from its upper left corner', () => {
  const page = { width: 595, height: 842, viewBox: [0, 0, 595, 842] };
  const pin = { type: 'comment', x: 100, y: 200, w: 24, h: 24 };
  const near = (bounds, want) => { for (const key of Object.keys(want)) assert.ok(Math.abs(bounds[key] - want[key]) < 1e-6, `${key}: ${bounds[key]}`); };
  near(topLeftEditToPdfBounds(page, pin), { left: 100, right: 120, top: 642, bottom: 622 });
  near(topLeftEditToPdfBounds(page, { ...pin, noteSize: { w: 18, h: 30 } }), { left: 100, right: 118, top: 642, bottom: 612 });
  near(topLeftEditToPdfBounds(page, { ...pin, type: 'rect' }), { left: 100, right: 124, top: 642, bottom: 618 });
});
