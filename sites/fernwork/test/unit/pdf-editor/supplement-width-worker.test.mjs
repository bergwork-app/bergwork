import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { stretchTrueType } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-embolden.js';

// "Übergröße" typed into a condensed Futura stood a fifth wider beside it (wikimedia London_Olympic_Marathon_Map_2012): the
// letters that complete a font get its width.
let worker;
let documentHandle;
const TEXT = 'Handlungen bei Mondlicht';
before(async () => { worker = await inspectionWorker({ extraExports: ['supplementFaceFor', 'glyphContours'] }); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

const file = name => readFile(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${name}`, import.meta.url)).then(bytes => new Uint8Array(bytes));
async function load(bytes) {
  const doc = await PDFDocument.create();
  doc.addPage();
  documentHandle = worker.open(new Uint8Array(await doc.save())).documentHandle;
  const { wasmExports } = worker.pdfium.pdfium;
  const data = wasmExports.malloc(bytes.length);
  worker.pdfium.pdfium.HEAPU8.set(bytes, data);
  try { return worker.pdfium.FPDFText_LoadFont(documentHandle, data, bytes.length, 2, true); } finally { wasmExports.free(data); }
}
const box = (font, letter) => {
  const points = worker.api.glyphContours(worker.pdfium, font, letter).flat();
  const [xs, ys] = [points.map(point => point.x), points.map(point => point.y)];
  return { left: Math.min(...xs), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
};
const advance = (font, letter) => {
  const pointer = worker.pdfium.pdfium.wasmExports.malloc(4);
  try {
    assert.ok(worker.pdfium.FPDFFont_GetGlyphWidth(font, letter.codePointAt(0), 1000, pointer));
    return worker.pdfium.pdfium.HEAPF32[pointer >>> 2];
  } finally { worker.pdfium.pdfium.wasmExports.free(pointer); }
};
const faceFor = (font, ...faces) => worker.api.supplementFaceFor(worker.pdfium,
  { faces: faces.map((face, index) => ({ hash: String(index), font: face, trueType: true })), sameFamily: false }, font, TEXT);

test('stretched letters and accented ones are narrower with the room they take, their height stays', async () => {
  const bytes = await file('LiberationSans-Regular.ttf');
  const [regular, narrow] = [await load(bytes), await load(stretchTrueType(bytes, 0.8))];
  for (const letter of ['n', 'O', 'Ü', 'ö', 'ß', '€', 'i']) {
    const [was, is] = [box(regular, letter), box(narrow, letter)];
    assert.ok(Math.abs(is.width / was.width - 0.8) < 0.015, `${letter}: ${is.width / was.width}`);
    assert.ok(Math.abs(is.left - was.left * 0.8) < 0.003, `${letter} begins at ${is.left}, not ${was.left * 0.8}`);
    assert.ok(Math.abs(is.height - was.height) < 0.002, letter);
    assert.ok(Math.abs(advance(narrow, letter) / advance(regular, letter) - 0.8) < 0.01, `${letter} advance`);
  }
  assert.equal(stretchTrueType(bytes, 1), bytes);
});

for (const [name, factor] of [['condensed', 0.84], ['wide', 1.12]]) {
  test(`the letters that complete a ${name} font get its width`, async () => {
    const bytes = await file('LiberationSans-Regular.ttf');
    const [regular, font] = [await load(bytes), await load(stretchTrueType(bytes, factor))];
    const face = faceFor(font, regular);
    assert.ok(Math.abs(face.stretch - factor) < 0.02, String(face.stretch));
    assert.ok(Math.abs(face.thicken) < 0.006, `the strokes are measured at that width: ${face.thicken}`);
  });
}

test('a font as wide as the face keeps it, one far off is not followed all the way, a typewriter font never', async () => {
  const bytes = await file('LiberationSans-Regular.ttf');
  const regular = await load(bytes);
  assert.equal(faceFor(regular, regular).stretch, 1);
  assert.equal(faceFor(await load(stretchTrueType(bytes, 0.6)), regular).stretch, 0.78);
  assert.equal(faceFor(await load(await file('LiberationMono-Regular.ttf')), regular).stretch, 1);
});

test('the weight is chosen by the face as it is: a bold font a little wider keeps bold letters', async () => {
  // govdocs1/341709: widened, Regular came closer to the strokes than Bold, and the word was no longer bold.
  const [regular, bold] = [await file('LiberationSerif-Italic.ttf'), await file('LiberationSerif-BoldItalic.ttf')];
  const font = await load(stretchTrueType(bold, 1.1));
  const face = faceFor(font, await load(regular), await load(bold));
  assert.equal(face.hash, '1');
  assert.ok(Math.abs(face.thicken) < 0.004, String(face.thicken));
});

test('letters that do not agree on a width belong to another kind of face: they are not stretched', async () => {
  const sans = await load(await file('LiberationSans-Italic.ttf'));
  for (const name of ['Caveat-Regular.ttf', 'DancingScript-Regular.ttf']) assert.equal(faceFor(await load(await file(name)), sans).stretch, 1, name);
});
