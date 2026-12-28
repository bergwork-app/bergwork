// The record of a deleted or moved page object stays its own when the objects behind it move up (model/object-edit-identity.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { objectEditFor, objectEditIsOf, objectEditsOfPresentObjects } from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-edit-identity.js';

test('the object that took a deleted one\'s place does not take its record', () => {
  const edits = { 'p:object:object:p0:o12': { deleted: true, liveStableId: 'pdf-object-a' } };
  assert.equal(objectEditFor(edits, 'p:object:object:p0:o12', { stableId: 'pdf-object-a' })?.deleted, true);
  assert.equal(objectEditFor(edits, 'p:object:object:p0:o12', { stableId: 'pdf-object-b' }), undefined);
  assert.equal(objectEditFor(edits, 'p:object:object:p0:o13', { stableId: 'pdf-object-a' }), undefined);
  assert.equal(objectEditFor(undefined, 'x', {}), undefined);
});

test('without a Stable ID on either side the place decides, as before', () => {
  assert.equal(objectEditIsOf({ deleted: true }, { stableId: 'pdf-object-b' }), true);
  assert.equal(objectEditIsOf({ liveStableId: 'pdf-object-a' }, {}), true);
  assert.equal(objectEditIsOf({ liveStableId: 'pdf-object-a' }, { liveStableId: 'pdf-object-a', stableId: 'other' }), true);
});

test('of a page\'s records only those stay whose object is still at its place', () => {
  const edits = { 'p:object:o1': { deleted: true, liveStableId: 'a' }, 'p:object:o2': { x: 1, liveStableId: 'c' }, 'q:object:o1': { deleted: true, liveStableId: 'z' } };
  const objects = [{ objectId: 'o1', stableId: 'b' }, { objectId: 'o2', stableId: 'c' }];
  assert.deepEqual(objectEditsOfPresentObjects(edits, objects, 'p').map(([id]) => id), ['p:object:o2', 'q:object:o1']);
  // Before the page is read again nobody has the place yet: the deleted object stays gone.
  assert.deepEqual(objectEditsOfPresentObjects(edits, [{ objectId: 'o1', stableId: 'a' }, objects[1]], 'p').length, 3);
  assert.deepEqual(objectEditsOfPresentObjects(undefined, objects, 'p'), []);
});
