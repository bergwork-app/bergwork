import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { EngineRequestType, createEngineRequest } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { lineCompanionCommandInputs } from '../../../../../packages/pdf-editor/src/pdf-editor/model/line-companion-commands.js';

// The real worker on small PDFs: the text and what belongs to it go into one transaction, the saved file is read back.
let worker;
let widthOf;
before(async () => {
  worker = await inspectionWorker({ extraExports: ['bindSessionSemanticTextWithCapabilities', 'sessionLineCompanions',
    'sessionTextEditPreview', 'executeEngineSessionRequest', 'renderSessionPageProgressively', 'renderCommittedTextPicture'] });
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Courier);
  widthOf = text => font.widthOfTextAtSize(text, 10);
});
afterEach(() => worker.closeSessions());
after(() => worker.close());

// Courier 10 pt: every letter is 6 pt wide. The line starts at x = 40.3, y = 200.
const X = 40.3; // not on a pixel edge at the scale of the pictures
const at = index => Math.round((X + index * 6) * 10) / 10;
const bar = (from, to, y = 198) => `${at(from)} ${y} ${(to - from) * 6} 0.6 re f`;

async function fixture(content, annotations = [], { inForm = false } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 300]);
  const font = await doc.embedFont(StandardFonts.Courier);
  const bold = await doc.embedFont(StandardFonts.CourierBold);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F0: font.ref, F1: bold.ref } }));
  if (inForm) {
    // As some programs write a page: everything in one Form, scaled and shifted.
    const form = doc.context.register(doc.context.flateStream(content.join('\n'), { Type: 'XObject', Subtype: 'Form',
      BBox: [0, 0, 500, 300], Resources: doc.context.obj({ Font: { F0: font.ref } }) }));
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { X0: form } }));
    content = ['q 1.2 0 0 1.2 5 10 cm /X0 Do Q'];
  }
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content.join('\n'))));
  if (annotations.length) {
    page.node.set(PDFName.of('Annots'), doc.context.obj(annotations.map(({ picture, ...entry }) => {
      const [left, bottom, right, top] = entry.Rect;
      const AP = picture ? { AP: { N: doc.context.register(doc.context.flateStream(`0 1 0 rg ${left} ${bottom} ${right - left} 3 re f`,
        { Type: 'XObject', Subtype: 'Form', BBox: [left, bottom, right, top] })) } } : {};
      return doc.context.register(doc.context.obj({ Type: 'Annot', ...entry, ...AP }));
    })));
  }
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const say = (text, y = 200) => `BT /F0 10 Tf 1 0 0 1 ${X} ${y} Tm (${text}) Tj ET`;

// A part of the line in another font from character `index` on; the page lists it as an object of its own.
const part = (text, index, { font = 'F1', size = 10, y = 200 } = {}) => `BT /${font} ${size} Tf 1 0 0 1 ${at(index)} ${y} Tm (${text}) Tj ET`;

const read = session => worker.inspect(session).objects;

const round = value => Math.round(value * 10) / 10;
const spanOf = object => [round(object.bounds.left), round(object.bounds.right)];

async function change(bytes, sourceText, text, { request = {}, command = null, prepare = null } = {}) {
  const session = worker.open(bytes);
  await prepare?.(session);
  const objects = read(session);
  const line = objects.find(object => object.typeName === 'text' && object.text.trim() === sourceText);
  assert.ok(line, `text object ${sourceText}`);
  const plan = worker.api.sessionLineCompanions(worker.pdfium, session, {
    pageIndex: 0, stableId: line.stableId, sourceText, text, ...request });
  const companions = lineCompanionCommandInputs(plan, { pageIndex: 0, prefix: 'test' });
  await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: 'change', revision: 0, payload: { commands: [
    command?.(line) || { commandId: 'text', type: 'text.replace', targetId: line.stableId,
      payload: { pageIndex: 0, text, sourceText, allowNaturalWidth: true, fontSize: line.fontSize, textBlock: false } },
    ...companions,
  ] } });
  const saved = worker.api.saveDocument(worker.pdfium, session.documentHandle);
  // A fresh session on the saved file: what another program finds.
  const reopened = worker.open(saved);
  const doc = await PDFDocument.load(saved);
  const annotations = (doc.getPage(0).node.Annots()?.asArray() || []).map(ref => doc.context.lookup(ref));
  const numbers = (dict, key) => dict.lookup(PDFName.of(key))?.asArray().map(value => round(value.asNumber()));
  return {
    plan, saved, texts: read(reopened).filter(object => object.typeName === 'text')
      .map(object => [object.text.trim(), round(object.matrix.e), round(object.matrix.f)]), paths: read(reopened).filter(object => object.typeName === 'path').map(spanOf),
    annotations: annotations.map(dict => ({ dict, rect: numbers(dict, 'Rect'), quads: numbers(dict, 'QuadPoints') })),
  };
}

