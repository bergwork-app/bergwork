// The commit of one line on a page with thousands of text objects reads their texts in one pass. PDFium walks the whole
// page for the text of each object: on a USGS map that took 50 s, past the 45 s limit of a request, and the change was lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

test('the text objects a line is found among are read in one pass, with the same texts', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1000, 1000]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 400; i += 1) page.drawText(`Label ${1000 + i}`, { x: 20 + (i % 10) * 95, y: 970 - Math.floor(i / 10) * 24, size: 9, font });
  const worker = await inspectionWorker({ extraExports: ['collectTextObjectCandidates', 'collectTextObjectCandidatesOf'] });
  try {
    const { api, pdfium } = worker;
    const session = worker.open(await doc.save());
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0), textPage = pdfium.FPDFText_LoadPage(pageHandle);
    const { FPDFTextObj_GetText } = pdfium;
    let calls = 0;
    pdfium.FPDFTextObj_GetText = (...args) => { calls += 1; return FPDFTextObj_GetText(...args); };
    try {
      const texts = api.collectTextObjectCandidates(pdfium, pageHandle, textPage).map(item => item.text);
      assert.equal(calls, 0, 'no walk over the page per object');
      const native = api.collectTextObjectCandidatesOf(pdfium, pageHandle, textPage).map(item => item.text);
      assert.ok(calls >= 400);
      assert.deepEqual(texts, native);
      assert.equal(texts.length, 400);
    } finally {
      pdfium.FPDFTextObj_GetText = FPDFTextObj_GetText;
      pdfium.FPDFText_ClosePage(textPage); pdfium.FPDF_ClosePage(pageHandle);
    }
  } finally { worker.close(); }
});

// The same words three times on a dense page, each line in two objects so it is found as a group: upright twice, turned once.
test('of several lines with the same text only the asked one changes, turned text included', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1000, 1000]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 300; i += 1) page.drawText(`Label ${1000 + i}`, { x: 20 + (i % 10) * 95, y: 480 - Math.floor(i / 10) * 15, size: 9, font });
  const gap = font.widthOfTextAtSize('SAME ', 20);
  const places = [{ x: 100, y: 900, turn: 0 }, { x: 100, y: 800, turn: 0 }, { x: 700, y: 600, turn: 90 }];
  for (const { x, y, turn } of places) for (const [word, along] of [['SAME', 0], ['TEXT', gap]]) {
    page.drawText(word, { x: x + (turn ? 0 : along), y: y + (turn ? along : 0), size: 20, font, rotate: degrees(turn) });
  }
  const bytes = await doc.save();
  const worker = await inspectionWorker();
  try {
    for (let asked = 0; asked < places.length; asked += 1) {
      const session = worker.open(bytes.slice());
      const lines = () => worker.inspect(session).textLines.filter(line => line.text.startsWith('SAME'))
        .map(line => ({ line, at: places.findIndex(place => Math.abs(place.x - line.baseline.x) < 2 && Math.abs(place.y - line.baseline.y) < 2) }));
      const target = lines().find(item => item.at === asked)?.line;
      assert.ok(target, `line ${asked} is read as one line`);
      await worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: `t${asked}`, revision: session.revision, payload: { commands: [
        { commandId: 'c', type: 'text.replace', targetId: target.stableId, payload: { text: 'SAME TEAM', sourceText: target.text, semanticText: true, fontOverride: false, allowNaturalWidth: true } }] } });
      const after = Object.fromEntries(lines().map(item => [item.at, item.line.text]));
      assert.deepEqual(after, Object.fromEntries(places.map((_, at) => [at, at === asked ? 'SAME TEAM' : 'SAME TEXT'])));
    }
  } finally { worker.close(); }
});

test('the worker reports before and after a slow call of PDFium, so several in a row are no silence', async () => {
  const posts = [], { performance } = globalThis;
  const worker = await inspectionWorker({ extraExports: ['announceSlowCalls', 'trackEngineRequest'], onPost: message => posts.push(message) });
  let now = 10_000;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  try {
    worker.api.trackEngineRequest('r1', true);
    const pdfium = worker.api.announceSlowCalls({ FPDF_LoadPage: handle => { now += 20_000; return handle + 1; } });
    assert.deepEqual([pdfium.FPDF_LoadPage(1), pdfium.FPDF_LoadPage(2)], [2, 3]);
    assert.deepEqual(posts.map(post => [post.type, post.requestIds]), Array(3).fill(['engine-heartbeat', ['r1']]));
  } finally {
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: performance });
    worker.api.trackEngineRequest('r1', false);
    worker.close();
  }
});
