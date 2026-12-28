import assert from 'node:assert/strict';
import test from 'node:test';
import { editingAfterHistoryStep, historyEntryIndex, historyFutureWhenRefused, pastWithDraftOnTop, pastWithLaterEntries, redoEntriesOf, textLinesTakenBack, togetherRedoCount, togetherStepIndex, undoEntriesOf, undoStepIndex } from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-step.js';
import { withoutOptimisticHistoryTransition } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const entry = (state, optimisticId) => ({ ...state, ...(optimisticId ? { __historyTransition: { kernelBacked: true, optimisticId } } : {}) });

test('an Undo takes the last change the file has, not one that waits behind it', () => {
  const past = [entry({ n: 0 }, 'a'), entry({ n: 1 }, 'b'), entry({ n: 2 }, 'c')];
  assert.equal(undoStepIndex(past, new Set()), 2);
  assert.equal(undoStepIndex(past, undefined), 2);
  assert.equal(undoStepIndex(past, new Set(['c'])), 1);
  assert.equal(undoStepIndex(past, new Set(['a', 'b', 'c'])), -1);
  assert.equal(undoStepIndex([...past, entry({ n: 3 })], new Set(['c'])), 3, 'a step of the editor alone');
  assert.equal(undoStepIndex([], new Set()), -1);
});

test('an entry is found again, also as a copy', () => {
  const own = entry({ n: 1 }, 'b'), alone = entry({ n: 2 });
  assert.equal(historyEntryIndex([entry({ n: 0 }, 'a'), own, alone], own), 1);
  assert.equal(historyEntryIndex([entry({ n: 0 }, 'a'), { ...own, n: 9 }], own), 1);
  assert.equal(historyEntryIndex([entry({ n: 0 }, 'a')], alone), -1);
  assert.equal(historyEntryIndex(undefined, own), -1);
});

test('later changes keep their entries, moved onto the document without the step; refused, the Redo steps are back', () => {
  const later = entry({ text: 'new', left: 1 }, 'drag'), redo = [entry({ text: 'new', left: 0 }, 'typed')];
  const past = pastWithLaterEntries({ below: [entry({ text: 'older' }, 'x')], later: [later],
    moved: state => ({ ...state, text: 'old' }), future: redo });
  assert.deepEqual(past, [entry({ text: 'older' }, 'x'), entry({ text: 'old', left: 1 }, 'drag')]);
  assert.equal(historyFutureWhenRefused(past[1]), redo);
  assert.equal(historyFutureWhenRefused(later), null);
  const refused = withoutOptimisticHistoryTransition({ historyPast: past, historyFuture: [], editVersion: 5 }, 'drag', { historyFuture: ['before the Undo'] });
  assert.deepEqual(refused.historyPast, [past[0]]);
  assert.equal(refused.historyFuture, redo);
});

test('a draft keeps one entry, above the change that landed while it was typed', () => {
  // States of two fields: the comment being typed and the line whose bold face was still loading.
  const moved = (state, before, after) => Object.fromEntries(Object.keys(state).map(key => [key, before[key] === after[key] ? state[key] : after[key]]));
  const now = () => ({ note: 'n', bold: true });
  const past = [entry({ note: null, bold: false }, 'insert'), entry({ note: '', bold: false }, 'draft'), entry({ note: 'n', bold: false }, 'bold')];
  const wanted = [past[0], entry({ note: '', bold: false }, 'bold'), entry({ note: '', bold: true }, 'draft')];
  assert.deepEqual(pastWithDraftOnTop(past, ['draft', undefined], now, moved), wanted);
  assert.equal(pastWithDraftOnTop(wanted, ['draft'], now, moved), wanted, 'on top already: nothing is copied');
  assert.equal(pastWithDraftOnTop(past, ['commit', ''], now, moved), past, 'another change');
  const redo = ['Redo steps'], [later] = pastWithLaterEntries({ below: [], later: [past[2]], moved: state => state, future: redo });
  assert.equal(historyFutureWhenRefused(pastWithDraftOnTop([past[1], later], ['draft'], now, moved)[0]), redo, 'refused, its Redo steps are still known');
});

