// Where a picture with a mask paints on the page (`alphaOnly`): drawn alone, without a copy of the page, so it works on a dense
// plan as well. There a click on a road sign took the line that runs hidden behind it (2026-12-25).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, renderSessionImagePreview, fidelityBaselineYieldChannel };`,
  resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

const SIZE = 40;
/** Clear but for its upper left quarter (mask: `true`), or without a mask. */
function picture(doc, masked) {
  const smask = masked ? doc.context.register(doc.context.flateStream(new Uint8Array(SIZE * SIZE).map((_, at) =>
    (at % SIZE < SIZE / 2 && at < SIZE * SIZE / 2 ? 255 : 0)), { Type: 'XObject', Subtype: 'Image', Width: SIZE, Height: SIZE, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })) : null;
  return doc.context.register(doc.context.flateStream(new Uint8Array(SIZE * SIZE * 3).fill(120), { Type: 'XObject', Subtype: 'Image',
    Width: SIZE, Height: SIZE, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, ...(smask ? { SMask: smask } : {}) }));
}
const PLACES = { upright: '80 0 0 60 50 50', mirrored: '-80 0 0 60 130 50', 'turned 90': '0 80 -60 0 120 50', slanted: '60 20 -20 60 80 50' };
for (const [place, matrix] of Object.entries(PLACES)) for (const masked of [true, false]) {
  test(`${place}, ${masked ? 'with a mask' : 'without one'}: the parts that paint, in the picture's own axes`, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    const name = page.node.newXObject('Im', picture(doc, masked));
    page.node.addContentStream(doc.context.register(doc.context.flateStream(`q ${matrix} cm ${name} Do Q`)));
    const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(await doc.save({ useObjectStreams: false })), requestedSessionId: `${place}${masked}`, warmFidelityBaseline: false } });
    try {
      const { stableId } = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'image');
      const quick = api.renderSessionImagePreview(pdfium, session, { stableId, maxEdge: 40, alphaOnly: true });
      const whole = api.renderSessionImagePreview(pdfium, session, { stableId, maxEdge: 40 });
      assert.deepEqual([quick.width, quick.height], [whole.width, whole.height]);
      for (const [u, v] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const at = (Math.floor(v * quick.height) * quick.width + Math.floor(u * quick.width)) * 4 + 3;
        const paints = !masked || (u < 0.5 && v < 0.5);
        assert.equal(whole.pixels[at] > 200, paints, `drawn on a copy of the page: ${u}, ${v}`);
        assert.equal(quick.pixels[at] > 200, paints, `drawn alone: ${u}, ${v}`);
      }
    } finally { api.closeEngineSession(pdfium, session); }
  });
}
