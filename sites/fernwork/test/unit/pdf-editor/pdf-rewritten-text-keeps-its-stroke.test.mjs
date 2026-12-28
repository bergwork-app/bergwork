// Rewriting a page must leave text it did not touch as it was drawn: the pen of outlined text (Tr 1, 2, 5, 6) is scaled
// by the coordinate system the text was shown in, and text shown with Tr 4 to 7 clips what follows it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { api, name, withDocument, withPage, renderPage, saveAsCopy, sha256, PDFDocument } from '../../native-pdfium/native-todo-helpers.mjs';

const TEXT = 'BT /F1 200 Tf 80 300 Td (Rand Bg) Tj ET';
const SMALL = 'q .24 0 0 .24 0 0 cm ';
const GREEN = '0 .6 0 rg 0 0 2000 380 re f';
const cases = {
  'scaled down, filled and outlined': `${SMALL}2.1 w 2 Tr ${TEXT} Q`,
  'scaled up': 'q 4 0 0 4 0 0 cm .3 w 2 Tr BT /F1 12 Tf 5 18 Td (Rand Bg) Tj ET Q',
  'default line width': `${SMALL}1 Tr ${TEXT} Q`,
  'line width 0': `${SMALL}0 w 1 Tr ${TEXT} Q`,
  'dashes': `${SMALL}6 w [20 12] 5 d 1 Tr ${TEXT} Q`,
  'round caps and joins': `${SMALL}10 w [1 24] 0 d 1 J 1 j 1 Tr ${TEXT} Q`,
  'miter limit': `${SMALL}16 w 0 j 1.5 M 1 Tr ${TEXT} Q`,
  'stroke colour and opacity': `${SMALL}/A gs 8 w 1 0 0 RG 0 0 1 rg 2 Tr ${TEXT} Q`,
  'line state from an ExtGState': `${SMALL}/L gs 1 Tr ${TEXT} Q`,
  'pattern stroke': `${SMALL}/Pattern CS /P1 SCN 10 w 1 Tr ${TEXT} Q`,
  'nested scales': `q .5 0 0 .5 10 10 cm q .6 0 0 .6 5 5 cm q .8 0 0 .8 0 0 cm 2.1 w 2 Tr ${TEXT} Q Q Q`,
  'turned': 'q .17 .17 -.17 .17 60 0 cm 6 w 1 Tr BT /F1 160 Tf 80 60 Td (Rand Bg) Tj ET Q',
  'mirrored': 'q .24 0 0 -.24 0 200 cm 6 w 1 Tr BT /F1 200 Tf 1 0 0 -1 80 500 Tm (Rand Bg) Tj ET Q',
  'uneven and turned': 'q 0 .5 -.1 0 200 0 cm 10 w 1 Tr BT /F1 1 Tf 100 0 0 500 40 300 Tm (Ran) Tj ET Q',
  'skewed': `q .24 0 .12 .24 0 0 cm 10 w 1 Tr ${TEXT} Q`,
  'horizontal scaling': `${SMALL}6 w 60 Tz 1 Tr ${TEXT} Q`,
  'outlined text clips a fill': `${SMALL}6 w 5 Tr ${TEXT} ${GREEN} Q`,
  'filled and outlined text clips a fill': `${SMALL}6 w 6 Tr ${TEXT} ${GREEN} Q`,
  'invisible text clips a fill': `${SMALL}7 Tr ${TEXT} ${GREEN} Q`,
  'two texts in one block clip as their union': `${SMALL}7 Tr BT /F1 200 Tf 80 300 Td (Ra) Tj 400 -60 Td (nd) Tj ET ${GREEN} Q`,
  'text clip under a path clip, two objects': `${SMALL}0 0 700 2000 re W n 7 Tr ${TEXT} ${GREEN} 1 0 0 rg 0 0 400 340 re f Q`,
  'spaces clip everything away': `${SMALL}7 Tr BT /F1 200 Tf 80 300 Td (  ) Tj ET ${GREEN} Q`,
  'outlined paths': `${SMALL}20 w [40 20] 10 d 1 J 1 j 100 100 900 500 re S Q`,
  'form drawn scaled': { form: `2.1 w 2 Tr ${TEXT}`, page: `${SMALL}/Fm Do Q` },
  'scale inside a form': { form: `${SMALL}2.1 w 2 Tr ${TEXT} Q`, page: '/Fm Do' },
  'form with a /Matrix': { form: `q .5 0 0 .5 0 0 cm 6 w 1 Tr ${TEXT} Q`, matrix: [0.48, 0, 0, 0.48, 0, 0], page: '/Fm Do' },
  'page turned by 90': { page: `${SMALL}6 w 1 Tr ${TEXT} Q`, rotate: 90 },
  'page turned by 180': { page: `${SMALL}6 w 1 Tr ${TEXT} Q`, rotate: 180 },
};

