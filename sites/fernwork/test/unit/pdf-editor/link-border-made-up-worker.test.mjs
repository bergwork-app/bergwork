// A link border without a colour stays out of the page picture also after the page was drawn for a thumbnail or parsed
// by a render worker (annotation mode `document`): that drawing writes PDFium's blue frame into the link as its /AP.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, renderSessionPageProgressively, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return instance.exports;
}

/** One page, 200 x 200, three links: a border without colour, no border entry, a red border. */
async function linksPdf() {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([200, 200]);
  const link = (y, entries) => sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [20, y, 180, y + 30], A: { S: 'URI', URI: 'x' }, ...entries })));
  link(150, { Border: [0, 0, 1] });
  link(90, {});
  link(30, { Border: [0, 0, 2], C: [1, 0, 0] });
  return doc.save({ useObjectStreams: false });
}

function coloured({ pixels, width, height, stride }) {
  const count = { blue: 0, red: 0 };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * stride + x * 4;
    if (pixels[at + 2] - pixels[at] > 60) count.blue += 1;
    if (pixels[at] - pixels[at + 2] > 60) count.red += 1;
  }
  return count;
}

test('a link border without a colour stays out of the page picture, drawn before for a thumbnail or not', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await linksPdf(), requestedSessionId: 'links' } });
  let job = 0;
  const draw = annotationMode => api.renderSessionPageProgressively(pdfium, session,
    { jobId: `job-${job += 1}`, pageIndex: 0, scale: 1, byteOrder: 'RGBA', annotationMode });
  try {
    for (const before of ['nothing', 'document', 'document']) {
      if (before === 'document') await draw('document');
      const { blue, red } = coloured(await draw('semantic-overlays'));
      assert.equal(blue, 0, `blue frame after drawing ${before}`);
      assert.ok(red > 100, `the red border the file names is missing after drawing ${before}`);
    }
  } finally { api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary?.(); }
});
