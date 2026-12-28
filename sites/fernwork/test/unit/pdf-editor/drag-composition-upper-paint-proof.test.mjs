import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { BlendMode, PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Dense plan (dense-plan-drag-image-missing-without-edit): the drag composition proves every later object that paints
// into the crop source-over safe. The native proof walks and renders the whole page per object (~3.4 ms on a
// 43 518-object plan), so the map label's ~1 300–20 000 overlapping later paths never fitted the 2.5 s budget and the
// drag showed an outline. An opaque, normally blended non-Form object is now proven by its state alone. A later object
// that is blended or soft-masked must still keep the outline, and a transparent one still takes the native proof.

let runtime = null;
async function loadRuntime() {
  if (runtime) return runtime;
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'openEngineSession', 'closeEngineSession', 'renderSessionDragComposition', 'fidelityBaselineYieldChannel'];
  const bundle = await build({ stdin: { contents: `${source}\nexport { ${exported.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  runtime = { api, pdfium };
  return runtime;
}

test.after(() => {
  runtime?.api.fidelityBaselineYieldChannel?.port1.close();
  runtime?.api.fidelityBaselineYieldChannel?.port2.close();
});

// Object 0 a background line, 1 the label, then `later` boxes drawn over the label.
async function planPdf(later) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([600, 400]);
  page.drawLine({ start: { x: 20, y: 20 }, end: { x: 580, y: 380 }, thickness: 0.5, color: rgb(0.3, 0.3, 0.3) });
  page.drawText('Feldweg Ost 12', { x: 200, y: 200, size: 14, font });
  for (const options of later) {
    page.drawRectangle({ x: 230, y: 195, width: 30, height: 20, color: rgb(0.8, 0.2, 0.2), ...options });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

async function compose(later) {
  const { api, pdfium } = await loadRuntime();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await planPdf(later),
    requestedSessionId: `upper-paint-${Math.random()}`, warmFidelityBaseline: false } });
  const original = pdfium.PDFiumExt_RenderPageObjectIsolation;
  const proven = [];
  pdfium.PDFiumExt_RenderPageObjectIsolation = (...args) => { proven.push(args[2]); return original(...args); };
  try {
    const result = await api.renderSessionDragComposition(pdfium, session, { pageIndex: 0, pageEpoch: 0, scale: 2,
      rotation: 0, crop: { x: 150, y: 150, width: 200, height: 100 }, jobId: 'upper-paint',
      targetKind: 'object', edit: { objectIndex: 1, typeName: 'text', pageIndex: 0 } });
    return { result, nativeProofs: proven.length };
  } finally {
    pdfium.PDFiumExt_RenderPageObjectIsolation = original;
    api.closeEngineSession(pdfium, session);
  }
}

test('opaque later boxes over the label are proven without the native page render', async () => {
  const { result, nativeProofs } = await compose([{}, { color: rgb(0.1, 0.6, 0.2) }, {}]);
  assert.equal(result.previewKind, 'raster', result.reason);
  assert.deepEqual(Array.from(result.mapping.objectIndexes), [1]);
  assert.ok(result.upperWidth > 1, 'the boxes paint into the crop and get the upper layer');
  assert.equal(nativeProofs, 1, 'only the label itself takes the native proof');
});

test('a multiply-blended later box over the label keeps the outline', async () => {
  const { result, nativeProofs } = await compose([{}, { blendMode: BlendMode.Multiply }]);
  assert.equal(result.previewKind, 'outline');
  assert.equal(result.reason, 'unproven-upper-paint');
  assert.equal(nativeProofs, 2, 'the blended box took the native proof and failed it');
});

test('a translucent later box over the label still takes the native proof and is admitted', async () => {
  const { result, nativeProofs } = await compose([{ opacity: 0.4 }]);
  assert.equal(result.previewKind, 'raster', result.reason);
  assert.ok(result.upperWidth > 1);
  assert.equal(nativeProofs, 2, 'label and translucent box');
});