async function build({ page: content, form, matrix, rotate = 0 }) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const page = pdf.addPage([300, 200]);
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
  const pattern = context.register(context.stream('1 0 0 rg 0 0 4 8 re f 0 0 1 rg 4 0 4 8 re f',
    { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 8, 8], XStep: 8, YStep: 8, Resources: {} }));
  const resources = { Font: { F1: font }, Pattern: { P1: pattern },
    ExtGState: { A: { ca: 0.5, CA: 0.4 }, L: { LW: 8, LC: 1, LJ: 1, ML: 3, D: [[30, 20], 4] } } };
  if (form) resources.XObject = { Fm: context.register(context.stream(`${form} .9 .5 .1 rg 0 0 1 1 re f`,
    { Type: 'XObject', Subtype: 'Form', BBox: [-5000, -5000, 5000, 5000], ...(matrix ? { Matrix: matrix } : {}), Resources: { Font: { F1: font } } })) };
  page.node.set(name('Resources'), context.obj(resources));
  page.node.set(name('Contents'), context.register(context.stream(`${content}\n.2 .4 .8 rg 250 170 40 20 re f\n`)));
  if (rotate) page.node.set(name('Rotate'), context.obj(rotate));
  return pdf.save({ useObjectStreams: false });
}

const size = rotate => (rotate === 90 ? [400, 600] : [600, 400]);
const picture = (page, rotate) => renderPage(api, page, ...size(rotate));
const ink = pixels => pixels.reduce((sum, value, index) => sum + (index % 4 === 3 ? 0 : 255 - value), 0) / 765;
// Marks the last object (or the last one inside the form) as changed without moving it, and writes the page.
function rewrite(page, inForm) {
  if (inForm) {
    const form = api.FPDFPage_GetObject(page, 0);
    api.FPDFPageObj_Transform(api.FPDFFormObj_GetObject(form, api.FPDFFormObj_CountObjects(form) - 1), 1, 0, 0, 1, 0, 0);
    assert.ok(api.EPDFFormObj_GenerateContent(form, 0));
  }
  api.FPDFPageObj_Transform(api.FPDFPage_GetObject(page, api.FPDFPage_CountObjects(page) - 1), 1, 0, 0, 1, 0, 0);
  assert.ok(api.FPDFPage_GenerateContent(page));
}

for (const [title, value] of Object.entries(cases)) {
  test(`rewriting a page keeps ${title}`, async () => {
    const spec = typeof value === 'string' ? { page: value } : value;
    let data = await build(spec);
    let before, count;
    await withDocument(data, document => withPage(document, 0, page => {
      before = picture(page, spec.rotate);
      count = api.FPDFPage_CountObjects(page);
    }));
    assert.ok(ink(before) > 400, 'the page shows something');
    // Each round reads what the previous one wrote, so a drift or a growing object list shows.
    for (let round = 1; round <= 3; round += 1) {
      await withDocument(data, document => withPage(document, 0, page => {
        rewrite(page, Boolean(spec.form));
        assert.equal(sha256(picture(page, spec.rotate)), sha256(before), `live picture, round ${round}`);
        data = saveAsCopy(api, document);
      }));
      await withDocument(data, document => withPage(document, 0, page => {
        assert.equal(sha256(picture(page, spec.rotate)), sha256(before), `saved picture, round ${round}`);
        assert.equal(api.FPDFPage_CountObjects(page), count, `objects, round ${round}`);
      }));
    }
  });
}

test('text that takes over the paint of outlined text takes over the scale of its pen', async () => {
  const source = await build({ page: `${SMALL}6 w 1 Tr ${TEXT} Q` });
  await withDocument(source, document => withPage(document, 0, page => {
    const before = picture(page);
    const original = api.FPDFPage_GetObject(page, 0);
    const matrix = api.pdfium.wasmExports.malloc(24);
    const codes = api.pdfium.wasmExports.malloc(28);
    try {
      const replacement = api.FPDFPageObj_CreateTextObj(document, api.FPDFTextObj_GetFont(original), 200);
      api.pdfium.HEAPU32.set([...'Rand Bg'].map(letter => letter.charCodeAt(0)), codes >> 2);
      assert.ok(api.FPDFText_SetCharcodes(replacement, codes, 7));
      assert.ok(api.FPDFPageObj_GetMatrix(original, matrix));
      assert.ok(api.FPDFPageObj_SetMatrix(replacement, matrix));
      assert.ok(api.FPDFTextObj_SetTextRenderMode(replacement, 1));
      assert.ok(api.PDFiumExt_CopyObjectPaintState(replacement, original));
      assert.ok(api.FPDFPage_RemoveObject(page, original));
      api.FPDFPageObj_Destroy(original);
      api.FPDFPage_InsertObject(page, replacement);
      assert.ok(api.FPDFPage_GenerateContent(page));
      assert.equal(sha256(picture(page)), sha256(before));
    } finally {
      api.pdfium.wasmExports.free(matrix);
      api.pdfium.wasmExports.free(codes);
    }
  }));
});
