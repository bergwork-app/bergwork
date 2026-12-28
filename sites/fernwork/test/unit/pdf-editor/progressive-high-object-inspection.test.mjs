import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, saveDocument, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename),
      sourcefile: filename,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) },
    external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

async function pathFixture(count = 9) {
  const document = await PDFDocument.create();
  const page = document.addPage([320, 240]);
  for (let index = 0; index < count; index += 1) {
    page.drawRectangle({
      x: 12 + (index % 5) * 45,
      y: 18 + Math.floor(index / 5) * 42,
      width: 22,
      height: 18,
      borderWidth: 1,
      borderColor: rgb(0.1, 0.2, 0.3),
    });
  }
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('large native pages inspect in stable editable batches without changing the PDF', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const source = await pathFixture();
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: source, requestedSessionId: 'progressive-object-page', warmFidelityBaseline: false },
  });
  try {
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const objectCount = Number(pdfium.FPDFPage_CountObjects(pageHandle) || 0);
    pdfium.FPDF_ClosePage(pageHandle);
    assert.ok(objectCount >= 9, `fixture exposed only ${objectCount} objects`);
    const beforeInspection = api.saveDocument(pdfium, session.documentHandle);
    session.limits = {
      ...session.limits,
      maxObjectsPerPage: 3,
      maxObjectsPerInspectionBatch: 2,
      maxNestedObjectsPerInspectionBatch: 4,
    };

    const first = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    assert.equal(first.objectCount, objectCount);
    assert.deepEqual(first.inspectionBatch, {
      progressive: true,
      startIndex: 0,
      endIndex: 2,
      nextCursor: 2,
      complete: false,
      batchSize: 2,
      topLevelObjectCount: objectCount,
      loadedTopLevelObjectCount: 2,
      nestedDescriptorCount: 0,
      nestedComplete: true,
    });
    assert.equal(first.objects.filter(object => !object.nested).length, 2);
    assert.ok(first.objects.every(object => object.stableId && object.bindingStatus === 'bound'));

    const second = api.inspectSessionPage(pdfium, session, { pageIndex: 0, objectCursor: 2 });
    assert.equal(second.inspectionBatch.startIndex, 2);
    assert.equal(second.inspectionBatch.endIndex, 4);
    assert.equal(second.inspectionBatch.nextCursor, 4);
    assert.equal(second.objects.filter(object => !object.nested).length, 2);
    assert.equal(new Set([...first.objects, ...second.objects].map(object => object.stableId)).size, 4);
    assert.equal(session.bindings.size, 4,
      'pagination retains earlier bindings while adding only the newly loaded identities');

    const saved = api.saveDocument(pdfium, session.documentHandle);
    assert.ok(saved.byteLength > 0);
    assert.deepEqual([...saved], [...beforeInspection], 'inspection batches never modify page content');
    assert.throws(
      () => api.inspectSessionPage(pdfium, session, { pageIndex: 0, objectCursor: objectCount + 1 }),
      /cursor is invalid/u,
    );
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