test('the font of the fixture has the width the tests count with', () => assert.equal(round(widthOf('M')), 6));

test('a drawn underline grows with its word, the one behind it moves, the one before it stays', async () => {
  const bytes = await fixture([say('one two six'), bar(0, 3), bar(4, 7), bar(8, 11)]);
  const { paths } = await change(bytes, 'one two six', 'one twenty six');
  assert.deepEqual(paths, [[at(0), at(3)], [at(4), at(10)], [at(11), at(14)]]);
});

test('an underline drawn with a pen keeps its thickness', async () => {
  const bytes = await fixture([say('one two'), `0.6 w ${at(4)} 198 m ${at(7)} 198 l S`]);
  const { plan, paths } = await change(bytes, 'one two', 'one twenty');
  assert.equal(plan.paths.length, 1);
  assert.equal(round(plan.paths[0].matrix.d), 1);
  // PDFium's bounds of a pen line reach beyond it on both sides, by the same amount.
  assert.ok(Math.abs(paths[0][0] + paths[0][1] - at(4) - at(10)) <= 0.1 && paths[0][1] - paths[0][0] - 36 < 3, String(paths[0]));
});

test('the underline of a deleted word is deleted', async () => {
  const bytes = await fixture([say('one two six'), bar(4, 7), bar(8, 11)]);
  const { paths } = await change(bytes, 'one two six', 'one six');
  assert.deepEqual(paths, [[at(4), at(7)]]);
});

test('table rules, separators, frames and the next line stay', async () => {
  const rules = [bar(-2, 60), bar(0, 11, 186), `0.5 w ${at(0) - 3} 196 ${11 * 6 + 6} 14 re S`, bar(0, 20, 197)];
  const bytes = await fixture([say('one two six'), say('one two six', 188), ...rules]);
  const before = read(worker.open(bytes)).filter(object => object.typeName === 'path').map(spanOf);
  const { plan, paths } = await change(bytes, 'one two six', 'one twenty six');
  assert.deepEqual(plan.paths, []);
  assert.deepEqual(paths, before);
});

test('links grow and move with their word and keep their target', async () => {
  const link = (from, to, uri) => ({ Subtype: 'Link', Rect: [at(from), 197, at(to), 209],
    A: { S: 'URI', URI: PDFName.of(uri) } });
  const bytes = await fixture([say('one two six')], [link(0, 3, 'a'), link(4, 7, 'b'), link(8, 11, 'c')]);
  const { annotations } = await change(bytes, 'one two six', 'one twenty six');
  assert.deepEqual(annotations.map(item => item.rect), [
    [at(0), 197, at(3), 209], [at(4), 197, at(10), 209], [at(11), 197, at(14), 209]]);
  assert.deepEqual(annotations.map(item => String(item.dict.lookup(PDFName.of('A')).get(PDFName.of('URI')))), ['/a', '/b', '/c']);
});

test('of a link over two lines only the changed line changes', async () => {
  const quad = (from, to, y) => [at(from), y + 9, at(to), y + 9, at(from), y - 3, at(to), y - 3];
  const bytes = await fixture([say('one two'), say('six ten', 188)],
    [{ Subtype: 'Link', Rect: [at(0), 185, at(7), 209], QuadPoints: [...quad(4, 7, 200), ...quad(0, 3, 188)] }]);
  const { annotations: [{ rect, quads }] } = await change(bytes, 'one two', 'one twenty');
  assert.deepEqual(quads, [...quad(4, 10, 200), ...quad(0, 3, 188)]);
  assert.deepEqual(rect, [at(0), 185, at(10), 209]);
});

