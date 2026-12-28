import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Moving paths and images keeps every other operator of the page: the worker
// uses the native writer and falls back to GenerateContent for anything else.

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, saveDocument, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const pdfium = await instance.exports.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  return { api: instance.exports, pdfium };
}

async function fixture() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([400, 400]);
  page.drawRectangle({ x: 40, y: 40, width: 50, height: 30, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: 140, y: 40, width: 50, height: 30, color: rgb(0, 0, 1) });
  page.drawText('Stays text', { x: 40, y: 200, size: 18, font });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

async function contentOf(bytes) {
  const document = await PDFDocument.load(bytes);
  const contents = document.context.lookup(document.getPages()[0].node.get(PDFName.of('Contents')));
  const stream = contents.asArray ? document.context.lookup(contents.asArray()[0]) : contents;
  return zlib.inflateSync(Buffer.from(stream.contents));
}

function move(api, pdfium, session, object, dx, dy, id) {
  const matrix = object.matrix;
  return api.applySessionTransaction(pdfium, session, { transactionId: id, revision: session.revision,
    payload: { commands: [{ commandId: id, type: 'object.transform', targetId: object.stableId,
      payload: { matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e + dx, matrix.f + dy] } }] } });
}

test('a moved path is written by wrapping it, a moved text line by regeneration', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(),
    requestedSessionId: 'transform-only', warmFidelityBaseline: false } });
  try {
    const objects = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
    const path = objects.filter(object => object.typeName === 'path').at(-1);
    const moved = await move(api, pdfium, session, path, 12, 7, 'path-move');
    assert.equal(moved.diagnostics.timing.transformOnlyPagesWritten, 1);

    const after = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
    const movedPath = after.filter(object => object.typeName === 'path').at(-1);
    assert.ok(Math.abs(movedPath.bounds.left - path.bounds.left - 12) < 1e-3);
    assert.ok(Math.abs(movedPath.bounds.bottom - path.bounds.bottom - 7) < 1e-3);
    assert.equal(movedPath.fillColor.b, 255);

    const repeated = await move(api, pdfium, session, movedPath, 3, 3, 'path-move-again');
    assert.equal(repeated.diagnostics.timing.transformOnlyPagesWritten, 1);
    const twice = (await contentOf(api.saveDocument(pdfium, session.documentHandle))).toString('latin1');
    assert.equal(twice.match(/q 1 0 0 1 -?[\d.]+ -?[\d.]+ cm\n/gu)?.length, 1, 'the second move replaces the wrapper of the first');
    assert.equal(twice.match(/\nQ\n/gu)?.length >= 1, true);

    const text = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text');
    const textMove = await move(api, pdfium, session, text, 5, 5, 'text-move');
    assert.equal(textMove.diagnostics.timing.transformOnlyPagesWritten, 0);
  } finally { api.closeEngineSession(pdfium, session); }
});

test('a runtime without the writer regenerates the page', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(),
    requestedSessionId: 'transform-fallback', warmFidelityBaseline: false } });
  const writer = pdfium.EPDFPage_GenerateTransformOnlyContent;
  try {
    delete pdfium.EPDFPage_GenerateTransformOnlyContent;
    const path = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'path');
    const moved = await move(api, pdfium, session, path, 4, 4, 'fallback');
    assert.equal(moved.diagnostics.timing.transformOnlyPagesWritten, 0);
    assert.equal(session.revision, 1);
  } finally {
    pdfium.EPDFPage_GenerateTransformOnlyContent = writer;
    api.closeEngineSession(pdfium, session);
  }
});
