import test from 'node:test';
import assert from 'node:assert/strict';
import { withImportedMarks } from '../../../../../packages/pdf-editor/src/pdf-editor/model/imported-marks.js';

const mark = { id: 'square', type: 'rect' }, own = { id: 'own', type: 'note' };

test('marks read late are in every step to go back or forward to, once', () => {
  const step = { annotations: [], textEdits: { a: 1 }, __historyTransition: { kernelBacked: true } };
  const doc = withImportedMarks({ id: 'd', annotations: [own], historyPast: [{ annotations: [mark] }, step], historyFuture: [{ annotations: [own] }] }, [mark]);
  assert.deepEqual(doc.annotations, [own, mark]);
  assert.deepEqual(doc.historyPast, [{ annotations: [mark] }, { ...step, annotations: [mark] }]);
  assert.deepEqual(doc.historyFuture, [{ annotations: [own, mark] }]);
});

test('measurements of the file never replace newer ones', () => {
  const newer = { items: [1] }, file = { items: [2] };
  const doc = withImportedMarks({ annotations: [], pageMarkup: newer, historyPast: [{ pageMarkup: null }, { pageMarkup: newer }] }, [], file);
  assert.equal(doc.pageMarkup, newer);
  assert.deepEqual(doc.historyPast.map(step => step.pageMarkup), [file, newer]);
  assert.deepEqual(doc.historyFuture, []);
});
