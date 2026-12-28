import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';

import { shownFieldText, updateFieldAppearancesMasked } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-field-appearance.js';

async function appearanceText(field) {
  const [widget] = field.acroField.getWidgets();
  const normal = widget.getAppearances()?.normal;
  const stream = normal instanceof PDFLib.PDFRef ? field.doc.context.lookup(normal) : normal;
  const raw = stream?.getContentsString ? stream.getContentsString()
    : new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(stream).decode());
  // Shown text is written as hex strings in the font's encoding (<78797A…> Tj): decode them.
  return raw.replace(/<([0-9A-Fa-f]+)>/g, (_, hex) => hex.match(/../g).map(byte => String.fromCharCode(parseInt(byte, 16))).join(''));
}

async function formWith(password) {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
  const field = pdf.getForm().createTextField('secret');
  field.addToPage(page, { x: 20, y: 100, width: 200, height: 24, font });
  if (password) field.enablePassword();
  field.setText('xyz123');
  return { field, font };
}

test('a password field is drawn masked and keeps its value', async () => {
  const { field, font } = await formWith(true);
  assert.equal(updateFieldAppearancesMasked(PDFLib, field, font), true);
  const shown = await appearanceText(field);
  assert.ok(!shown.includes('xyz123'), 'the plain value is not in the picture');
  assert.match(shown, /\*{6}/, 'six asterisks are drawn');
  assert.equal(field.getText(), 'xyz123');
});

test('an ordinary text field keeps its plain picture', async () => {
  const { field, font } = await formWith(false);
  updateFieldAppearancesMasked(PDFLib, field, font);
  assert.match(await appearanceText(field), /xyz123/);
});

test('without the masked provider the picture is dropped, never drawn plain', async () => {
  const { field, font } = await formWith(true);
  const withoutProvider = { ...PDFLib, defaultTextFieldAppearanceProvider: undefined };
  assert.equal(updateFieldAppearancesMasked(withoutProvider, field, font), false);
  assert.equal(field.acroField.getWidgets()[0].dict.get(PDFLib.PDFName.of('AP')), undefined);
});

test('shown text counts characters, not code units', () => {
  assert.equal(shownFieldText('äß€', true), '***');
  assert.equal(shownFieldText('abc', false), 'abc');
});

test('an editable dropdown draws the display label for export/display pairs and free text verbatim', async () => {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
  const field = pdf.getForm().createDropdown('land');
  field.acroField.setOptions([
    { value: PDFLib.PDFHexString.fromText('DE'), display: PDFLib.PDFHexString.fromText('Deutschland') },
    { value: PDFLib.PDFHexString.fromText('AT'), display: PDFLib.PDFHexString.fromText('Oesterreich') },
  ]);
  field.enableEditing();
  field.addToPage(page, { x: 20, y: 100, width: 200, height: 24, font });

  field.acroField.dict.set(PDFLib.PDFName.of('V'), PDFLib.PDFHexString.fromText('AT'));
  field.acroField.dict.set(PDFLib.PDFName.of('I'), pdf.context.obj([1]));
  assert.equal(updateFieldAppearancesMasked(PDFLib, field, font), true);
  assert.match(await appearanceText(field), /Oesterreich/);
  assert.equal(field.acroField.dict.get(PDFLib.PDFName.of('V')).decodeText(), 'AT');

  field.select('Liechtenstein', false);
  assert.equal(updateFieldAppearancesMasked(PDFLib, field, font), true);
  assert.match(await appearanceText(field), /Liechtenstein/);
  assert.equal(field.acroField.dict.get(PDFLib.PDFName.of('V')).decodeText(), 'Liechtenstein');
  assert.equal(field.acroField.dict.get(PDFLib.PDFName.of('I')), undefined);
});
