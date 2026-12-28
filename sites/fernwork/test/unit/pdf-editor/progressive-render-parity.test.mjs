import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const wasmUrl = new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url);
const corpusUrl = new URL('../../fixtures/mandatory-pdf-corpus/', import.meta.url);
const corpus = ['basicapi.pdf', 'blendmode.pdf', 'close-path-bug.pdf', 'alphatrans.pdf'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// The worker's yield channel keeps the process alive until it is closed: a test that fails before its own cleanup (a
// missing corpus file) kept `node --test` waiting for half an hour. It closes after the test whatever happened.
async function loadWorker(t) {
  const missing = corpus.filter(name => !existsSync(new URL(name, corpusUrl)));
  assert.deepEqual(missing, [], 'the mandatory corpus is missing: node test/fixtures/fetch-mandatory-pdf-corpus.mjs');
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, renderPageBitmapProgressively, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename),
      sourcefile: filename,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) },
    external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} },
    createRequire(workerUrl),
    module,
    module.exports,
    filename,
    dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

function bitmapBytes(pdfium, bitmap, height) {
  const stride = Number(pdfium.FPDFBitmap_GetStride(bitmap));
  const buffer = Number(pdfium.FPDFBitmap_GetBuffer(bitmap));
  return pdfium.pdfium.HEAPU8.slice(buffer, buffer + stride * height);
}

test('progressive PDFium rendering is pixel-identical to one-shot rendering on the mandatory corpus', async t => {
  const api = await loadWorker(t);
  const pdfium = await api.init({ wasmBinary: await readFile(wasmUrl) });
  pdfium.PDFiumExt_Init();
  let yielded = 0;
  try {
    for (const name of corpus) {
      const bytes = new Uint8Array(await readFile(new URL(name, corpusUrl)));
      const input = pdfium.pdfium.wasmExports.malloc(bytes.byteLength);
      pdfium.pdfium.HEAPU8.set(bytes, input);
      const document = pdfium.FPDF_LoadMemDocument(input, bytes.byteLength, '');
      assert.ok(document, `${name}: document opens`);
      const page = pdfium.FPDF_LoadPage(document, 0);
      assert.ok(page, `${name}: first page opens`);
      const pageWidth = Number(pdfium.FPDF_GetPageWidthF(page));
      const pageHeight = Number(pdfium.FPDF_GetPageHeightF(page));
      const scale = Math.min(1, 1200 / Math.max(pageWidth, pageHeight));
      const width = Math.max(1, Math.ceil(pageWidth * scale));
      const height = Math.max(1, Math.ceil(pageHeight * scale));
      const oneShot = pdfium.FPDFBitmap_Create(width, height, 1);
      const progressive = pdfium.FPDFBitmap_Create(width, height, 1);
      assert.ok(oneShot && progressive, `${name}: bitmaps allocate`);
      try {
        const flags = 0x01 | 0x02 | 0x10;
        pdfium.FPDFBitmap_FillRect(oneShot, 0, 0, width, height, 0xffffffff);
        pdfium.FPDF_RenderPageBitmap(oneShot, page, 0, 0, width, height, 0, flags);
        const expectedHash = sha256(bitmapBytes(pdfium, oneShot, height));

        pdfium.FPDFBitmap_FillRect(progressive, 0, 0, width, height, 0xffffffff);
        const timing = await api.renderPageBitmapProgressively(pdfium, {
          bitmapHandle: progressive,
          pageHandle: page,
          startX: 0,
          startY: 0,
          fullWidth: width,
          fullHeight: height,
          rotation: 0,
          flags,
          shouldAbort: () => false,
          // Force the pause path rather than only exercising Start(...)=done.
          sliceMs: 0,
        });
        yielded += timing.yields;
        assert.equal(sha256(bitmapBytes(pdfium, progressive, height)), expectedHash,
          `${name}: progressive raster hash differs`);
      } finally {
        pdfium.FPDFBitmap_Destroy(oneShot);
        pdfium.FPDFBitmap_Destroy(progressive);
        pdfium.FPDF_ClosePage(page);
        pdfium.FPDF_CloseDocument(document);
        pdfium.pdfium.wasmExports.free(input);
      }
    }
    assert.ok(yielded > 0, 'the forced progressive corpus run never yielded');
  } finally {
    pdfium.FPDF_DestroyLibrary();
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  }
});

test('an obsolete progressive render closes at its next yielded slice', async t => {
  const api = await loadWorker(t);
  const pdfium = await api.init({ wasmBinary: await readFile(wasmUrl) });
  pdfium.PDFiumExt_Init();
  const bytes = new Uint8Array(await readFile(new URL('basicapi.pdf', corpusUrl)));
  const input = pdfium.pdfium.wasmExports.malloc(bytes.byteLength);
  pdfium.pdfium.HEAPU8.set(bytes, input);
  const document = pdfium.FPDF_LoadMemDocument(input, bytes.byteLength, '');
  const page = pdfium.FPDF_LoadPage(document, 0);
  const width = Math.max(1, Math.ceil(Number(pdfium.FPDF_GetPageWidthF(page)) * 2));
  const height = Math.max(1, Math.ceil(Number(pdfium.FPDF_GetPageHeightF(page)) * 2));
  const bitmap = pdfium.FPDFBitmap_Create(width, height, 1);
  let obsolete = false;
  let abortAnswers = 0;
  let continuesAfterObsolete = 0;
  const cancelTimer = setTimeout(() => { obsolete = true; }, 0);
  const continueRender = pdfium.FPDF_RenderPage_Continue;
  pdfium.FPDF_RenderPage_Continue = (...args) => {
    if (obsolete) continuesAfterObsolete += 1;
    return continueRender.apply(pdfium, args);
  };
  const startedAt = performance.now();
  try {
    await assert.rejects(api.renderPageBitmapProgressively(pdfium, {
      bitmapHandle: bitmap,
      pageHandle: page,
      startX: 0,
      startY: 0,
      fullWidth: width,
      fullHeight: height,
      rotation: 0,
      flags: 0x01 | 0x02 | 0x10,
      shouldAbort: () => { if (obsolete) abortAnswers += 1; return obsolete; },
      sliceMs: 0,
    }), error => error?.code === 'render-cancelled');
    const cancelMs = performance.now() - startedAt;
    t.diagnostic(`progressive cancellation: ${cancelMs.toFixed(2)} ms`);
    // Counted, not timed (a wall-clock bound of 150 ms failed twice at 170/206 ms in the full cloud, 7-13 ms locally):
    // once the render is obsolete it may finish the slice it is in, but starts no further one.
    pdfium.FPDF_RenderPage_Continue = continueRender;
    assert.ok(abortAnswers >= 1, 'the render never asked whether it was obsolete');
    assert.ok(continuesAfterObsolete <= 1, `the obsolete render ran ${continuesAfterObsolete} more slices`);

    // Close must have released PDFium's progressive context: the same page
    // remains immediately renderable through the ordinary API.
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0x01 | 0x02 | 0x10);
    assert.notEqual(sha256(bitmapBytes(pdfium, bitmap, height)), sha256(new Uint8Array(width * height * 4)));
  } finally {
    pdfium.FPDF_RenderPage_Continue = continueRender;
    clearTimeout(cancelTimer);
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(document);
    pdfium.pdfium.wasmExports.free(input);
    pdfium.FPDF_DestroyLibrary();
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  }
});
