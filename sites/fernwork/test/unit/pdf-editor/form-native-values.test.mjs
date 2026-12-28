import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFormNativeStore, flushFormDrafts, formToggleHeldForPdfium, formValueDrawnByPdfium, formValueWrites, nativeFormValue,
  registerFormDraftFlusher, formValuesForExport, formWriteRefused, recoveredFormEntries,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-native-values.js';
import {
  formWidgetFontFace, formWidgetFromAnnotation, formWidgetObjectNumber,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';

const text = { name: 'name', kind: 'text', sourceValue: 'Ada' };
const box = { name: 'agree', kind: 'checkbox', sourceValue: 'false' };

test('a field is drawn by PDFium once its value is in a revision the page shows', () => {
  const store = createFormNativeStore();
  store.open('doc', 'doc:s1', true);
  // The file's own value: drawn as soon as the page shows any PDFium revision.
  assert.equal(formValueDrawnByPdfium(store.get(), 'doc', text, 'Ada', 0), true);
  assert.equal(formValueDrawnByPdfium(store.get(), 'doc', text, 'Ada', -1), false, 'no PDFium tiles yet');
  assert.equal(formValueDrawnByPdfium(store.get(), 'other', text, 'Ada', 3), false, 'another document');
  // An entered value: the box shows it until the revision that wrote it is on screen.
  assert.equal(formValueDrawnByPdfium(store.get(), 'doc', text, 'Grace', 3), false);
  store.written('doc', 'doc:s1', 'name', 'Grace', 4);
  assert.equal(nativeFormValue(store.get(), text), 'Grace');
  assert.equal(formValueDrawnByPdfium(store.get(), 'doc', text, 'Grace', 3), false);
  assert.equal(formValueDrawnByPdfium(store.get(), 'doc', text, 'Grace', 4), true);
  // A write of another session is not this one's.
  store.written('doc', 'doc:old', 'name', 'Old', 9);
  assert.equal(nativeFormValue(store.get(), text), 'Grace');
  store.open('doc', 'doc:s2', true);
  assert.equal(nativeFormValue(store.get(), text), 'Ada', 'a new session starts from the file');
  store.open('doc', 'doc:s2', false);
  assert.equal(formValueDrawnByPdfium(store.get(), 'doc', text, 'Ada', 2), false, 'session not ready');
});

test('a check box keeps its PDFium picture while its new state is written', () => {
  const store = createFormNativeStore();
  store.open('doc', 'doc:s1', true);
  assert.equal(formToggleHeldForPdfium(store.get(), 'doc', box, 'false', 1), true);
  assert.equal(formToggleHeldForPdfium(store.get(), 'doc', box, 'true', 1), false, 'not written: the box shows it');
  store.writing('doc', 'doc:s1', 'agree', 'true');
  assert.equal(formToggleHeldForPdfium(store.get(), 'doc', box, 'true', 1), true);
  store.written('doc', 'doc:s1', 'agree', 'true', 2);
  store.writing('doc', 'doc:s1', 'agree', null);
  assert.equal(formToggleHeldForPdfium(store.get(), 'doc', box, 'true', 1), true, 'written, tiles on the way');
});

test('writes: fields whose value differs from what PDFium holds, every written one after a history step', () => {
  const store = createFormNativeStore();
  store.open('doc', 'doc:s1', true);
  const byName = new Map([['name', [text]], ['agree', [box]]]);
  let values = { name: 'Grace' };
  const valueOf = widget => values[widget.name] ?? widget.sourceValue;
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf).map(write => [write.name, write.value]), [['name', 'Grace']]);
  store.written('doc', 'doc:s1', 'name', 'Grace', 2);
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf), []);
  values = {};
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf).map(write => [write.name, write.value]), [['name', 'Ada']],
    'Undo to the file value writes it back');
  values = { name: 'Grace' };
  store.forget('doc');
  assert.equal(store.get().stale, true);
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf).map(write => write.name), ['name']);
  store.fresh('doc');
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf), []);
});

test('writes: a text field in editing is written once it is left, Escape back to the file value writes nothing', () => {
  const store = createFormNativeStore();
  store.open('doc', 'doc:s1', true);
  const byName = new Map([['name', [text]], ['agree', [box]]]);
  let values = { name: 'Gr', agree: 'true' };
  const valueOf = widget => values[widget.name] ?? widget.sourceValue;
  store.editing('name');
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf).map(write => write.name), ['agree'],
    'only the field being typed in waits');
  values = { agree: 'true' };
  store.editing(null);
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf).map(write => write.name), ['agree'],
    'Escape restored the file value: PDFium keeps the file appearance');
  values = { name: 'Grace', agree: 'true' };
  assert.deepEqual(formValueWrites(store.get(), byName, valueOf).map(write => [write.name, write.value]),
    [['name', 'Grace'], ['agree', 'true']]);
  store.editing('name');
  store.open('doc', 'doc:s2', true);
  assert.equal(store.get().editing, 'name', 'a new session keeps the field in editing');
});

test('unload flushes every registered field draft once, until the field unregisters', () => {
  const flushed = [];
  const stopA = registerFormDraftFlusher(() => flushed.push('a'));
  const stopB = registerFormDraftFlusher(() => flushed.push('b'));
  flushFormDrafts();
  assert.deepEqual(flushed, ['a', 'b']);
  stopA();
  stopB();
  flushFormDrafts();
  assert.deepEqual(flushed, ['a', 'b']);
});

