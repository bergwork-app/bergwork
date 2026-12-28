import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';

import * as appearances from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-field-appearance.js';
import { formFieldChoiceValues, FORM_CHECKED, FORM_UNCHECKED, normalizeFormValues } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';
import { formFieldNamesCompatible } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-designer.js';

const shellSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

function shellFormFill() {
  const start = shellSource.indexOf('function removeXfaFormData(pdf) {');
  const end = shellSource.indexOf('\nasync function pdfBytesWithFormValues(', start);
  assert.ok(start >= 0 && end > start, 'applyFormValuesToPdf not found in the shell');
  // The form directory helpers it uses: from pageWidgetEntries up to the function after repairAcroFormFromPageWidgets.
  const helpersStart = shellSource.indexOf('function pageWidgetEntries(pdf) {');
  const helpersEnd = shellSource.indexOf('\nasync function pdfConsolidationFidelityRisks(', helpersStart);
  assert.ok(helpersStart >= 0 && helpersEnd > helpersStart, 'the form directory helpers were not found in the shell');
  return new Function('PDFLib', 'FORM_CHECKED', 'FORM_UNCHECKED', 'normalizeFormValues', 'formFieldNamesCompatible',
    'formFieldChoiceValues', 'updateFieldAppearancesMasked', 'selectListRows', 'lookupPdfObject', `${shellSource.slice(helpersStart, helpersEnd)}\n${shellSource.slice(start, end)}\nreturn applyFormValuesToPdf;`)(
    PDFLib, FORM_CHECKED, FORM_UNCHECKED, normalizeFormValues, formFieldNamesCompatible,
    formFieldChoiceValues, appearances.updateFieldAppearancesMasked, appearances.selectListRows,
    (pdf, object) => (object ? pdf.context.lookup(object) || null : null),
  );
}

// Two pages, each with its own field dictionary named "Text Box 1", as a
// copied page or qpdf's shared-annotation test files have them.
async function pdfWithTwoSameNamedFields() {
  const pdf = await PDFLib.PDFDocument.create();
  const first = pdf.addPage([300, 200]);
  const second = pdf.addPage([300, 200]);
  pdf.getForm().createTextField('Text Box 1').addToPage(first, { x: 20, y: 120, width: 200, height: 24 });
  const { context } = pdf;
  const name = key => PDFLib.PDFName.of(key);
  const original = pdf.getForm().getTextField('Text Box 1').acroField.dict;
  const copy = original.clone(context);
  copy.set(name('P'), second.ref);
  const copyRef = context.register(copy);
  second.node.set(name('Annots'), context.obj([copyRef]));
  pdf.getForm().acroForm.dict.lookup(name('Fields'), PDFLib.PDFArray).push(copyRef);
  return PDFLib.PDFDocument.load(await pdf.save());
}

test('a value goes into every field that shares its fully qualified name', async () => {
  const applyFormValuesToPdf = shellFormFill();
  const pdf = await pdfWithTwoSameNamedFields();
  const fields = pdf.getForm().getFields().filter(field => field.getName() === 'Text Box 1');
  assert.equal(fields.length, 2);
  assert.equal(applyFormValuesToPdf(pdf, { 'Text Box 1': 'filled' }), true);
  const back = await PDFLib.PDFDocument.load(await pdf.save({ updateFieldAppearances: false }));
  const values = back.getForm().getFields().filter(field => field.getName() === 'Text Box 1').map(field => field.getText());
  assert.deepEqual(values, ['filled', 'filled']);
});

test('a value entered on a page whose document has no form directory gets one', async () => {
  const applyFormValuesToPdf = shellFormFill();
  const name = key => PDFLib.PDFName.of(key);
  const pdf = await PDFLib.PDFDocument.create();
  for (const title of ['Name', 'Town']) {
    const page = pdf.addPage([300, 200]);
    page.node.set(name('Annots'), pdf.context.obj([pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', F: 4,
      T: PDFLib.PDFString.of(title), V: PDFLib.PDFString.of('before'), DA: PDFLib.PDFString.of('/Helv 12 Tf 0 g'), Rect: [20, 120, 220, 144] }))]));
  }
  assert.equal(applyFormValuesToPdf(pdf, { Elsewhere: 'x' }), false, 'no such field: the bytes stay as they are');
  assert.equal(applyFormValuesToPdf(pdf, { Town: 'Musterstadt' }), true);
  const saved = await PDFLib.PDFDocument.load(await pdf.save({ updateFieldAppearances: false }));
  assert.deepEqual(saved.getForm().getFields().map(field => [field.getName(), field.getText()]), [['Name', 'before'], ['Town', 'Musterstadt']]);
});

for (const indices of [[7], [6, 7], [1, 3], []]) {
  test(`the export fallback shows the chosen list rows (${indices}) from the stored top row`, async () => {
    const pdf = await PDFLib.PDFDocument.create();
    const page = pdf.addPage([340, 300]);
    const field = pdf.getForm().createOptionList('places');
    field.enableMultiselect();
    const labels = ['Lorem', 'Ipsum', 'Dolor', 'Sit', 'Amet', 'Consectetur', 'Adipiscing', 'Elit'];
    field.acroField.setOptions(labels.map((label, index) => ({
      value: PDFLib.PDFHexString.fromText('id' + index), display: PDFLib.PDFHexString.fromText(label),
    })));
    field.addToPage(page, { x: 40, y: 120, width: 160, height: 79 });
    field.setFontSize(12);
    const dict = field.acroField.dict;
    const name = key => PDFLib.PDFName.of(key);
    dict.set(name('TI'), PDFLib.PDFNumber.of(1));
    const values = indices.map(index => 'id' + index);
    assert.equal(shellFormFill()(pdf, { places: values.join('\n') }), true);
    assert.deepEqual(field.getSelected(), values);
    assert.deepEqual(dict.lookupMaybe(name('I'), PDFLib.PDFArray)?.asArray().map(Number) ?? [], indices);
    const top = dict.lookup(name('TI'), PDFLib.PDFNumber).asNumber();
    assert.equal(top, indices.includes(7) ? 3 : 1);
    const saved = await PDFLib.PDFDocument.load(await pdf.save({ updateFieldAppearances: false }));
    const [widget] = saved.getForm().getOptionList('places').acroField.getWidgets();
    const stream = saved.context.lookup(widget.getAppearances().normal);
    const content = Buffer.from(PDFLib.decodePDFRawStream(stream).decode()).toString('latin1');
    const printed = [...content.matchAll(/([\d.-]+) Tm\s+<([\dA-Fa-f]+)> Tj/gu)].filter(match => Number(match[1]) > 0)
      .map(match => Buffer.from(match[2], 'hex').toString('latin1'));
    assert.equal(printed[0], labels[top]);
    for (const index of indices) assert.ok(printed.includes(labels[index]));
  });
}
