import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyFormValueTail, clearFormValueTail, writeFormValueTail,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/form-value-tail.js';
import { normalizeFormValueQueue, normalizeFormValues } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';

function memoryStorage() {
  const items = new Map();
  return {
    items,
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key),
  };
}

/** Every document was stored at `time`. */
const at = time => () => time;
const normalize = { normalizeValues: normalizeFormValues, normalizeQueue: normalizeFormValueQueue };
const recovered = [{ id: 'a', formValues: { zahl: '42' }, editVersion: 3, savedEditVersion: 0 }, { id: 'b', formValues: {} }];

test('the values left with replace a discarded value in the record they were taken over', () => {
  const storage = memoryStorage();
  // Unsaved when the page went away (the discard came after an edit of the session).
  writeFormValueTail(storage, 'w', at(1000), [{ id: 'a', formValues: {}, editVersion: 4, savedEditVersion: 2 }, { id: 'b', formValues: {} }]);
  const docs = applyFormValueTail(storage, 'w', at(1000), recovered, normalize);
  assert.deepEqual(docs[0].formValues, {});
  assert.equal(docs[0].editVersion, 4);
  assert.equal(docs[1], recovered[1], 'an unchanged document stays the same object');
  assert.equal(storage.items.size, 0, 'the tail is used once');
});

test('a value typed just before leaving comes back and counts as unsaved', () => {
  const storage = memoryStorage();
  const before = [{ id: 'a', formValues: {}, editVersion: 0, savedEditVersion: 0 }];
  writeFormValueTail(storage, 'w', at(7), [{ id: 'a', formValues: { zahl: '42' }, editVersion: 1, savedEditVersion: 0 }]);
  const [doc] = applyFormValueTail(storage, 'w', at(7), before, normalize);
  assert.deepEqual(doc.formValues, { zahl: '42' });
  assert.notEqual(doc.editVersion, doc.savedEditVersion);
});

test('a tail taken over another record is dropped', () => {
  const storage = memoryStorage();
  writeFormValueTail(storage, 'w', at(1000), [{ id: 'a', formValues: {} }]);
  const docs = applyFormValueTail(storage, 'w', at(2000), recovered, normalize);
  assert.equal(docs, recovered);
  assert.equal(storage.items.size, 0);
});

test('a cleared tail, another window and unreadable storage change nothing', () => {
  const storage = memoryStorage();
  writeFormValueTail(storage, 'w', at(1000), [{ id: 'a', formValues: {} }]);
  clearFormValueTail(storage, 'w', ['a']);
  assert.equal(applyFormValueTail(storage, 'w', at(1000), recovered, normalize), recovered);
  writeFormValueTail(storage, 'other', at(1000), [{ id: 'a', formValues: {} }]);
  assert.equal(applyFormValueTail(storage, 'w', at(1000), recovered, normalize), recovered);
  storage.setItem('oo-pdf-form-tail-v1:w', '{not json');
  assert.equal(applyFormValueTail(storage, 'w', at(1000), recovered, normalize), recovered);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {} };
  assert.equal(writeFormValueTail(broken, 'w', at(1), recovered), false);
  assert.equal(applyFormValueTail(broken, 'w', at(1), recovered, normalize), recovered);
  assert.equal(applyFormValueTail(null, 'w', at(1), recovered, normalize), recovered);
});

test('queued values of a document whose session was still opening are kept', () => {
  const storage = memoryStorage();
  writeFormValueTail(storage, 'w', at(5), [{ id: 'a', formValues: {}, pendingFormValues: [{ name: 'zahl', value: '9' }] }]);
  const [doc] = applyFormValueTail(storage, 'w', at(5), [{ id: 'a', formValues: {} }], normalize);
  assert.deepEqual(doc.pendingFormValues, [{ name: 'zahl', value: '9' }]);
});

test('a document that was saved when the page went away is restored saved', () => {
  const storage = memoryStorage();
  writeFormValueTail(storage, 'w', at(9), [{ id: 'a', formValues: {}, editVersion: 4, savedEditVersion: 4 }]);
  const [doc] = applyFormValueTail(storage, 'w', at(9), [{ id: 'a', formValues: { zahl: '42' }, editVersion: 3, savedEditVersion: 2 }], normalize);
  assert.deepEqual(doc.formValues, {});
  assert.equal(doc.editVersion, doc.savedEditVersion, 'no unsaved mark');
});

test('two tabs share the entry: each writes, clears and applies only its own documents', () => {
  const storage = memoryStorage();
  writeFormValueTail(storage, 'w', at(1), [{ id: 'a', formValues: { zahl: 'left' }, editVersion: 1 }]);
  writeFormValueTail(storage, 'w', at(9), [{ id: 'b', formValues: { zahl: 'right' }, editVersion: 1 }]);
  clearFormValueTail(storage, 'w', ['b']);
  writeFormValueTail(storage, 'w', at(9), [{ id: 'b', formValues: { zahl: 'right' }, editVersion: 1 }]);
  const times = id => (id === 'a' ? 1 : 9);
  const docs = [{ id: 'a', formValues: {} }, { id: 'b', formValues: {} }];
  const own = applyFormValueTail(storage, 'w', times, docs, { ...normalize, own: id => id === 'a' });
  assert.deepEqual(own.map(doc => doc.formValues), [{ zahl: 'left' }, {}]);
  const rest = applyFormValueTail(storage, 'w', times, docs, normalize);
  assert.deepEqual(rest.map(doc => doc.formValues), [{}, { zahl: 'right' }]);
  assert.equal(storage.items.size, 0);
});
