import test from 'node:test';
import assert from 'node:assert/strict';
import * as PDFLib from 'pdf-lib';
import { editPdfForm, formFieldNameIdentity, formFieldNamesCompatible, remapFormSnapshotBindings } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-designer.js';

const rect = { x: 72, y: 650, width: 180, height: 28 };
async function fixture() {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawText('Original searchable contract');
  const field = pdf.getForm().createTextField('existing');
  field.setText('Keep this value'); field.addToPage(page, { x: 72, y: 500, width: 200, height: 25 });
  return pdf.save({ useObjectStreams: false });
}

test('author fields, rename/move/change choices/delete while retaining existing page content and values', async () => {
  let bytes = await fixture();
  for (const kind of ['text', 'multiline', 'checkbox', 'dropdown', 'radio']) {
    const edited = await editPdfForm(PDFLib, bytes, { action: 'create', name: kind, kind, pageIndex: 0, rect,
      tooltip: 'Kundenangabe', required: true, options: 'Yes\nNo', radioRects: [rect, { ...rect, y: 610 }] });
    bytes = edited.bytes;
  }
  let pdf = await PDFLib.PDFDocument.load(bytes);
  assert.equal(pdf.getForm().getFields().length, 6);
  assert.equal(pdf.getForm().getTextField('existing').getText(), 'Keep this value');
  assert.equal(pdf.getForm().getTextField('multiline').isMultiline(), true);
  assert.deepEqual(pdf.getForm().getDropdown('dropdown').getOptions(), ['Yes', 'No']);
  assert.deepEqual(pdf.getForm().getRadioGroup('radio').getOptions(), ['Yes', 'No']);
  assert.equal(pdf.getForm().getField('text').isRequired(), true);
  bytes = (await editPdfForm(PDFLib, bytes, { action: 'update', originalName: 'text', name: 'renamed',
    pageIndex: 0, rect: { ...rect, x: 90 }, tooltip: 'New label' })).bytes;
  pdf = await PDFLib.PDFDocument.load(bytes);
  assert.equal(pdf.getForm().getFieldMaybe('text'), undefined);
  assert.equal(pdf.getForm().getField('renamed').acroField.getWidgets()[0].getRectangle().x, 90);
  assert.equal(pdf.getForm().getField('renamed').isRequired(), false);
  bytes = (await editPdfForm(PDFLib, bytes, { action: 'delete', originalName: 'renamed' })).bytes;
  pdf = await PDFLib.PDFDocument.load(bytes);
  assert.equal(pdf.getForm().getFields().length, 5);
  for (const page of pdf.getPages()) for (const ref of page.node.Annots().asArray()) assert.ok(pdf.context.lookup(ref));
});

test('rejects duplicate names and invalid choices without mutating input', async () => {
  const bytes = await fixture();
  const original = bytes.slice();
  await assert.rejects(editPdfForm(PDFLib, bytes, { action: 'create', name: 'existing', kind: 'text', pageIndex: 0, rect }), /already exists/);
  await assert.rejects(editPdfForm(PDFLib, bytes, { action: 'create', name: 'choice', kind: 'dropdown', pageIndex: 0, rect, options: 'Only one' }), /two distinct/);
  assert.deepEqual(bytes, original);
});

test('matches native duplicate field suffixes across PDF.js and pdf-lib decoding', () => {
  assert.equal(formFieldNameIdentity('approval 捯灹′'), formFieldNameIdentity('approval\u2028捯灹′�'));
  assert.equal(formFieldNamesCompatible('approval 捯灹′', 'approval\u2028捯灹′�'), true);
  assert.equal(formFieldNamesCompatible('account owner', 'accountowner'), false);
});

test('remaps annotation bindings on deleting widgets without changing page-object bindings', () => {
  assert.deepEqual(remapFormSnapshotBindings([
    { kind: 'annotation', pageIndex: 0, locator: { annotationIndex: 2 }, stableId: 'comment' },
    { kind: 'annotation', pageIndex: 0, locator: { annotationIndex: 1 }, stableId: 'deleted' },
    { kind: 'text', stableId: 'text' },
  ], [[0, -1, 1]]), [
    { kind: 'annotation', pageIndex: 0, locator: { annotationIndex: 1 }, stableId: 'comment' },
    { kind: 'text', stableId: 'text' },
  ]);
});

