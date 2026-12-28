import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { completeEmptyAcroFormForExport } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/empty-acroform-export.js';

const name = PDFLib.PDFName.of;
async function fixture() {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([300, 400]);
  const form = pdf.context.obj({ DA: PDFLib.PDFString.of('/Helv 12 Tf 0 g'), DR: {} });
  pdf.catalog.set(name('AcroForm'), pdf.context.register(form));
  return { pdf, form };
}

test('export completes only the empty native DA/DR shell and remains idempotent', async () => {
  const { pdf, form } = await fixture();
  const originalDA = form.get(name('DA')), originalDR = form.get(name('DR'));
  assert.equal(completeEmptyAcroFormForExport(pdf, PDFLib), true);
  assert.equal(form.lookup(name('Fields'), PDFLib.PDFArray).size(), 0);
  assert.equal(form.get(name('DA')), originalDA);
  assert.equal(form.get(name('DR')), originalDR);
  assert.equal(completeEmptyAcroFormForExport(pdf, PDFLib), false);
  const reopened = await PDFLib.PDFDocument.load(await pdf.save({ updateFieldAppearances: false }));
  assert.equal(reopened.catalog.lookup(name('AcroForm'), PDFLib.PDFDict).lookup(name('Fields'), PDFLib.PDFArray).size(), 0);
});

for (const fields of [[], [PDFLib.PDFRef.of(99)], PDFLib.PDFNull, 12]) {
  test(`never replaces an existing Fields value: ${String(fields)}`, async () => {
    const { pdf, form } = await fixture();
    const value = pdf.context.obj(fields);
    form.set(name('Fields'), value);
    assert.equal(completeEmptyAcroFormForExport(pdf, PDFLib), false);
    assert.equal(form.get(name('Fields'), true), value);
  });
}

for (const [label, dictionary] of [
  ['orphan field', { FT: 'Tx', T: PDFLib.PDFString.of('Name') }],
  ['orphan widget', { Subtype: 'Widget' }],
  ['inherited field child', { T: PDFLib.PDFString.of('Child'), Parent: PDFLib.PDFRef.of(99) }],
  ['signature', { Type: 'Sig' }],
  ['byte range', { ByteRange: [0, 1, 2, 3] }],
]) test(`does not invent an empty field tree around ${label}`, async () => {
  const { pdf, form } = await fixture();
  pdf.context.register(pdf.context.obj({ Nested: dictionary }));
  assert.equal(completeEmptyAcroFormForExport(pdf, PDFLib), false);
  assert.equal(form.has(name('Fields')), false);
});

for (const key of ['XFA', 'SigFlags', 'CO', 'Unknown']) test(`preserves ambiguous AcroForm ${key}`, async () => {
  const { pdf, form } = await fixture();
  form.set(name(key), pdf.context.obj([]));
  assert.equal(completeEmptyAcroFormForExport(pdf, PDFLib), false);
  assert.equal(form.has(name('Fields')), false);
});

test('does not create an AcroForm when none existed', async () => {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage();
  assert.equal(completeEmptyAcroFormForExport(pdf, PDFLib), false);
  assert.equal(pdf.catalog.has(name('AcroForm')), false);
});