test('the field look comes from /DA and /MK', () => {
  const widget = formWidgetFromAnnotation({
    subtype: 'Widget', id: '12R', fieldType: 'Tx', fieldName: 'red', rect: [10, 10, 110, 30],
    defaultAppearanceData: { fontName: 'Cour', fontSize: 12, fontColor: new Uint8ClampedArray([217, 0, 0]) },
    backgroundColor: new Uint8ClampedArray([255, 255, 0]), borderColor: new Uint8ClampedArray([0, 0, 217]),
    borderStyle: { width: 2 },
  }, rect => rect);
  assert.deepEqual(widget.look, { textColor: '#d90000', backgroundColor: '#ffff00', borderColor: '#0000d9', borderWidth: 2,
    fontName: 'Cour' });
  assert.equal(formWidgetObjectNumber(widget), 12);
  assert.equal(formWidgetObjectNumber({ annotationId: 'designer-1' }), 0);
  const plain = formWidgetFromAnnotation({ subtype: 'Widget', id: '3R', fieldType: 'Tx', fieldName: 'p', rect: [0, 0, 50, 20] },
    rect => rect);
  assert.deepEqual(plain.look, { textColor: '#000000', backgroundColor: '', borderColor: '', borderWidth: 0, fontName: '' });
  assert.match(formWidgetFontFace('Cour').family, /Courier/);
  assert.match(formWidgetFontFace('TiRo').family, /Times/);
  assert.match(formWidgetFontFace('Helv').family, /Arial/);
  assert.equal(formWidgetFontFace('HeBo').weight, 700);
  assert.equal(formWidgetFontFace('TiIt').style, 'italic');
});

test('a multiple-selection list keeps all chosen values, one per line (formular4)', async () => {
  const { formFieldChoiceValues } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js');
  const list = formWidgetFromAnnotation({ subtype: 'Widget', id: '9R', fieldType: 'Ch', fieldName: 'list', rect: [0, 0, 100, 80],
    multiSelect: true, fieldValue: ['Beta', 'Delta'], options: [{ exportValue: 'Alpha' }, { exportValue: 'Beta' }, { exportValue: 'Delta' }] },
  rect => rect);
  assert.equal(list.multiSelect, true);
  assert.equal(list.sourceValue, 'Beta\nDelta');
  assert.deepEqual(formFieldChoiceValues(list.sourceValue), ['Beta', 'Delta']);
  const single = formWidgetFromAnnotation({ subtype: 'Widget', id: '10R', fieldType: 'Ch', fieldName: 'one', rect: [0, 0, 100, 80],
    fieldValue: ['Beta', 'Delta'], options: [] }, rect => rect);
  assert.equal(single.multiSelect, false);
  assert.equal(single.sourceValue, 'Beta');
});

test('a value PDFium refuses is not sent again until it changes', () => {
  assert.equal(formWriteRefused(new Error('PDFium could not fill in this form field.')), true);
  assert.equal(formWriteRefused({ code: 'unsupported-operation' }), true);
  assert.equal(formWriteRefused({ details: { code: 'character-without-font' } }), true);
  assert.equal(formWriteRefused({ details: { takenBack: true, originalMessage: 'Something else failed.' } }), false);
  const store = createFormNativeStore();
  store.open('doc', 'session', true);
  const widgets = new Map([['Name', [{ name: 'Name', sourceValue: 'old' }]]]);
  assert.equal(formValueWrites(store.get(), widgets, () => 'typed').length, 1);
  store.refused('doc', 'session', 'Name', 'typed');
  assert.equal(formValueWrites(store.get(), widgets, () => 'typed').length, 0);
  assert.equal(formValueWrites(store.get(), widgets, () => 'typed more').length, 1);
  store.open('doc', 'next session', true);
  assert.equal(formValueWrites(store.get(), widgets, () => 'typed').length, 1, 'a new session is asked again');
});

test('after reload a reset in the workspace still replaces the earlier journal value', () => {
  const change = (name, value, sourceValue, revision, status = 'committed') => ({
    status, committedRevision: revision, transaction: { commands: [{
      type: 'form.set-value', targetId: 'form-field:' + name, payload: { value, sourceValue },
    }] },
  });
  const held = recoveredFormEntries([
    change('name', 'Grace', 'Ada', 1), change('name', 'Eve', 'Ada', 2),
    change('name', 'Ada', 'Ada', 3, 'rejected'), change('size', 'L', '', 3),
    change('checked', 'false', 'true', 4), change('multi', 'A\nB', 'C', 5),
  ]);
  const store = createFormNativeStore();
  store.open('doc', 'doc:s1', false);
  store.open('doc', 'doc:s1', true, held);
  const widget = { name: 'name', sourceValue: 'Ada' };
  assert.equal(nativeFormValue(store.get(), widget), 'Eve');
  assert.deepEqual(formValueWrites(store.get(), new Map([['name', [widget]]]), field => field.sourceValue)
    .map(write => write.value), ['Ada']);
  // Before the field's page has been mounted or after an uncheckable radio was cleared by Undo,
  // the copy for export still needs the file's original choice. Empty strings count.
  assert.deepEqual(formValuesForExport({ checked: 'false', multi: 'A\nC', more: 'D' }, held),
    { name: 'Ada', size: '', multi: 'A\nC', more: 'D' });
  assert.deepEqual(formValuesForExport({}, recoveredFormEntries([change('name', 'Ada', 'Ada', 6)])), {});
  assert.deepEqual(formValuesForExport({}, recoveredFormEntries([change('legacy', 'L', undefined, 7)])), {});
  assert.deepEqual(formValuesForExport({ name: 'Ada' }, null), { name: 'Ada' });
});
