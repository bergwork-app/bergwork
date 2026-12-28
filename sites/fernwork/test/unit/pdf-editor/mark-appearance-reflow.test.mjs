import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { reflowMarkAppearance } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/mark-appearance-reflow.js';

// Two lines, 100-200 at 50-60 and 20-120 at 38-48; the first one gets 30 longer.
const RECT = [15, 33, 205, 65];
const line = (left, right, bottom, after = { left, right }) => ({ before: { left, right, bottom, top: bottom + 10 }, after });
const LONGER = { rectBefore: RECT, rect: [15, 33, 235, 65], quads: [line(100, 200, 50, { left: 100, right: 230 }), line(20, 120, 38)] };

// What EPDFAnnot_ExportAppearanceAsDocument gives: a page that draws the picture as one Form.
async function fragment(content, { box = RECT, matrix = null, nested = null, form = {} } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 100]);
  const stream = (text, extra) => doc.context.register(doc.context.flateStream(text, { Type: 'XObject', Subtype: 'Form', ...extra }));
  const inner = nested && stream(nested, { BBox: box, Group: { S: 'Transparency' } });
  const wrapped = stream(content, { BBox: box, ...(matrix ? { Matrix: matrix } : {}), ...form,
    Resources: doc.context.obj({ ExtGState: { R0: { BM: 'Multiply' } }, ...(inner ? { XObject: { In: inner } } : {}) }) });
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { EPDFWRAP: wrapped } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('q /EPDFWRAP Do Q')));
  return doc.save();
}

async function read(bytes) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const text = stream => Array.from(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getUnencodedContents(),
    byte => String.fromCharCode(byte)).join('').replace(/\s+/gu, ' ').trim();
  const forms = page.node.Resources().lookupMaybe(PDFName.of('XObject'), PDFDict);
  return { content: text(page.node.Contents()), box: page.getMediaBox(),
    forms: Object.fromEntries((forms?.keys() || []).map(key => [key.decodeText(), text(forms.lookup(key))])) };
}

const reflow = async (content, change = LONGER, options) => {
  const bytes = await reflowMarkAppearance(await fragment(content, options), change);
  return bytes && read(bytes);
};

test('two underlines: only the changed one gets longer, colour and pen stay', async () => {
  const { content, box } = await reflow('0 0 1 RG 1.5 w 100 51 m 200 51 l S 20 39 m 120 39 l S');
  assert.equal(content, 'q 1 0 0 1 0 0 cm 0 0 1 RG 1.5 w 100 51 m 230 51 l S 20 39 m 120 39 l S Q');
  assert.deepEqual([box.x, box.y, box.width, box.height], [15, 33, 220, 32]);
});

test('round ends keep their shape, the middle stretches', async () => {
  const { content } = await reflow('100 50 m 97 53 97 57 100 60 c 200 60 l 203 57 203 53 200 50 c f');
  assert.match(content, /100 50 m 97 53 97 57 100 60 c 230 60 l 233 57 233 53 230 50 c f/u);
});

test('one outline around both lines becomes one path of a strip per line', async () => {
  // Line 1 from 100 to 200, line 2 from 20 to 120, drawn as one outline as macOS does it.
  const { content } = await reflow('1 1 0 rg /R0 gs 100 60 m 200 60 l 200 49 l 120 49 l 120 38 l 20 38 l 20 49 l 100 49 l h f*');
  assert.match(content, /1 1 0 rg \/R0 gs 20 38 m 120 38 l 120 49 l 20 49 l h 100 49 m 230 49 l 230 60 l 100 60 l h f\* Q$/u);
});

test('a line whose text is gone disappears, the other stays', async () => {
  const { content } = await reflow('100 51 m 200 51 l S 20 39 m 120 39 l S',
    { rectBefore: RECT, rect: [15, 33, 125, 53], quads: [line(100, 200, 50, null), line(20, 120, 38)] });
  assert.equal(content, 'q 1 0 0 1 0 0 cm 20 39 m 120 39 l S Q');
});

test('the copy of an inner Form is changed, not the Form another line may use', async () => {
  const { content, forms } = await reflow('/R0 gs /In Do', LONGER, { nested: '100 50 100 10 re f' });
  assert.match(content, /\/R0 gs \/FWLine1 Do/u);
  assert.equal(forms.FWLine1, '100 50 m 230 50 l 230 60 l 100 60 l h f');
  assert.equal(forms.In, '100 50 100 10 re f');
});

test('anything not understood is left to PDFium', async () => {
  for (const [why, content, options] of [
    ['text', 'BT /F0 10 Tf (x) Tj ET'], ['a clip inside the mark', '100 50 40 10 re W n 100 50 100 10 re f'],
    ['a slanted shape over both lines', '100 60 m 200 60 l 120 38 l 20 38 l h f'], ['turned', '0 1 -1 0 0 0 cm 100 50 100 10 re f'],
    ['a line drawn elsewhere', '100 5 m 200 5 l S'], ['a group around all of it', '100 51 m 200 51 l S', { form: { Group: { S: 'Transparency' } } }],
    ['unbalanced', 'Q 100 51 m 200 51 l S'],
  ]) assert.equal(await reflow(content, LONGER, options), null, why);
});
