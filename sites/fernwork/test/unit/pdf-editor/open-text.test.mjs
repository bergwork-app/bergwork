import assert from 'node:assert/strict';
import test from 'node:test';

import { createOpenTexts, openTextApplies } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/open-text.js';

const entry = (draftText, key = 'line') => ({ key, pageId: 'p', draftText, before: 'Old', retry: { sourceId: key, edit: { text: draftText } } });
function setup({ held = () => false } = {}) {
  const rows = new Map();
  const log = [];
  const store = {
    saveOpenText: async (id, value) => { log.push(value?.draftText ?? null); if (value) rows.set(id, value); else rows.delete(id); },
    loadOpenText: async id => rows.get(id) || null,
  };
  return { rows, log, texts: createOpenTexts({ store, held }) };
}
const fieldWith = value => ({ isConnected: true, value, openTextDraft() { return this.value === 'Old' ? null : entry(this.value); } });

test('the words are kept while the field is open and go once the document has them', async () => {
  const { rows, texts } = setup();
  const field = fieldWith('Old and new');
  const runtime = { pendingInputs: new Set(), pendingCommits: new Set() };
  await texts.note('a', field, runtime);
  await texts.settle('a');
  assert.equal(rows.get('a').draftText, 'Old and new', 'still open');
  // The field closes; its commit is still on its way, and a second one follows it.
  field.isConnected = false;
  let landed, second;
  const next = new Promise(resolve => { second = resolve; }).finally(() => runtime.pendingCommits.delete(next));
  const commit = new Promise(resolve => { landed = resolve; }).finally(() => { runtime.pendingCommits.add(next); runtime.pendingInputs.delete(commit); });
  runtime.pendingInputs.add(commit);
  const settled = texts.settle('a');
  landed();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(rows.size, 1, 'not before the document has them');
  second();
  await settled;
  assert.equal(rows.size, 0);
});

test('a field set back or emptied keeps nothing, and storage that fails does not reach the typing', async () => {
  const { rows, texts } = setup();
  const field = fieldWith('Old!');
  await texts.note('a', field, null);
  field.value = 'Old';
  await texts.note('a', field, null);
  assert.equal(rows.size, 0);
  field.value = 'Old?';
  await texts.note('a', field, null);
  field.value = '';
  await texts.note('a', field, null);
  assert.equal(rows.size, 0);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const broken = createOpenTexts({ store: { saveOpenText() { throw new Error('blocked'); }, loadOpenText() { throw new Error('blocked'); } } });
    await broken.note('a', fieldWith('New'), null);
    assert.equal(await createOpenTexts({ store: { saveOpenText() {}, loadOpenText() { throw new Error('blocked'); } } }).stored('a'), null);
  } finally { console.warn = warn; }
});

test('a refused text stays until it is discarded, per document', async () => {
  const refused = new Set(['a:line']);
  const { rows, texts } = setup({ held: (id, key) => refused.has(`${id}:${key}`) });
  const field = fieldWith('Refused');
  await texts.note('a', field, null);
  field.isConnected = false;
  const other = fieldWith('Other');
  await texts.note('b', other, null);
  other.isConnected = false;
  await texts.settleAll();
  assert.deepEqual([...rows.keys()], ['a']);
  refused.clear();
  await texts.settleAll();
  assert.equal(rows.size, 0);
});

test('the words of this run come before those of the last one', async () => {
  const { rows, texts } = setup();
  rows.set('a', entry('Last run'));
  assert.equal((await texts.stored('a')).draftText, 'Last run');
  await texts.note('a', fieldWith('This run'), null);
  assert.equal(await texts.stored('a'), null);
  await texts.drop('a');
  assert.equal(rows.size, 0);
});

test('words are written back only where the text they replace still stands', () => {
  const doc = { pages: [{ id: 'p' }], textEdits: {}, annotations: [{ id: 'box', text: 'Old' }, { id: 'rect', shapeText: { text: 'Old' } }] };
  const line = entry('New');
  assert.equal(openTextApplies(doc, line), true, 'a line nobody changed');
  assert.equal(openTextApplies({ ...doc, textEdits: { line: { text: 'Old' } } }, line), true);
  assert.equal(openTextApplies({ ...doc, textEdits: { line: { text: 'Old', currentText: 'New' } } }, line), false, 'it has them already');
  assert.equal(openTextApplies(doc, { ...line, edited: true }), false, 'the earlier change is gone');
  assert.equal(openTextApplies({ ...doc, pages: [] }, line), false);
  const of = (id, patch, inserts = false) => ({ ...line, key: id, retry: { annotation: { id }, patch, inserts } });
  assert.equal(openTextApplies(doc, of('box', { text: 'New' })), true);
  assert.equal(openTextApplies(doc, of('rect', { shapeText: { text: 'New' } })), true);
  assert.equal(openTextApplies(doc, of('new', { text: 'New' }, true)), true, 'a box that was never written');
  assert.equal(openTextApplies(doc, of('gone', { text: 'New' })), false);
  assert.equal(openTextApplies(doc, { key: 'x', pageId: 'p' }), false);
});
