// "m²", "m³" and "3 × 5" typed in Helvetica: PDFium draws ², ³ and × of its own Helvetica much heavier than the letters around them. A
// typed text with one of them is written in the embedded twin, as a whole; a text of the file nobody changed keeps its look.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { calloutWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { drawnTooHeavy } from '../../../../../packages/pdf-editor/src/pdf-editor/text/letters-outside-standard-faces.js';

const skip = !['pdftotext', 'pdffonts', 'qpdf'].every(tool => !spawnSync(tool, ['--version']).error) && 'poppler or qpdf missing';
const work = mkdtempSync(join(tmpdir(), 'metres-'));
test.after(() => rmSync(work, { recursive: true, force: true }));
const WIDTH = 400, HEIGHT = 90, SCALE = 3;
const bounds = { left: 20, bottom: 20, right: 380, top: 70 };
const blank = async () => {
  const document = await PDFLib.PDFDocument.create();
  document.addPage([WIDTH, HEIGHT]);
  return new Uint8Array(await document.save({ useObjectStreams: false }));
};
const box = (contents, more = {}) => ({ targetId: 'a', payload: { pageIndex: 0, subtypeName: 'freetext', bounds, contents, fontSize: 14, fontColor: '#111111', fontFamily: 4, borderWidth: 0, ...more } });
const onPage = text => ({ type: 'object.insert', targetId: 'a', payload: { pageIndex: 0, kind: 'text', text, fontName: 'Helvetica', fontSize: 14, fillColor: '#111111', bounds,
  textBlock: true, block: { width: 360, height: 40, fontSize: 14, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' } } });
const callout = text => ({ targetId: 'a', payload: { pageIndex: 0, ...calloutWrite({ tip: { x: 5, y: 10 }, anchor: { x: 40, y: 60 }, value: text, style: { boxWidth: 340 } }).payload } });

/** The text and the fonts Poppler finds in what the file shows. */
function read(bytes) {
  const file = join(work, 'saved.pdf'), flat = join(work, 'flat.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  const run = (tool, ...args) => execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return { text: run('pdftotext', '-layout', flat, '-').replace(/\s+/gu, ' ').trim(),
    fonts: [...new Set(run('pdffonts', flat).split('\n').slice(2).filter(Boolean).map(line => line.split(/\s+/u)[0].replace(/^[A-Z]{6}\+/u, '')))] };
}
/** The page as PDFium, so the editor, draws it: darkness 0 to 255 per pixel. */
function picture({ pdfium: api }, bytes) {
  const { HEAPU8, wasmExports } = api.pdfium, data = wasmExports.malloc(bytes.length);
  api.pdfium.HEAPU8.set(bytes, data);
  const document = api.FPDF_LoadMemDocument(data, bytes.length, ''), page = api.FPDF_LoadPage(document, 0);
  const width = WIDTH * SCALE, height = HEIGHT * SCALE, bitmap = api.FPDFBitmap_Create(width, height, 0);
  try {
    api.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    api.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 1);
    const start = api.FPDFBitmap_GetBuffer(bitmap), stride = api.FPDFBitmap_GetStride(bitmap), heap = api.pdfium.HEAPU8 || HEAPU8;
    return { width, height, dark: Uint8Array.from({ length: width * height }, (_, index) => 255 - heap[start + Math.floor(index / width) * stride + index % width * 4]) };
  } finally {
    api.FPDFBitmap_Destroy(bitmap); api.FPDF_ClosePage(page); api.FPDF_CloseDocument(document); wasmExports.free(data);
  }
}
const columns = ({ width, height, dark }) => Array.from({ length: width }, (_, x) => { let sum = 0; for (let y = 0; y < height; y += 1) sum += dark[y * width + x]; return sum / 255; });

test('only PDFium\'s regular Helvetica is concerned', () => {
  for (const letter of '²³×') for (const face of ['Helvetica', 'Helvetica-Oblique']) assert.ok(drawnTooHeavy(`5 ${letter}`, face));
  for (const face of ['Helvetica-Bold', 'Times-Roman', 'Courier']) assert.ok(!drawnTooHeavy('5 m²', face), face);
  assert.ok(!drawnTooHeavy('Größe 5° ½ µ', 'Helvetica'));
});

test('typed "m²" is one embedded font, copied as "m²", in a text box, a callout and on the page', { skip }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t), text = 'Wohnen 24,85 m² 3 × 5 m³';
  for (const [way, make] of Object.entries({ box, callout, onPage })) {
    const session = worker.open(await blank(), way);
    await worker.apply(session, [make(text)]);
    assert.deepEqual(read(await worker.save(session)), { text, fonts: ['LiberationSans'] }, way);
  }
  const plain = worker.open(await blank(), 'plain');
  await worker.apply(plain, [box('Wohnen 24,85 m')]);
  assert.deepEqual(read(await worker.save(plain)).fonts, ['Helvetica'], 'without them nothing is embedded');
});

test('"²" typed into a Helvetica text that had none: the rest of the line looks as before', { skip }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t), session = worker.open(await blank(), 'later');
  await worker.apply(session, [box('Wohnen Größe 24,85 m')]);
  const cold = worker.open(await worker.save(session), 'cold');
  const before = picture(worker, await worker.save(cold));
  const annotationObjectNumber = (await PDFLib.PDFDocument.load(await worker.save(cold))).getPages()[0].node.Annots().get(0).objectNumber;
  await worker.apply(cold, [box('Wohnen Größe 24,85 m²', { annotationObjectNumber })]);
  const saved = await worker.save(cold), after = picture(worker, saved);
  assert.deepEqual(read(saved), { text: 'Wohnen Größe 24,85 m²', fonts: ['LiberationSans'] });
  const [old, now] = [columns(before), columns(after)], end = old.findLastIndex(value => value > 1), start = old.findIndex(value => value > 1);
  assert.ok(Math.abs(now.findIndex(value => value > 1) - start) <= 1, 'starts at the same place');
  const sum = list => list.slice(start, end + 1).reduce((total, value) => total + value, 0);
  assert.ok(Math.abs(sum(now) / sum(old) - 1) < 0.06, `as dark as before: ${sum(now)} / ${sum(old)}`);
  // The gaps between the words stand where they stood (no letter moved by more than a third of a point).
  const gaps = list => { const out = []; let from = -1; for (let x = start; x <= end; x += 1) { if (list[x] < 0.3) { if (from < 0) from = x; } else { if (from >= 0 && x - from > 8) out.push(x); from = -1; } } return out; };
  assert.equal(gaps(old).length, 3, 'three gaps between four words');
  assert.equal(gaps(now).length, gaps(old).length);
  gaps(now).forEach((x, index) => assert.ok(Math.abs(x - gaps(old)[index]) <= 1, `word ${index + 2}: ${x} / ${gaps(old)[index]}`));
});