test('a wavy underline and a marker follow', async () => {
  const mark = (Subtype, from, to) => ({ Subtype, C: [1, 0, 0], Rect: [at(from), 197, at(to), 209],
    QuadPoints: [at(from), 209, at(to), 209, at(from), 197, at(to), 197] });
  const bytes = await fixture([say('one two six')], [mark('Squiggly', 4, 7), mark('Highlight', 8, 11)]);
  const { annotations } = await change(bytes, 'one two six', 'one twenty six');
  assert.deepEqual(annotations.map(item => item.rect), [[at(4), 197, at(10), 209], [at(11), 197, at(14), 209]]);
});

test('a button around a word follows, a field to fill in stays', async () => {
  const field = (from, to, entries) => ({ Subtype: 'Widget', Rect: [at(from) - 1, 197, at(to) + 1, 209], ...entries });
  const bytes = await fixture([say('one two six')], [
    field(8, 11, { FT: 'Btn', Ff: 65536, T: PDFName.of('push') }), field(8, 11, { FT: 'Tx' }), field(8, 11, { FT: 'Btn' })]);
  const { annotations } = await change(bytes, 'one two six', 'one twenty six');
  assert.deepEqual(annotations.map(item => item.rect), [
    [at(11) - 1, 197, at(14) + 1, 209], [at(8) - 1, 197, at(11) + 1, 209], [at(8) - 1, 197, at(11) + 1, 209]]);
});

test('behind a wide gap text, underline and link stay', async () => {
  const value = at(20);
  const bytes = await fixture([
    `BT /F0 10 Tf 1 0 0 1 ${X} 200 Tm [(Name:) -${(value - at(5)) * 100} (Value)] TJ ET`,
    bar(0, 5), `${value} 198 30 0.6 re f`], [{ Subtype: 'Link', Rect: [value, 197, value + 30, 209] }]);
  const { paths, annotations } = await change(bytes, 'Name: Value', 'Names: Value');
  assert.deepEqual(paths, [[at(0), at(6)], [value, value + 30]]);
  assert.deepEqual(annotations[0].rect, [value, 197, value + 30, 209]);
});

test('a bold word, a raised digit and the text behind them move with the end of the line, with what is drawn at them', async () => {
  const bytes = await fixture([say('one two'), part('six', 8), part('2', 11, { font: 'F0', size: 6, y: 204 }), part('ten', 12, { font: 'F0' }),
    say('six ten', 188), part('low', 8, { y: 188 }), bar(8, 11), bar(12, 15), bar(-2, 60, 196)],
  [{ Subtype: 'Link', Rect: [at(12), 197, at(15), 209] }]);
  for (const [text, by] of [['one twenty', 3], ['one', -4]]) {
    const { texts, paths, annotations } = await change(bytes, 'one two', text);
    assert.deepEqual(texts, [[text, X, 200], ['six', at(8 + by), 200], ['2', at(11 + by), 204], ['ten', at(12 + by), 200],
      ['six ten', X, 188], ['low', at(8), 188]]);
    assert.deepEqual(paths, [[at(8 + by), at(11 + by)], [at(12 + by), at(15 + by)], [at(-2), at(60)]]);
    assert.deepEqual(annotations[0].rect, [at(12 + by), 197, at(15 + by), 209]);
  }
});

test('a part of several objects that was selected before moves once, not once per object', async () => {
  const bytes = await fixture([say('one two'), part('six', 8), part('ty', 11), part('ten', 14)]);
  const bind = async session => {
    const line = worker.inspect(session).textLines.find(item => item.text.startsWith('sixty'));
    assert.ok(line.members.length > 1);
    await worker.api.bindSessionSemanticTextWithCapabilities(worker.pdfium, session, { pageIndex: 0, carrierStableId: line.stableId,
      memberStableIds: line.members.map(member => member.stableId), semanticText: true, sourceText: line.text });
  };
  const { texts } = await change(bytes, 'one two', 'one twenty', { prepare: bind });
  assert.deepEqual(texts.slice(1).map(([text, x]) => [text, x]), [['six', at(11)], ['ty', at(14)], ['ten', at(17)]]);
});

