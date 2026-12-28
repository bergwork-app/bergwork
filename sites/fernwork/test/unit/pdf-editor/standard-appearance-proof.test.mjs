import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { standardAppearanceGraph } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/standard-appearance-proof.js';

async function fixture(extraObject = false, invisiblePath = false, alpha = 1) {
  const pdf = await PDFDocument.create();
  if (extraObject) pdf.context.register(pdf.context.obj({ Unused: 42 }));
  const page = pdf.addPage([260, 80]);
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  page.drawText('STANDARD', { x: 4, y: 20, size: 18, font, opacity: alpha });
  if (invisiblePath) page.node.addContentStream(pdf.context.register(pdf.context.flateStream('q 0 0 0 0 re W n 999 999 10 10 re f Q')));
  return pdf.save();
}

test('standard graph ignores PDF object numbering but not invisible painting operators', async () => {
  const original = await standardAppearanceGraph(await fixture());
  assert.ok(original);
  assert.equal(await standardAppearanceGraph(await fixture(true)), original);
  assert.notEqual(await standardAppearanceGraph(await fixture(false, true)), original);
});

test('fully transparent appearances still require exact programs and resources', async () => {
  const original = await standardAppearanceGraph(await fixture(false, false, 0));
  assert.ok(original);
  assert.notEqual(await standardAppearanceGraph(await fixture(false, true, 0)), original);
  assert.notEqual(await standardAppearanceGraph(await fixture(false, false, 0.4)), original);
});

test('cyclic resources and non-appearance documents are rejected', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 80]);
  const cycle = pdf.context.obj({});
  cycle.set(PDFName.of('Self'), pdf.context.register(cycle));
  page.node.set(PDFName.of('Resources'), cycle);
  assert.equal(await standardAppearanceGraph(await pdf.save()), null);
  assert.equal(await standardAppearanceGraph(new Uint8Array()), null);
});

async function aliasedBase14Fixture(alias, { baseFont = 'Helvetica', extraFont = false,
  program = null } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([260, 80]);
  const font = pdf.context.obj({ Type:'Font', Subtype:'Type1', BaseFont:baseFont, Encoding:'WinAnsiEncoding' });
  const fonts = pdf.context.obj({ [alias]:pdf.context.register(font) });
  if (extraFont) fonts.set(PDFName.of('Unused'), pdf.context.register(pdf.context.obj({
    Type:'Font', Subtype:'Type1', BaseFont:'Courier', Encoding:'WinAnsiEncoding',
  })));
  const resources = pdf.context.obj({ Font:fonts });
  const content = program ?? `BT /${alias} 12 Tf (VISIBLE) Tj ET`;
  const stream = pdf.context.flateStream(content);
  stream.dict.set(PDFName.of('Resources'), resources);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({}));
  page.node.set(PDFName.of('Contents'), pdf.context.register(stream));
  return pdf.save();
}

test('single Base14 resource aliases canonicalize only at real Tf operands', async () => {
  const helv = await standardAppearanceGraph(await aliasedBase14Fixture('Helv'));
  const fxf = await standardAppearanceGraph(await aliasedBase14Fixture('FXF_Helvetica'));
  assert.ok(helv);
  assert.equal(fxf, helv);
  assert.notEqual(await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {baseFont:'Courier'})), helv);
  assert.equal(await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {extraFont:true})), null);
  const hiddenHelv = await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {
    program:'BT /Helv 12 Tf (literal /Helv 99 Tf) Tj ET /Helv 12 Tf',
  }));
  const hiddenFxf = await standardAppearanceGraph(await aliasedBase14Fixture('FXF_Helvetica', {
    program:'BT /FXF_Helvetica 12 Tf (literal /FXF_Helvetica 99 Tf) Tj ET /FXF_Helvetica 12 Tf',
  }));
  assert.ok(hiddenHelv);
  assert.ok(hiddenFxf);
  assert.notEqual(hiddenFxf, hiddenHelv, 'font-looking text inside strings must not be rewritten');
});

test('Base14 aliases outside Tf and inline images fail closed', async () => {
  assert.equal(await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {
    program:'BT /Helv 12 Tf ET /Helv Do',
  })), null);
  assert.equal(await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {
    program:'BI /W 1 /H 1 ID x EI BT /Helv 12 Tf (X) Tj ET',
  })), null);
  assert.equal(await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {
    program:'BT /Helv (hidden) 12 Tf (X) Tj ET',
  })), null);
  assert.equal(await standardAppearanceGraph(await aliasedBase14Fixture('Helv', {
    program:'BT /Helv 12 Tf )',
  })), null);
});
