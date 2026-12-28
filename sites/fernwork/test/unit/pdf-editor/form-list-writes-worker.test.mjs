import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { formWriteRefused } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-native-values.js';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

async function list(t) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([230, 160]);
  const list = pdf.getForm().createOptionList('items');
  list.addOptions(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  list.enableMultiselect();
  list.select('B');
  list.addToPage(sheet, { x: 30, y: 30, width: 160, height: 79, font: await pdf.embedFont(StandardFonts.Helvetica) });
  list.setFontSize(12);
  list.acroField.dict.set(PDFName.of('TI'), PDFNumber.of(1));
  const objectNumber = sheet.node.Annots().get(0).objectNumber;
  const worker = await nativeAnnotationWorker(t);
  const session = worker.open(await pdf.save());
  return {
    api: worker.pdfium,
    apply: () => worker.apply(session, [{ type: 'form.set-value', targetId: 'form-field:items',
      payload: { kind: 'choice', value: 'G\nH', optionIndexes: [6, 7], objectNumber, pageIndex: 0 } }]),
    read: async () => (await PDFDocument.load(new Uint8Array(worker.save(session)))).getForm().getOptionList('items'),
  };
}

test('the first and last selected row are both fully visible when the group fits', async t => {
  const { apply, read } = await list(t);
  await apply();
  const field = await read();
  assert.deepEqual(field.getSelected(), ['G', 'H']);
  assert.equal(field.acroField.dict.lookup(PDFName.of('TI'), PDFNumber).asNumber(), 3);
});

test('if the list loses focus halfway through the selection, the intermediate choice is rolled back', async t => {
  const { api, apply, read } = await list(t);
  const focus = api.FORM_SetFocusedAnnot;
  let calls = 0;
  api.FORM_SetFocusedAnnot = (...args) => ++calls === 2 ? false : focus(...args);
  await assert.rejects(apply(), error => error.details?.takenBack === true && formWriteRefused(error));
  const field = await read();
  assert.deepEqual(field.getSelected(), ['B']);
  assert.equal(field.acroField.dict.lookup(PDFName.of('TI'), PDFNumber).asNumber(), 1);
});
