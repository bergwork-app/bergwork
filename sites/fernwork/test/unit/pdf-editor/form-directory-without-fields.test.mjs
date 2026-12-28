// A document with form fields but no form directory gets an empty one from a text box (interne Notiz loose-form-fields-after-a-text-box).
// A value for a loose field then still belongs to the form layer; PDFium took it and drew nothing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

import { annotationSet, nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

const { PDFDocument, PDFName, StandardFonts } = createRequire(path.resolve(import.meta.dirname, '../../../package.json'))('pdf-lib');
const N = PDFName.of;

/** Two pages with a text field each; `listed` names the fields the form directory lists (null: no directory). */
async function opened(t, listed) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), form = doc.getForm(), refs = {};
  for (const name of ['one', 'two']) {
    const page = doc.addPage([300, 200]), field = form.createTextField(name);
    field.addToPage(page, { x: 20, y: 80, width: 200, height: 28, font });
    refs[name] = page.node.Annots().get(0).objectNumber;
  }
  const directory = doc.catalog.lookup(N('AcroForm'));
  if (listed) directory.set(N('Fields'), doc.context.obj(form.getFields().filter(field => listed.includes(field.getName())).map(field => field.ref)));
  else doc.catalog.delete(N('AcroForm'));
  const worker = await nativeAnnotationWorker(t), session = worker.open(new Uint8Array(await doc.save({ updateFieldAppearances: false })));
  const fill = (name, pageIndex) => worker.apply(session, [{ type: 'form.set-value', targetId: `form-field:${name}`,
    payload: { pageIndex, objectNumber: refs[name], kind: 'text', value: 'Hallo' } }]);
  const textBox = () => worker.apply(session, [annotationSet('annotation:box', { subtype: 3, subtypeName: 'freetext',
    bounds: { left: 20, bottom: 20, right: 140, top: 60 }, contents: 'Notiz', fontSize: 12, fontFamily: 4, fontColor: '#000000',
    backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0, opacity: 1 })]);
  return { fill, textBox, formType: () => worker.pdfium.FPDF_GetFormType(session.documentHandle) };
}
const refused = error => error.code === 'unsupported-operation';

test('a loose field is refused before and after a text box brought an empty form directory', async t => {
  const { fill, textBox, formType } = await opened(t, null);
  await assert.rejects(fill('one', 0), refused);
  assert.equal(formType(), 0);
  await textBox();
  assert.equal(formType(), 1, 'the text box wrote a directory');
  await assert.rejects(fill('one', 0), refused);
  await assert.rejects(fill('two', 1), refused);
});

test('the fields of a form are filled in as before, with a text box too', async t => {
  const { fill, textBox } = await opened(t, ['one', 'two']);
  await textBox();
  assert.equal((await fill('one', 0)).effects[0].value, 'Hallo');
  assert.equal((await fill('two', 1)).effects[0].value, 'Hallo');
});

test('a field missing in a directory that lists others is still filled in', async t => {
  const { fill } = await opened(t, ['two']);
  assert.equal((await fill('one', 0)).effects[0].value, 'Hallo');
});