test('raised digits between the letters go with them, also where they stand in a wide gap; a real column stays', async () => {
  // "Hill 6, Kog 1,3, Fa" with the digits raised and drawn by themselves, then a column.
  const tj = (gapA, gapB) => `BT /F0 10 Tf 1 0 0 1 ${X} 200 Tm [(Hill) -${gapA * 100} (, Kog) -${gapB * 100} (, Fa)] TJ ET`;
  const small = (text, x) => `BT /F1 6 Tf 1 0 0 1 ${x} 204 Tm (${text}) Tj ET`;
  const [first, second] = [at(4), at(9) + 4];
  const bytes = await fixture([tj(4, 11), small('6', first), small('1,3', second)]);
  const session = worker.open(bytes);
  const line = read(session).find(object => object.typeName === 'text' && object.text.trim().startsWith('Hill')).text.trim();
  worker.closeSessions();
  const { texts } = await change(bytes, line, line.replace('Hill', 'Hi'));
  assert.deepEqual(texts.filter(([text]) => /^[0-9]/u.test(text)), [['6', round(first - 12), 204], ['1,3', round(second - 12), 204]]);
  const { saved } = await change(bytes, line, line.replace('Hill', 'Hi'));
  const letters = worker.inspect(worker.open(saved)).textLines.find(item => item.text.startsWith('Hi'));
  // The last letters followed too: the line ends 12 pt earlier.
  const end = object => round(Math.max(...object.pageQuad.map(point => point.x)));
  const original = worker.inspect(worker.open(bytes)).textLines.find(item => item.text.startsWith('Hill'));
  assert.equal(round(end(original) - end(letters)), 12);
});

test('one underline below a line and the bold word behind it grows with the line', async () => {
  const bytes = await fixture([say('one two'), part('six', 8), bar(0, 11)]);
  assert.deepEqual((await change(bytes, 'one two', 'one twenty')).paths, [[at(0), at(14)]]);
});

test('a part before the changed one stays, and so does a column behind a wide gap', async () => {
  const bytes = await fixture([say('one two'), part('six', 8), part('nine', 14, { font: 'F0' })]);
  assert.deepEqual((await change(bytes, 'six', 'sixty')).texts, [['one two', X, 200], ['sixty', at(8), 200], ['nine', at(14), 200]]);
});

test('on a line that runs upwards the underline follows upwards', async () => {
  const bytes = await fixture(['BT /F0 10 Tf 0 1 -1 0 200 40 Tm (one two) Tj ET', `201.4 ${at(4)} 0.6 18 re f`]);
  const { plan } = await change(bytes, 'one two', 'one twenty');
  assert.equal(plan.paths.length, 1);
  const { a, d, f } = plan.paths[0].matrix;
  assert.deepEqual([round(a), round(d), round(at(4) * d + f), round(at(7) * d + f)], [1, 2, at(4), at(10)]);
});

test('a line inside a Form takes its underline and marker along, the rule stays', async () => {
  const bytes = await fixture([`1 1 0 rg ${at(4)} 197 18 11 re f 0 g`, say('one two six'), bar(4, 7), bar(8, 11), bar(-2, 60, 196)], [], { inForm: true });
  const { paths } = await change(bytes, 'one two six', 'one twenty six');
  // The inspection gives the bounds of a Form's paths in the Form's own space.
  assert.deepEqual(paths, [[at(4), at(10)], [at(4), at(10)], [at(11), at(14)], [at(-2), at(60)]]);
});

test('a moved line takes the underlines of its words, links, wavy marks and buttons along, not the table', async () => {
  const bytes = await fixture([say('one two six'), bar(0, 3), bar(8, 11), bar(-2, 60, 196)], [
    { Subtype: 'Link', Rect: [at(0), 197, at(3), 209] }, markOf('Squiggly', 4, 7),
    { Subtype: 'Link', Rect: [at(8), 197, at(40), 209] },
    { Subtype: 'Widget', FT: 'Btn', Ff: 65536, Rect: [at(8), 197, at(11), 209] }]);
  const { paths, annotations } = await change(bytes, 'one two six', 'one two six', { request: { motion: [1, 0, 0, 1, 20, -30] },
    command: line => ({ commandId: 'move', type: 'object.transform', targetId: line.stableId,
      payload: { matrix: [1, 0, 0, 1, X + 20, 170] } }) });
  assert.deepEqual(paths, [[at(0) + 20, at(3) + 20], [at(8) + 20, at(11) + 20], [at(-2), at(60)]]);
  assert.deepEqual(annotations.map(item => item.rect), [[at(0) + 20, 167, at(3) + 20, 179], [at(4) + 20, 167, at(7) + 20, 179],
    [at(8), 197, at(40), 209], [at(8) + 20, 167, at(11) + 20, 179]]);
});

