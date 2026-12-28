// Enter at the end of a line of body text: the lines below go down by the new one, in the same step, and keep their letters. Read from the
// saved page. The commands are built as the editor builds them: the frame, then the engine's plan of what stands below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { lineCompanionCommandInputs } from '../../../../../packages/pdf-editor/src/pdf-editor/model/line-companion-commands.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] });
test.after(() => worker.close());
const SIZE = 12, STEP = 15, FIRST = 700;
const LINES = ['The first line of a paragraph', 'goes on in a second line', 'and ends in größeren Äpfeln.', 'Another paragraph far below'];
const TOPS = [0, STEP, 2 * STEP, 2 * STEP + 60];

async function plan(extra = () => {}, turn = 0) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([400, 800]);
  LINES.forEach((text, index) => page.drawText(text, { x: 50, y: FIRST - TOPS[index], size: SIZE, font }));
  extra(page, doc, font);
  if (turn) page.setRotation({ type: 'degrees', angle: turn });
  return doc.save({ useObjectStreams: false });
}
/** Presses Enter behind the first line and types; gives the engine's plan and the texts with their places before and after. */
async function enter(bytes, line = 0) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  try {
    await engine.open(bytes, { pageIds: ['page'], warmFidelityBaseline: false });
    const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'room', checkpointEvery: 0 });
    const read = async () => {
      const { objects } = await engine.inspectPage({ pageId: 'page', pageIndex: 0 });
      return new Map(objects.filter(object => object.text?.trim()).map(object => [object.text.trim(), object]));
    };
    const before = await read(), target = before.get(LINES[line]), { bounds } = target, height = bounds.top - bounds.bottom, width = bounds.right - bounds.left;
    const { paths, blocked } = await engine.lineCompanions({ pageIndex: 0, stableId: target.stableId,
      below: { stableIds: [target.stableId], step: STEP, width, size: SIZE } });
    const frame = createPdfCommand({ commandId: 'frame', type: 'text-block.replace', targetId: target.stableId, payload: { pageIndex: 0, textFrame: true,
      text: `${LINES[line]}\nnew line`, sourceText: LINES[line], fontSize: SIZE, targetSourceX: bounds.left, targetSourceY: 800 - bounds.top, targetSourceW: width, targetSourceH: height,
      block: { width, height, fontSize: SIZE, lineHeight: STEP / SIZE, align: 'left', verticalAlign: 'top', overflow: 'visible' } } });
    const { hash, bytes: copy } = await engine.checkpoint({ retainAsResource: true });
    if (hash) await kernel.registerResource({ hash, kind: 'pdf-snapshot', bytes: copy });
    await kernel.execute({ label: 'enter', commands: [frame, ...lineCompanionCommandInputs({ paths }, { pageIndex: 0, prefix: 'below' }).map(input => createPdfCommand(input))],
      inverseCommands: [createPdfCommand({ commandId: 'back', type: 'text-block.replace', targetId: target.stableId, payload: { pageIndex: 0, text: LINES[line] } })] });
    return { blocked, moved: paths.length, before, after: await read() };
  } finally { await engine.close(); }
}
/** The heights of the lines (their lowest dark rows, in points from the top) in the picture the engine draws while the line is typed. */
async function whileTyping(bytes, text, keys = [text], between = async () => {}) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  try {
    await engine.open(bytes, { pageIds: ['page', 'next'].slice(0, (await PDFDocument.load(bytes)).getPageCount()), warmFidelityBaseline: false });
    const target = (await engine.inspectPage({ pageId: 'page', pageIndex: 0 })).objects.find(object => object.text?.trim() === LINES[0]);
    const { bounds, stableId } = target, width = bounds.right - bounds.left, height = bounds.top - bounds.bottom;
    const place = { sourceX: bounds.left, sourceY: 800 - bounds.top, sourceW: width, sourceH: height };
    let result;
    for (const [index, typed] of keys.entries()) {
      if (index) await between(engine);
      result = await engine.textEditPreview({ op: 'render', editId: 'typing', seq: index + 1, scale: 2, pageId: 'page', pageIndex: 0, stableId, sourceText: LINES[0], text: typed, ...place, fontSize: SIZE,
        below: [stableId], frame: { type: 'text-block.replace', payload: { textFrame: true, text: typed, sourceText: LINES[0], fontSize: SIZE, targetSourceX: place.sourceX, targetSourceY: place.sourceY,
          targetSourceW: width, targetSourceH: height, block: { width, height, fontSize: SIZE, lineHeight: STEP / SIZE, align: 'left', verticalAlign: 'top', overflow: 'visible' } } } });
    }
    assert.equal(result.supported, true, result.reason);
    const [piece] = result.pieces, rows = [];
    for (let y = 0; y < piece.height; y += 1) {
      let ink = 0;
      for (let x = 0; x < piece.width; x += 1) if (piece.pixels[y * piece.stride + x * 4] < 128) ink += 1;
      rows.push(ink);
    }
    // The letters without a tail end on the baseline: the last row with much ink of each line.
    return LINES.map((_, index) => index).concat(4).map(index => FIRST_ROW(index)).filter(at => { const row = Math.round(at * 2) - piece.y; return row > 3 && row < piece.height && Math.max(...rows.slice(row - 3, row + 1)) > 20; });
  } finally { await engine.close(); }
}
const FIRST_ROW = index => 800 - FIRST + index * STEP;
const down = (result, text) => Math.round((result.before.get(text).bounds.bottom - result.after.get(text).bounds.bottom) * 100) / 100;

