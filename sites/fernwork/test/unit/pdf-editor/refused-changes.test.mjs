// A change PDFium did not take never goes missing unnoticed (model/refused-changes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  carriesTypedText, carryRefusedTexts, dropRefusedText, forgetFailedChange, journalReaches, keepRefusedText, lineOfRefusedText, noteFailedChange, refusalReason, refusedTextOf, savedWithoutNotice, takeFailedChanges,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/refused-changes.js';

test('the newest text of a line replaces the one kept before; another line keeps its own', () => {
  const entry = (key, draftText, documentId = 'd') => ({ key, documentId, draftText, retry: {} });
  let list = [entry('a', 'one'), entry('b', 'two')].reduce(keepRefusedText, []);
  list = keepRefusedText(list, entry('a', 'one more'));
  assert.deepEqual(list.map(item => item.draftText), ['one more', 'two']);
  assert.equal(refusedTextOf(list, 'other', 'a'), null);
  assert.deepEqual(dropRefusedText(list, 'd', 'a').map(item => item.key), ['b']);
  assert.equal(dropRefusedText(list, 'd', 'c'), list, 'nothing to drop: the same list, no render');
});

test('typed text is a text that differs from the one before; a style or a move is not', () => {
  assert.equal(carriesTypedText({ text: 'ab' }, { text: 'a' }), true);
  assert.equal(carriesTypedText({ text: 'ab' }, null), true);
  assert.equal(carriesTypedText({ text: 'ab', fontWeight: '700' }, { currentText: 'ab', text: 'a' }), false);
  assert.equal(carriesTypedText({ fontWeight: '700' }, { text: 'a' }), false);
});

test('a refused change is named by one file; copies, cancelled runs and commands without effect by none', () => {
  const failure = new Error('refused');
  noteFailedChange('d', failure);
  noteFailedChange('d', failure);
  noteFailedChange('d', Object.assign(new Error('stopped'), { name: 'AbortError' }));
  noteFailedChange('d', Object.assign(new Error('nothing to do'), { noNativeChange: true }));
  const copy = new Error('copy');
  noteFailedChange('d', copy);
  forgetFailedChange('d', copy);
  const failed = takeFailedChanges('d');
  assert.deepEqual(failed, [failure]);
  assert.deepEqual(takeFailedChanges('d'), []);
  assert.equal(savedWithoutNotice('PDF saved', failed, error => error.message),
    'PDF saved, but one change is not in it, because it could not be applied: refused');
  assert.equal(savedWithoutNotice('PDF saved', [], String), '');
});

test('a kept text says why it was refused, but no technical reason', () => {
  const font = 'This text uses Carlito, a font built into Fernwork, and it could not be loaded (are you offline?).';
  assert.equal(refusalReason(new Error(font)), font);
  assert.match(refusalReason(new Error('No font in Fernwork has the character “🚧”. Remove it and try again.')), /“🚧”/u);
  const { warn } = console;
  console.warn = () => {};
  try { assert.equal(refusalReason(new Error('PDFium refused the transaction.')), ''); } finally { console.warn = warn; }
  assert.equal(refusalReason(null), '');
});

test('a kept text goes with the reopened PDF to its page, and only to a line that is there once', () => {
  const oldDoc = { id: 'old', pages: [{ id: 'o1' }, { id: 'o2' }] }, newDoc = { id: 'new', pages: [{ id: 'n1' }, { id: 'n2' }] };
  const line = { key: 'o2:txt:native:x', documentId: 'old', draftText: 'A new', pageId: 'o2', before: 'A', retry: { sourceId: 'o2:txt:native:x' } };
  const inserted = { key: 'i', documentId: 'old', draftText: 'box', pageId: 'o1', retry: { annotation: {}, inserts: true } };
  const changed = { key: 'c', documentId: 'old', draftText: 'note', pageId: 'o1', retry: { annotation: {}, inserts: false } };
  const gone = { key: 'g', documentId: 'old', draftText: 'lost page', pageId: 'other', retry: { sourceId: 'g' } };
  const other = { key: 'z', documentId: 'third', draftText: 'z', retry: {} };
  const carried = carryRefusedTexts([line, inserted, changed, gone, other], oldDoc, newDoc);
  assert.deepEqual(carried.map(item => [item.documentId, item.pageId, item.placeUnsure]),
    [['new', 'n2', false], ['new', 'n1', false], ['new', 'n1', true], ['new', '', true], ['third', undefined, undefined]]);
  assert.equal(lineOfRefusedText(line, [{ str: 'A' }, { str: 'B' }]).str, 'A');
  assert.equal(lineOfRefusedText(line, [{ str: 'A' }, { str: 'A' }]), null);
  assert.equal(lineOfRefusedText({ ...line, before: '' }, [{ str: '' }]), null);
});

test('reloading is offered only when the recorded changes reach the revision on screen', () => {
  const entry = (committedRevision, status = 'committed') => ({ committedRevision, status });
  assert.equal(journalReaches({ entries: [entry(1), entry(2)] }, 2), true);
  assert.equal(journalReaches({ entries: [entry(4)], checkpointRevision: 3 }, 4), true);
  assert.equal(journalReaches({ entries: [], checkpointRevision: 3 }, 3), true);
  assert.equal(journalReaches({ entries: [entry(1), entry(2, 'pending')] }, 2), false, 'the last change was not recorded');
  assert.equal(journalReaches(null, 2), false);
});