test('a text of the file with "m²" that is only recoloured keeps its font', { skip }, async t => {
  // Without the twin the box is written as other programs write it: Helvetica, not embedded.
  const offline = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  t.after(() => { globalThis.fetch = offline; });
  const worker = await nativeAnnotationWorker(t), session = worker.open(await blank(), 'offline');
  await worker.apply(session, [box('Bad 5 m²')]);
  assert.deepEqual(read(await worker.save(session)), { text: 'Bad 5 m²', fonts: ['Helvetica'] }, 'offline nothing is refused');
  const cold = worker.open(await worker.save(session), 'foreign');
  const annotationObjectNumber = (await PDFLib.PDFDocument.load(await worker.save(cold))).getPages()[0].node.Annots().get(0).objectNumber;
  globalThis.fetch = offline;
  serveBundledFontsToWorker(t);
  await worker.apply(cold, [box('Bad 5 m²', { annotationObjectNumber, fontColor: '#c00000' })]);
  assert.deepEqual(read(await worker.save(cold)), { text: 'Bad 5 m²', fonts: ['Helvetica'] });
  await worker.apply(cold, [box('Bad 5,2 m²', { annotationObjectNumber })]);
  assert.deepEqual(read(await worker.save(cold)), { text: 'Bad 5,2 m²', fonts: ['LiberationSans'] }, 'changed here, it is typed text');
});