test('a line in a new size: underline and link scale with it from its first letter', async () => {
  const bytes = await fixture([say('one two six'), bar(4, 7)], [{ Subtype: 'Link', Rect: [at(8), 196, at(11), 210] }]);
  const { paths, annotations } = await change(bytes, 'one two six', 'one two six', { request: { sizeTo: 20 },
    command: line => ({ commandId: 'size', type: 'text.replace', targetId: line.stableId, payload: { pageIndex: 0,
      text: 'one two six', sourceText: 'one two six', allowNaturalWidth: true, fontSize: 20, fontSizeOverride: true, textBlock: false } }) });
  assert.deepEqual(paths, [[X + 48, X + 84]]);
  assert.deepEqual(annotations[0].rect, [X + 96, 192, X + 132, 220]);
});

test('a deleted line takes its underlines, links and marks along; a field and other lines stay', async () => {
  const bytes = await fixture([say('one two'), say('six ten', 188), bar(0, 3), bar(4, 7), bar(0, 3, 186)], [
    { Subtype: 'Link', Rect: [at(0), 197, at(3), 209] }, { Subtype: 'Link', Rect: [at(0), 185, at(3), 196] }, markOf('Squiggly', 4, 7),
    { Subtype: 'Widget', FT: 'Btn', Ff: 65536, Rect: [at(4), 197, at(7), 209] }]);
  const { paths, annotations } = await change(bytes, 'one two', '', {
    command: line => ({ commandId: 'delete', type: 'object.delete', targetId: line.stableId, payload: { pageIndex: 0 } }) });
  assert.deepEqual(paths, [[at(0), at(3)]]);
  assert.deepEqual(annotations.map(item => item.rect), [[at(0), 185, at(3), 196], [at(4), 197, at(7), 209]]);
});

test('zero-width links on the edited line need no display reader and leave the saved annotations untouched', async () => {
  const bytes = await fixture([say('one two')], [
    { Subtype: 'Link', Rect: [at(0), 197, at(3), 209], Border: [0, 0, 0] },
    { Subtype: 'Link', Rect: [at(4), 197, at(7), 209], BS: { W: 0 }, C: [1, 0, 0] },
  ]);
  const session = worker.open(bytes);
  const line = read(session).find(object => object.typeName === 'text' && object.text.trim() === 'one two');
  const links = async () => {
    const saved = await PDFDocument.load(worker.api.saveDocument(worker.pdfium, session.documentHandle));
    return saved.getPage(0).node.Annots().asArray().map(ref => String(saved.context.lookup(ref)));
  };
  const before = await links();
  for (const linkOutlines of [false, true]) {
    const options = { pageIndex: 0, scale: 2, linkOutlines };
    await worker.api.renderSessionPageProgressively(worker.pdfium, session, { ...options, jobId: 'tile-' + linkOutlines });
    const picture = await worker.api.renderCommittedTextPicture(worker.pdfium, session, {
      ...options, revision: 0, rects: [{ x: 30, y: 80, w: 100, h: 40 }],
    });
    assert.ok(picture.supported, picture.reason);
    const draft = await worker.api.sessionTextEditPreview(worker.pdfium, session, {
      ...options, op: 'render', editId: 'draft', stableId: line.stableId, sourceText: 'one two', text: 'one long two', fontSize: line.fontSize,
    });
    assert.ok(draft.supported, draft.reason);
    assert.deepEqual(await links(), before);
    assert.ok(!session.linkDisplay, 'no second reader on a page of zero-width links');
  }
});

// The preview draws what the commit writes, and leaves the document as it was.
async function preview(bytes, sourceText, text, linkOutlines = true) {
  const session = worker.open(bytes);
  const line = read(session).find(object => object.typeName === 'text' && object.text.trim() === sourceText);
  const draw = draft => worker.api.sessionTextEditPreview(worker.pdfium, session, { op: 'render', editId: 'e', pageIndex: 0,
    linkOutlines, stableId: line.stableId, sourceText, text: draft, scale: 2, fontSize: line.fontSize });
  const save = () => Buffer.from(worker.api.saveDocument(worker.pdfium, session.documentHandle)).toString('latin1');
  // Drawing a page alone already gives marks without a picture one of PDFium's: compare with the unchanged line drawn.
  await draw(sourceText);
  const before = save();
  const answer = await draw(text);
  assert.equal(answer.supported, true, answer.reason);
  assert.ok(save() === before, 'the preview changed the document');
  return answer;
}