test('the rest of the paragraph goes down by one line, letters and all; what stands far below stays', async () => {
  const result = await enter(await plan());
  assert.equal(result.blocked, false);
  assert.deepEqual(LINES.slice(1).map(text => down(result, text)), [STEP, STEP, 0]);
});
test('from the middle of the paragraph only what is below it', async () => {
  const result = await enter(await plan(), 1);
  assert.deepEqual([LINES[0], LINES[2], LINES[3]].map(text => down(result, text)), [0, STEP, 0]);
});
test('a paragraph close below goes along, the gap between them stays', async () => {
  const result = await enter(await plan((page, _doc, font) => page.drawText('Next paragraph', { x: 50, y: FIRST - 2 * STEP - 22, size: SIZE, font })));
  assert.equal(down(result, 'Next paragraph'), STEP);
  assert.equal(down(result, LINES[3]), 0);
});

test('the picture while typing shows the lines where the commit puts them', async () => {
  const bytes = await plan();
  assert.deepEqual(await whileTyping(bytes, `${LINES[0]}\nnew line of text`), [0, 1, 2, 3].map(FIRST_ROW));
  assert.deepEqual(await whileTyping(bytes, `${LINES[0]} on`), [0, 1, 2].map(FIRST_ROW), 'without Enter all stand where they stood');
});

test('another page is read while the line is typed: the next key does not ask the page that was given up', async t => {
  const bytes = await plan((_page, doc) => doc.addPage([400, 800])), { pdfium } = worker, closed = new Set(), asked = [];
  const { FPDF_LoadPage: load, FPDF_ClosePage: close, FPDFPage_GetObject: get } = pdfium;
  t.after(() => Object.assign(pdfium, { FPDF_LoadPage: load, FPDF_ClosePage: close, FPDFPage_GetObject: get }));
  pdfium.FPDF_LoadPage = (...args) => { const page = load(...args); closed.delete(page); return page; };
  pdfium.FPDF_ClosePage = page => { closed.add(page); return close(page); };
  pdfium.FPDFPage_GetObject = (page, index) => { if (closed.has(page)) { asked.push(index); return 0; } return get(page, index); };
  const text = `${LINES[0]}\nnew line of text`;
  const rows = await whileTyping(bytes, text, [text.slice(0, -5), text], engine => engine.inspectPage({ pageId: 'next', pageIndex: 1 }));
  assert.deepEqual(asked, [], 'objects of a page that is closed');
  assert.deepEqual(rows, [0, 1, 2, 3].map(FIRST_ROW));
});

test('a page that draws every word on its own: more moves than a step holds commands', async () => {
  const words = 300, across = 10;
  const bytes = await (async () => {
    const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([400, 800]);
    page.drawText(LINES[0], { x: 50, y: FIRST, size: SIZE, font });
    for (let index = 0; index < words; index += 1) page.drawText(`w${index}`, { x: 50 + (index % across) * 30, y: FIRST - STEP * (1 + Math.floor(index / across)), size: SIZE, font });
    return doc.save({ useObjectStreams: false });
  })();
  const result = await enter(bytes);
  assert.equal(result.blocked, false);
  assert.ok(result.moved > 256, `${result.moved} moves`);
  for (const word of ['w0', 'w155', 'w299']) assert.equal(down(result, word), STEP, word);
});

const IN_THE_WAY = {
  'an underlined line': page => page.drawLine({ start: { x: 50, y: FIRST - STEP - 2 }, end: { x: 170, y: FIRST - STEP - 2 }, thickness: 0.8 }),
  'a drawn line': page => page.drawLine({ start: { x: 50, y: FIRST - 2 * STEP - 8 }, end: { x: 300, y: FIRST - 2 * STEP - 8 } }),
  'text beside it, a table': (page, _doc, font) => page.drawText('12.50', { x: 330, y: FIRST - STEP, size: SIZE, font }),
  'a form field': (page, doc) => doc.getForm().createTextField('name').addToPage(page, { x: 200, y: FIRST - 2 * STEP - 20, width: 100, height: 14 }),
  'a mark on the text': (page, doc) => page.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [50, FIRST - STEP - 3, 120, FIRST - STEP + 10],
    QuadPoints: [50, FIRST - STEP + 10, 120, FIRST - STEP + 10, 50, FIRST - STEP - 3, 120, FIRST - STEP - 3], Contents: PDFString.of('x'), [PDFName.of('F')]: 4 }))),
};
for (const [name, extra] of Object.entries(IN_THE_WAY)) test(`${name} in the way: nothing moves and the editor is told`, async () => {
  const result = await enter(await plan(extra));
  assert.equal(result.blocked, true);
  assert.equal(result.moved, 0);
  assert.deepEqual(LINES.slice(1).map(text => down(result, text)), [0, 0, 0]);
});
test('the ground of the page and a box around everything are no obstacle', async () => {
  const result = await enter(await plan(page => page.drawRectangle({ x: 20, y: 40, width: 360, height: 740, borderWidth: 1, opacity: 0 })));
  assert.equal(result.blocked, false);
  assert.equal(down(result, LINES[1]), STEP);
});