test('resizing one widget leaves other custom appearance streams untouched', async () => {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const field = pdf.getForm().createTextField('shared'); field.setText('Shared value');
  field.addToPage(page, { x: 30, y: 600, width: 140, height: 22, textColor: PDFLib.rgb(1, 0, 0) });
  field.addToPage(page, { x: 30, y: 500, width: 140, height: 22, textColor: PDFLib.rgb(0, 0, 1) });
  const widgets = field.acroField.getWidgets();
  const targetRef = pdf.context.enumerateIndirectObjects().find(([, object]) => object === widgets[1].dict)[0];
  const customAppearance = pdf.context.register(pdf.context.flateStream('q 0 0.6 0 rg 0 0 140 22 re f Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 140, 22], Resources: {},
  }));
  widgets[0].setNormalAppearance(customAppearance);
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  const before = await PDFLib.PDFDocument.load(bytes);
  const beforeWidget = before.getForm().getField('shared').acroField.getWidgets()[0];
  const beforeAppearance = before.context.lookup(beforeWidget.getNormalAppearance()).contents.slice();
  const edited = await editPdfForm(PDFLib, bytes, { action: 'update', originalName: 'shared', name: 'shared',
    annotationId: `${targetRef.objectNumber}R`, pageIndex: 0, rect: { x: 30, y: 500, width: 220, height: 30 } });
  const after = await PDFLib.PDFDocument.load(edited.bytes);
  const afterWidgets = after.getForm().getField('shared').acroField.getWidgets();
  assert.deepEqual(after.context.lookup(afterWidgets[0].getNormalAppearance()).contents, beforeAppearance);
  assert.equal(afterWidgets[1].getRectangle().width, 220);
});

// formular3: a field's look and options as PDF-XChange's field properties set them.
test('field properties: /DA with the font in /DR, /Q, /MK, /BS, /F, read-only, max length, comb and /DV', async () => {
  const bytes = await fixture();
  const edited = await editPdfForm(PDFLib, bytes, { action: 'update', originalName: 'existing', name: 'existing', pageIndex: 0,
    rect: { x: 72, y: 500, width: 200, height: 25 }, appearance: {
      font: 'CoBo', fontSize: 0, textColor: '#cc0000', align: 'right', borderColor: '#0000cc', borderWidth: 2,
      borderStyle: 'dashed', fillColor: '#ffff00', visibility: 'noprint', readOnly: true, maxLength: 20, comb: true,
      defaultValue: 'Default',
    } });
  const { PDFName, PDFDict, PDFArray, PDFNumber } = PDFLib;
  const pdf = await PDFLib.PDFDocument.load(edited.bytes);
  const form = pdf.getForm();
  const field = form.getTextField('existing');
  const widget = field.acroField.getWidgets()[0];
  assert.equal(String(widget.getDefaultAppearance()), '/CoBo 0 Tf 0.8 0 0 rg');
  const fonts = form.acroForm.dict.lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
  assert.equal(String(fonts.lookup(PDFName.of('CoBo'), PDFDict).get(PDFName.of('BaseFont'))), '/Courier-Bold');
  assert.equal(field.acroField.dict.lookup(PDFName.of('Q'), PDFNumber).asNumber(), 2);
  const mk = widget.dict.lookup(PDFName.of('MK'), PDFDict);
  assert.deepEqual(mk.lookup(PDFName.of('BC'), PDFArray).asArray().map(value => value.asNumber()), [0, 0, 0.8]);
  assert.deepEqual(mk.lookup(PDFName.of('BG'), PDFArray).asArray().map(value => value.asNumber()), [1, 1, 0]);
  const bs = widget.dict.lookup(PDFName.of('BS'), PDFDict);
  assert.equal(bs.lookup(PDFName.of('W'), PDFNumber).asNumber(), 2);
  assert.equal(String(bs.get(PDFName.of('S'))), '/D');
  assert.equal(widget.dict.lookup(PDFName.of('F'), PDFNumber).asNumber(), 0);
  assert.equal(field.isReadOnly(), true);
  assert.equal(field.getMaxLength(), 20);
  assert.equal(field.isCombed(), true);
  assert.equal(field.acroField.dict.lookup(PDFName.of('DV')).decodeText(), 'Default');
  // The text field's widget lost its appearance: PDFium draws the new one (regenerateFormAppearances).
  assert.equal(widget.dict.get(PDFName.of('AP')), undefined);
  assert.equal(edited.regenerate.length, 1);
  // No fill, no border: the entries go.
  const plain = await editPdfForm(PDFLib, edited.bytes, { action: 'update', originalName: 'existing', name: 'existing', pageIndex: 0,
    rect: { x: 72, y: 500, width: 200, height: 25 }, appearance: { borderColor: '', fillColor: '' } });
  const plainMk = (await PDFLib.PDFDocument.load(plain.bytes)).getForm().getTextField('existing').acroField.getWidgets()[0]
    .dict.lookup(PDFName.of('MK'), PDFDict);
  assert.equal(plainMk.get(PDFName.of('BC')), undefined);
  assert.equal(plainMk.get(PDFName.of('BG')), undefined);
});