function rendered(bytes, rect) {
  const session = worker.open(bytes);
  const { pdfium } = worker;
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  const bitmap = pdfium.FPDFBitmap_Create(1000, 600, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, 1000, 600, 0xffffffff);
    // Annotations, LCD text, reversed byte order: the flags of a tile.
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, 1000, 600, 0, 0x01 | 0x02 | 0x10);
    const stride = pdfium.FPDFBitmap_GetStride(bitmap);
    const start = pdfium.FPDFBitmap_GetBuffer(bitmap);
    const rows = [];
    for (let row = 0; row < rect.height; row += 1) {
      const from = start + (rect.y + row) * stride + rect.x * 4;
      rows.push(Buffer.from(pdfium.pdfium.HEAPU8.slice(from, from + rect.width * 4)));
    }
    return Buffer.concat(rows);
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
  }
}

const quadOf = (from, to, y = 200) => [at(from), y + 9, at(to), y + 9, at(from), y - 3, at(to), y - 3];
const markOf = (Subtype, from, to) => ({ Subtype, C: [1, 0, 0], Rect: [at(from), 197, at(to), 209], QuadPoints: quadOf(from, to) });
const PICTURES = {
  'a bold word and a raised digit behind the line': [[say('one two six'), part('bold', 12), part('2', 16, { font: 'F0', size: 6, y: 204 }), bar(12, 16)], []],
  'drawn underlines': [[say('one two six'), bar(0, 3), bar(4, 7), bar(8, 11)], []],
  'a drawn marker behind the text': [[`1 1 0 rg ${at(4)} 197 18 11 re f 0 g`, say('one two six')], []],
  'a highlight': [[say('one two six')], [markOf('Highlight', 4, 11)]],
  'a wavy underline': [[say('one two six')], [markOf('Squiggly', 4, 7)]],
  'a mark over two lines': [[say('one two six'), say('six ten', 188)],
    [{ ...markOf('Underline', 4, 7), Rect: [at(0), 185, at(11), 209], QuadPoints: [...quadOf(4, 11), ...quadOf(0, 3, 188)] }]],
  'a mark with a picture of its own over two lines': [[say('one two six'), say('six ten', 188)],
    [{ ...markOf('Highlight', 4, 11), Rect: [at(0), 185, at(11), 209], picture: true,
      QuadPoints: [...quadOf(4, 11), ...quadOf(0, 3, 188)] }]],
  'a mark with a picture of its own on one line': [[say('one two six')], [{ ...markOf('Highlight', 4, 11), picture: true }]],
  'a strike of another program that reaches beyond its lines': [[say('one two six'), say('six ten', 188)],
    [{ ...markOf('StrikeOut', 4, 11), Rect: [at(0) - 5, 184, at(11) + 5, 210], picture: true,
      QuadPoints: [...quadOf(4, 11), ...quadOf(0, 3, 188)] }]],
  'a framed button': [[say('one two six')], [{ Subtype: 'Widget', FT: 'Btn', Ff: 65536, MK: { BC: [1, 0, 0] },
    BS: { W: 1, S: 'S' }, Rect: [at(8) - 1, 197, at(11) + 1, 209] }]],
  'a framed link': [[say('one two six')], [{ Subtype: 'Link', Rect: [at(8), 197, at(11), 209], Border: [0, 0, 1], C: [0, 0, 1] }]],
};
test('an inline edit keeps the hidden border out of both the old and new link position', async () => {
  const [content, annotations] = PICTURES['a framed link'];
  const { pieces } = await preview(await fixture(content, annotations), 'one two six', 'one twenty six', false);
  assert.equal(pieces.length, 1);
  const pixels = pieces[0].pixels;
  let blue = 0;
  for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 2] - pixels[at] > 60) blue++;
  assert.equal(blue, 0);
});

