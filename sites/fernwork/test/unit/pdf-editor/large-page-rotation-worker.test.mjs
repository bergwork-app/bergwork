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
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return instance.exports;
}

async function pdfWithPages(count) { const pdf = await PDFDocument.create(); for (let i = 0; i < count; i += 1) pdf.addPage([72, 72]); return pdf.save({ useObjectStreams: false }); }
function rotations(count, rotation, prefix = 'rotate') { return Array.from({ length: count }, (_, pageIndex) => ({ commandId: `${prefix}-${pageIndex}`, type: 'page.rotate', targetId: `page-${pageIndex}`, payload: { pageIndex, rotation } })); }
function pageRotations(pdfium, documentHandle, count) { return Array.from({ length: count }, (_, pageIndex) => { const page = pdfium.FPDF_LoadPage(documentHandle, pageIndex); assert.ok(page); try { return Number(pdfium.FPDFPage_GetRotation(page)); } finally { pdfium.FPDF_ClosePage(page); } }); }

test('257 page rotations commit and undo atomically across export and reopen', async t => {
  const api = await runtime(t); const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) }); pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, { payload: { bytes: await pdfWithPages(257), requestedSessionId: 'large-rotation' } });
  try {
    const result = await api.applySessionTransaction(pdfium, session, { transactionId: 'forward', revision: 0, payload: { commands: rotations(257, 1) } });
    assert.equal(result.committedRevision, 1); assert.deepEqual(pageRotations(pdfium, session.documentHandle, 257), Array(257).fill(1));
    let bytes = api.saveDocument(pdfium, session.documentHandle); api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'large-rotation-cold', initialRevision: 1, restoredCheckpoint: true } });
    assert.deepEqual(pageRotations(pdfium, session.documentHandle, 257), Array(257).fill(1));
    const undo = await api.applySessionTransaction(pdfium, session, { transactionId: 'undo', revision: 1, payload: { commands: rotations(257, 0, 'inverse') } });
    assert.equal(undo.committedRevision, 2); assert.deepEqual(pageRotations(pdfium, session.documentHandle, 257), Array(257).fill(0));
    bytes = api.saveDocument(pdfium, session.documentHandle); api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'large-rotation-undone', initialRevision: 2, restoredCheckpoint: true } });
    assert.deepEqual(pageRotations(pdfium, session.documentHandle, 257), Array(257).fill(0));
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary?.(); }
});

test('oversized mixed, duplicate and out-of-range batches reject byte-identically', async t => {
  const api = await runtime(t); const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) }); pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await pdfWithPages(257), requestedSessionId: 'large-rotation-reject' } });
  try {
    const baseline = api.saveDocument(pdfium, session.documentHandle);
    const cases = [
      [...rotations(256, 1), { commandId: 'mixed', type: 'object.delete', targetId: 'none', payload: { pageIndex: 0 } }],
      rotations(257, 1).map((command, index) => index === 256 ? { ...command, payload: { ...command.payload, pageIndex: 0 } } : command),
      rotations(257, 1).map((command, index) => index === 256 ? { ...command, payload: { ...command.payload, pageIndex: 257 } } : command),
      rotations(257, 1).map((command, index) => index === 256 ? { ...command, payload: { ...command.payload, pageIndex: '256' } } : command),
      rotations(257, 1).map((command, index) => index === 0 ? { ...command, payload: { ...command.payload, pageIndex: null } } : command),
      rotations(257, 1).map((command, index) => index === 256 ? { ...command, payload: { ...command.payload, rotation: 4 } } : command),
    ];
    for (const [index, commands] of cases.entries()) {
      await assert.rejects(api.applySessionTransaction(pdfium, session, { transactionId: `reject-${index}`, revision: 0, payload: { commands } }), /Transaction command limit exceeded/u);
      assert.equal(session.revision, 0); assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), baseline);
    }
    session.limits.maxCommandsPerTransaction = 1;
    await assert.rejects(
      api.applySessionTransaction(pdfium, session, { transactionId: 'stricter-cap', revision: 0, payload: { commands: rotations(2, 1) } }),
      /Transaction command limit exceeded/u,
    );
    assert.equal(session.revision, 0); assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), baseline);
  } finally { api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary?.(); }
});
