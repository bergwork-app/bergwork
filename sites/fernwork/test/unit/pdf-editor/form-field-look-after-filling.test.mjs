// What a text field looks like after it was filled in, in the saved file (interne Notiz form-fields-wrong-punctuation): every
// character the field's own font has is written with that font, and a thin border stays.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

const { PDFDocument, PDFName, PDFNumber, StandardFonts, decodePDFRawStream } = createRequire(path.resolve(import.meta.dirname, '../../../package.json'))('pdf-lib');

async function filled(t, value, { font: face = StandardFonts.Helvetica, border = 1, change } = {}) {
  const doc = await PDFDocument.create(), page = doc.addPage([420, 200]), font = await doc.embedFont(face), field = doc.getForm().createTextField('name');
  field.addToPage(page, { x: 20, y: 80, width: 380, height: 28, font, borderWidth: 1 }); field.setFontSize(12); field.updateAppearances(font);
  const [widget] = field.acroField.getWidgets();
  widget.dict.lookup(PDFName.of('BS')).set(PDFName.of('W'), PDFNumber.of(border));
  if (change) { // the font of the field, as a program writes it that names only the widths of plain letters
    await doc.flush(); const dict = doc.context.lookup(font.ref);
    dict.set(PDFName.of('FirstChar'), PDFNumber.of(32)); dict.set(PDFName.of('LastChar'), PDFNumber.of(126)); change(dict);
  }
  const ref = page.node.Annots().get(0), bytes = new Uint8Array(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const worker = await nativeAnnotationWorker(t), session = worker.open(bytes);
  await worker.apply(session, [{ type: 'form.set-value', targetId: `form-field:${ref.objectNumber}`, payload: { pageIndex: 0, objectNumber: ref.objectNumber, kind: 'text', value } }]);
  const saved = await PDFDocument.load(new Uint8Array(worker.save(session)), { updateMetadata: false });
  const stream = saved.context.lookup(saved.context.lookup(saved.getPages()[0].node.Annots().get(0)).lookup(PDFName.of('AP')).get(PDFName.of('N')));
  const content = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
  return { content, fonts: new Set([...content.matchAll(/\/(\S+)\s+[\d.]+\s+Tf/g)].map(match => match[1])) };
}

for (const [name, font] of [['Helvetica', StandardFonts.Helvetica], ['Times bold', StandardFonts.TimesRomanBold], ['Courier', StandardFonts.Courier]])
  test(`${name}: quotes, dashes, bullets and the like come from the font of the field`, async t => {
    const { content, fonts } = await filled(t, '„Größe“ – 5 € • it’s … Š — ™', { font });
    assert.equal(fonts.size, 1, `one font, not ${[...fonts].join(', ')}\n${content}`);
    for (const [character, code] of [['„', '\x84'], ['“', '\x93'], ['–', '\x96'], ['€', '\x80'], ['’', '\x92'], ['…', '\x85'], ['Š', '\x8a'], ['—', '\x97'], ['™', '\x99']])
      assert.ok(content.includes(code), `${character} is written`);
    // WinAnsiEncoding gives every unused code the bullet, PDFium takes the first one (0x7F); poppler and MuPDF read and draw it.
    assert.match(content, /[\x7f\x81\x8d\x8f\x90\x95\x9d]/, '• is written');
  });

test('a character the font does not have is written by our text writer, in a font that is in the file', async t => {
  serveBundledFontsToWorker(t);
  // PDFium took a font that is not in the file, and its letters lay on each other (letters-outside-standard-faces.test.mjs).
  const { content } = await filled(t, 'a 日 b');
  assert.match(content, /\/\S+ Do/, content);
  assert.doesNotMatch(content, /\sT[jJ]\s/, 'no letter of PDFium is left beside it');
});

test('a font without a width for € and the quotes leaves them to Helvetica: nothing lies on top of each other', async t => {
  const { content, fonts } = await filled(t, 'a€b„c', { change: font => font.set(PDFName.of('Widths'), font.context.obj(Array.from({ length: 95 }, () => 556))) });
  assert.equal(fonts.size, 2, content);
  assert.match(content, /\(a\) Tj\s+\/(\S+) 12 Tf\s+\(\x80\) Tj\s+\/\S+ 12 Tf\s+\(b\) Tj\s+\/\1 12 Tf\s+\(\x84\) Tj/);
});

test('a border thinner than a point stays when the field is filled in', async t => {
  // The border is the area between two rectangles (f*) or a line (S); the ground of the field is a plain f.
  const strokes = async border => /\s(f\*|S|s)\s/.test((await filled(t, 'abc', { border })).content.split('/Tx BMC')[0]);
  assert.equal(await strokes(1), true, 'the test sees a border of one point');
  assert.equal(await strokes(0.72), true);
  assert.equal(await strokes(0), false, 'no width, no border');
});
