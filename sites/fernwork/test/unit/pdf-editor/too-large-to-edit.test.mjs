import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DOCUMENT_BYTES } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { tooLargeToEdit } from '../../../../../packages/pdf-editor/src/pdf-editor/model/too-large-to-edit.js';

test('only a PDF above the limit of the engine is too large to edit, with both sizes', () => {
  assert.equal(tooLargeToEdit(MAX_DOCUMENT_BYTES), '');
  assert.equal(tooLargeToEdit(0), '');
  assert.match(tooLargeToEdit(MAX_DOCUMENT_BYTES + 1), /257 MB, the limit is 256 MB/u);
  assert.equal(tooLargeToEdit(403_221_718, { german: true }),
    'Diese PDF ist zu groß zum Bearbeiten (385 MB, höchstens 256 MB). Du kannst sie ansehen, aber nicht ändern.');
});
