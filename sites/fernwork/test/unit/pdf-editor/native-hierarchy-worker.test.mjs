import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { buildNativeObjectHierarchy } from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-object-hierarchy.js';

test('shipped PDFium inspection feeds native group hierarchy without invented descriptor fields', async t => {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, inspectSessionPage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  const { init, inspectSessionPage, fidelityBaselineYieldChannel } = instance.exports;
  t.after(() => {
    fidelityBaselineYieldChannel?.port1.close();
    fidelityBaselineYieldChannel?.port2.close();
  });
  const pdfium = await init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const sourcePdf = await PDFDocument.create();
  const sourcePage = sourcePdf.addPage([240, 120]);
  sourcePage.drawRectangle({ x: 20, y: 20, width: 180, height: 70, color: rgb(0.2, 0.5, 0.8) });
  sourcePage.drawText('Native group', { x: 30, y: 48, size: 18 });
  const targetPdf = await PDFDocument.create();
  const embedded = (await targetPdf.embedPdf(await sourcePdf.save(), [0]))[0];
  targetPdf.addPage([480, 320]).drawPage(embedded, { x: 80, y: 70, width: 320, height: 160 });
  const bytes = await targetPdf.save({ useObjectStreams: false });
  const native = pdfium.pdfium;
  const ptr = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, ptr);
  let documentHandle = 0;
  try {
    documentHandle = pdfium.FPDF_LoadMemDocument(ptr, bytes.length, '');
    assert.ok(documentHandle);
    const session = { documentHandle, pageCount: 1, pageIds: ['actual-page'],
      revision: 0, initialRevision: 0, pageEpochs: new Map([[0, 0]]),
      bindings: new Map(), complexTexts: new Map(), approvedComplexFrames: new Map(),
      sourceTransparentTargets: new Set(), sourceTransparentPages: new Set(),
      limits: { maxObjectsPerPage: 10000 } };
    const inspection = inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const group = inspection.objects.find(object => !object.nested && object.typeName === 'form');
    assert.ok(group);
    assert.equal(group.nativeTypeName, undefined, 'Ordinary Forms do not have the logical text-frame override.');
    const children = inspection.objects.filter(object => object.parentObjectId === group.objectId);
    assert.equal(children.length, 2);
    assert.deepEqual(new Set(children.map(object => object.typeName)), new Set(['path', 'text']));
    const hierarchy = buildNativeObjectHierarchy(inspection.objects);
    assert.deepEqual(hierarchy.issues, []);
    assert.equal(hierarchy.roots.length, 1);
    assert.equal(hierarchy.roots[0].stableId, group.stableId);
    assert.deepEqual(hierarchy.roots[0].children.map(node => node.stableId), children.map(object => object.stableId));
  } finally {
    if (documentHandle) pdfium.FPDF_CloseDocument(documentHandle);
    native.wasmExports.free(ptr);
    pdfium.FPDF_DestroyLibrary?.();
  }
});