for (const [name, [content, annotations]] of Object.entries(PICTURES)) {
  test(`preview and saved file look the same: ${name}`, async () => {
    const bytes = await fixture(content, annotations);
    for (const text of ['one twenty six', 'one six']) {
      const { saved } = await change(bytes, 'one two six', text);
      const { rect, pieces } = await preview(bytes, 'one two six', text);
      assert.equal(pieces.length, 1);
      const expected = rendered(saved, rect);
      const drawn = Buffer.from(pieces[0].pixels);
      if (process.env.TM_DUMP) {
        const fs = await import('node:fs');
        for (const [kind, data] of Object.entries({ soll: expected, ist: drawn })) {
          fs.writeFileSync(`${process.env.TM_DUMP}/${name.replaceAll(' ', '-')}-${text.replaceAll(' ', '_')}-${kind}-${rect.width}x${rect.height}.rgba`, data);
        }
      }
      let different = 0;
      const places = [];
      for (let index = 0; index < expected.length; index += 4) {
        if ([0, 1, 2].some(channel => Math.abs(expected[index + channel] - drawn[index + channel]) > 24)) {
          different += 1;
          places.push([rect.x + index / 4 % rect.width, rect.y + Math.floor(index / 4 / rect.width)]);
        }
      }
      assert.ok(different <= 4, `${text}: ${different} pixels differ, first at ${places[0]}, last at ${places.at(-1)}`);
      worker.closeSessions();
    }
  });
}

test('a mark of another program over two lines: the line that is not changed looks exactly as before', async () => {
  const bytes = await fixture([say('one two six'), say('six ten', 188)], [{ ...markOf('Highlight', 4, 11), Rect: [at(0), 185, at(11), 209],
    picture: true, QuadPoints: [...quadOf(4, 11), ...quadOf(0, 3, 188)] }]);
  // The picture is a green bar along the second line; PDFium's own would be red over both.
  const second = { x: 76, y: 208, width: 200, height: 24 };
  const before = rendered(bytes, second);
  const { saved } = await change(bytes, 'one two six', 'one twenty six');
  assert.ok(before.equals(rendered(saved, second)));
});

test('a page is parsed once for the lines of a text and the commit after them', async () => {
  const session = worker.open(await fixture([say('Alpha Beta'), bar(0, 10)]));
  const line = read(session).find(object => object.typeName === 'text');
  const { FPDF_LoadPage } = worker.pdfium;
  let parsed = 0;
  const ask = async () => {
    parsed = 0;
    await worker.api.executeEngineSessionRequest(worker.pdfium, { type: 'lineCompanions', requestId: 'lines', sessionId: session.id,
      revision: session.revision, payload: { pageIndex: 0, stableId: line.stableId, sourceText: 'Alpha Beta', text: 'Alpha Beta Gamma' } });
    return parsed;
  };
  worker.pdfium.FPDF_LoadPage = (...args) => { parsed += 1; return FPDF_LoadPage(...args); };
  try {
    // The first request loads the shared page, which every reader of this state of the page takes, the commit too.
    assert.deepEqual([await ask(), session.inspectionPage?.pageIndex, await ask()], [1, 0, 0]);
  } finally { worker.pdfium.FPDF_LoadPage = FPDF_LoadPage; }
});

test('a missing letter typed and let go while the shaper still loads: the request waits for it', async () => {
  const cold = await inspectionWorker({ extraExports: ['executeEngineSessionRequest', 'initializeComplexTextShaper', 'putSessionResource'] });
  try {
    const root = new URL('../../../../../', import.meta.url);
    const session = cold.open(new Uint8Array(await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url))));
    const line = cold.inspect(session).textLines.find(item => item.text.startsWith('Beratung'));
    const face = new Uint8Array(await readFile(new URL('packages/pdf-editor/assets/fallback-fonts/latin/SourceSerif4-Regular.ttf', root)));
    const hash = createHash('sha256').update(face).digest('hex');
    await cold.api.putSessionResource(cold.pdfium, session, { hash, kind: 'font', bytes: face, format: 'ttf' });
    // As the first picture of the line leaves it: asked for, not there yet.
    const loading = cold.api.initializeComplexTextShaper(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href);
    });
    const { response } = await cold.api.executeEngineSessionRequest(cold.pdfium, createEngineRequest({ requestId: 'r1',
      type: EngineRequestType.LINE_COMPANIONS, sessionId: session.id, revision: session.revision,
      payload: { pageIndex: 0, stableId: line.stableId, sourceText: line.text, text: `${line.text}Ü`,
        fontSupplement: { hashes: [hash], sameFamily: true } } }));
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.deepEqual(response.result.paths, []);
    await loading;
  } finally { cold.close(); }
});