test('a step closes only the field that was open when it was asked for', () => {
  const line = { type: 'sourceText', sourceId: 'a' }, box = { type: 'annotation', id: 'n' };
  const before = { textEdits: { a: { text: 'eins' } }, annotations: [{ id: 'n', text: 'neu' }] };
  const sameLine = { textEdits: { a: { text: 'eins' } }, annotations: [] };
  assert.equal(editingAfterHistoryStep(null, line, before, sameLine), null);
  assert.equal(editingAfterHistoryStep(line, line, before, sameLine), null);
  assert.equal(editingAfterHistoryStep({ ...line, draftText: 'x' }, line, before, sameLine), null, 'the same field, written anew');
  assert.equal(editingAfterHistoryStep(line, null, before, sameLine), line, 'opened since, not touched');
  assert.equal(editingAfterHistoryStep(line, box, before, sameLine), line);
  assert.deepEqual(editingAfterHistoryStep(line, null, before, { textEdits: {} }), { ...line, rebased: 1, rebasedText: undefined }, 'its text went back');
  const edited = { textEdits: { a: { text: 'eins', originalText: 'Zeile' } } };
  assert.equal(editingAfterHistoryStep(line, null, edited, { textEdits: {} }).rebasedText, 'Zeile', 'to the text of the file');
  assert.equal(editingAfterHistoryStep(line, null, edited, { textEdits: { a: { text: 'zwei', originalText: 'Zeile' } } }).rebasedText, undefined, 'its edit has the text');
  assert.equal(editingAfterHistoryStep({ ...line, rebased: 1 }, null, before, { textEdits: {} }).rebased, 2);
  assert.equal(editingAfterHistoryStep(box, null, before, sameLine), null, 'the step took the box away');
  assert.equal(editingAfterHistoryStep(box, null, { annotations: [] }, { annotations: [] }), box, 'a box made since');
});

test('the lines a step changed, with what the file has after it', () => {
  const edit = { text: 'Zeile neu', currentText: 'Zeile neu', originalText: 'Zeile', sourceX: 10, sourceY: 20, sourceW: 30, sourceH: 8, targetSourceW: 55, liveCommitted: { text: 'Zeile neu' } };
  const [[id, own]] = textLinesTakenBack({ textEdits: { a: edit, b: { text: 'x' } } }, { textEdits: { b: { text: 'x' } } });
  assert.deepEqual([id, own.text, own.currentText, own.liveCommitted, own.targetSourceW], ['a', 'Zeile', 'Zeile', undefined, 30]);
  assert.deepEqual(textLinesTakenBack({ textEdits: {} }, { textEdits: { a: edit } }), [['a', edit]], 'a Redo');
  assert.deepEqual(textLinesTakenBack({ textEdits: { a: { ...edit, text: 'Zeile', currentText: 'Zeile', fontWeight: '700' } } }, {}), [['a', undefined]], 'only its style');
  const gone = { ...edit, text: '', currentText: 'Zeile', deleted: true };
  assert.deepEqual(textLinesTakenBack({ textEdits: { a: gone } }, {}), [['a', undefined]], 'a deleted line is back');
  assert.deepEqual(textLinesTakenBack({ textEdits: { a: { ...gone, currentText: 'Zeile neu' } } }, {}), [['a', undefined]], 'also one that had been changed');
});

test('a refused step goes back together with the one before it: where to, and what Redo has then', () => {
  const past = [entry({ n: 0 }, 'a'), entry({ n: 1 }, 'b'), entry({ n: 2 }), entry({ n: 3 }, 'c')];
  assert.equal(togetherStepIndex(past, 1), 3);
  assert.equal(togetherStepIndex(past, 2), 1, 'a step of the editor alone lies between them');
  assert.equal(togetherStepIndex(past, 4), -1);
  assert.deepEqual(redoEntriesOf(past.slice(1), { n: 4 }), [entry({ n: 2 }, 'b'), entry({ n: 3 }), entry({ n: 4 }, 'c')]);
});

test('the entries of steps that went back together are the same after Undo, Redo and Undo', () => {
  const past = [entry({ n: 1 }, 'b'), entry({ n: 2 }), entry({ n: 3 }, 'c')], redo = redoEntriesOf(past, { n: 4 });
  assert.deepEqual(undoEntriesOf(redo, { n: 1 }), past);
  assert.equal(togetherRedoCount([...redo, entry({ n: 9 }, 'x')], 2), 3, 'the step of the editor alone among them');
  assert.equal(togetherRedoCount(redo, 0), 1);
  assert.equal(togetherRedoCount([], 2), 1);
});
