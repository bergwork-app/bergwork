import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { emboldenTrueType } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-embolden.js';

// Umlauts typed into Courier New or a Light cut came from a Regular face and stood out black (govdocs1/974548, zugferd,
// CompactedPDFSyntaxMatrix). They get the strokes of the line now: the lightest face, made thinner.
let worker;
let documentHandle;
const TEXT = 'Handlungen bei Mondlicht';
before(async () => { worker = await inspectionWorker({ extraExports: ['supplementFaceFor', 'strokeThickness', 'glyphContours'] }); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

const file = name => readFile(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${name}`, import.meta.url)).then(bytes => new Uint8Array(bytes));
async function load(bytes) {
  documentHandle = worker.open(new Uint8Array(await (async () => { const doc = await PDFDocument.create(); doc.addPage(); return doc.save(); })())).documentHandle;
  const { wasmExports } = worker.pdfium.pdfium;
  const data = wasmExports.malloc(bytes.length);
  worker.pdfium.pdfium.HEAPU8.set(bytes, data);
  try { return worker.pdfium.FPDFText_LoadFont(documentHandle, data, bytes.length, 2, true); } finally { wasmExports.free(data); }
}
const thickness = (...fonts) => worker.api.strokeThickness(worker.pdfium, fonts, TEXT);
const height = (font, letter) => {
  const ys = worker.api.glyphContours(worker.pdfium, font, letter).flat().map(point => point.y);
  return Math.max(...ys) - Math.min(...ys);
};

for (const name of ['LiberationMono-Regular.ttf', 'Carlito-Regular.ttf']) {
  test(`letters for a thin cut of ${name} get its strokes and keep their height`, async () => {
    const bytes = await file(name);
    const [regular, bold, thin] = [await load(bytes), await load(await file(name.replace('Regular', 'Bold'))), await load(emboldenTrueType(bytes, -0.03))];
    const face = worker.api.supplementFaceFor(worker.pdfium, { faces: [{ hash: 'r', font: regular }, { hash: 'b', font: bold }], sameFamily: true }, thin, TEXT);
    assert.equal(face.hash, 'r');
    assert.ok(face.thicken < -0.02 && face.thicken > -0.045, String(face.thicken));
    const made = await load(emboldenTrueType(bytes, face.thicken));
    const [wanted, got, plain] = thickness(thin, made, regular);
    assert.ok(Math.abs(got / wanted - 1) < 0.12, `${got} for ${wanted}`);
    assert.ok(plain / wanted > 1.3, 'the face itself is much bolder');
    for (const letter of 'Hnx') assert.ok(Math.abs(height(made, letter) - height(regular, letter)) < 0.004, letter);
  });
}

test('the thin strokes of a serif face are not worn away', async () => {
  const bytes = await file('LiberationSerif-Regular.ttf');
  const [regular, thin] = [await load(bytes), await load(emboldenTrueType(bytes, -0.02))];
  const face = worker.api.supplementFaceFor(worker.pdfium, { faces: [{ hash: 'r', font: regular }], sameFamily: true }, thin, TEXT);
  assert.ok(face.thicken < 0 && face.thicken >= -0.012, String(face.thicken));
});

test('a font as strong as the face takes its letters as they are', async () => {
  const regular = await load(await file('LiberationSans-Regular.ttf'));
  const face = worker.api.supplementFaceFor(worker.pdfium, { faces: [{ hash: 'r', font: regular }], sameFamily: true }, regular, TEXT);
  assert.equal(face.thicken, 0);
});
