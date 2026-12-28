import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

// N page deletions, moves or duplications are one transaction: one snapshot, one
// revision, one Undo step, and all of it or nothing.

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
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

async function sixPages() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 6; index += 1) {
    document.addPage([300, 200 + index]).drawText(`Page ${index + 1}`, { x: 40, y: 120, size: 18, font });
  }
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

async function pageHeights(bytes) {
  const document = await PDFDocument.load(bytes);
  return document.getPages().map(page => Math.round(page.getHeight()));
}

function harness(api, pdfium, session) {
  const request = (type, payload = {}, extra = {}) => api.executeEngineSessionRequest(pdfium, {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: `${type}-${Math.random()}`, type,
    sessionId: session.id, revision: session.revision, transactionId: null, payload, ...extra,
  });
  const rollback = async () => {
    const { response } = await request(EngineRequestType.CHECKPOINT, { retainAsResource: true });
    assert.equal(response.ok, true, response.error?.message);
    assert.equal(response.result.retainedAsResource, true);
    return response.result.hash;
  };
  const apply = (id, commands, hash) => api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision: session.revision,
    payload: { commands: commands.map((command, index) => ({ commandId: `${id}-${index}`,
      ...command, payload: { ...command.payload, rollbackResourceHash: hash } })) },
  });
  return { rollback, apply };
}

test('three pages are deleted in one transaction and restored by one snapshot', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await sixPages(),
    requestedSessionId: 'batch-delete', warmFidelityBaseline: false } });
  try {
    const { rollback, apply } = harness(api, pdfium, session);
    const original = [...session.pageIds];
    const hash = await rollback();
    const revision = session.revision;
    const result = await apply('delete', [1, 3, 4].map(index => ({ type: 'page.delete', targetId: original[index], payload: {} })), hash);
    assert.equal(session.revision, revision + 1);
    assert.equal(session.pageCount, 3);
    assert.deepEqual([...session.pageIds], [original[0], original[2], original[5]]);
    assert.deepEqual([...result.pageIds], [...session.pageIds]);
    assert.deepEqual([...result.removedPages], [original[1], original[3], original[4]]);
    assert.equal(result.effects.length, 3);
    assert.deepEqual(await pageHeights(api.saveDocument(pdfium, session.documentHandle)), [200, 202, 205]);
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'undo', revision: session.revision,
      payload: { commands: [{ commandId: 'undo-0', type: 'document.restore-snapshot', targetId: 'doc',
        payload: { resourceHash: hash, pageIds: original } }] },
    });
    assert.deepEqual([...session.pageIds], original);
    assert.deepEqual(await pageHeights(api.saveDocument(pdfium, session.documentHandle)), [200, 201, 202, 203, 204, 205]);
  } finally { api.closeEngineSession(pdfium, session); }
});

test('moves, deletions and duplications see the order their predecessors produced', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await sixPages(),
    requestedSessionId: 'batch-mixed', warmFidelityBaseline: false } });
  try {
    const { rollback, apply } = harness(api, pdfium, session);
    const original = [...session.pageIds];
    const hash = await rollback();
    await apply('mixed', [
      { type: 'page.move', targetId: original[5], payload: { destinationIndex: 0 } },
      { type: 'page.delete', targetId: original[0], payload: {} },
      { type: 'page.duplicate', targetId: original[5], payload: { pageIndex: 2, newPageId: 'copy-of-six' } },
    ], hash);
    assert.deepEqual([...session.pageIds],
      [original[5], original[1], 'copy-of-six', original[2], original[3], original[4]]);
    assert.deepEqual(await pageHeights(api.saveDocument(pdfium, session.documentHandle)), [205, 201, 205, 202, 203, 204]);
  } finally { api.closeEngineSession(pdfium, session); }
});

test('a batch that would delete every page changes nothing', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await sixPages(),
    requestedSessionId: 'batch-refused', warmFidelityBaseline: false } });
  try {
    const { rollback, apply } = harness(api, pdfium, session);
    const original = [...session.pageIds];
    const hash = await rollback();
    const revision = session.revision;
    await assert.rejects(apply('all', original.map(targetId => ({ type: 'page.delete', targetId, payload: {} })), hash),
      /last page/iu);
    assert.equal(session.revision, revision);
    assert.equal(session.tainted, false);
    assert.deepEqual([...session.pageIds], original);
    assert.equal(pdfium.FPDF_GetPageCount(session.documentHandle), 6);
  } finally { api.closeEngineSession(pdfium, session); }
});

test('an unknown page anywhere in a batch rejects the whole batch before mutation', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await sixPages(),
    requestedSessionId: 'batch-unknown', warmFidelityBaseline: false } });
  try {
    const { rollback, apply } = harness(api, pdfium, session);
    const original = [...session.pageIds];
    const hash = await rollback();
    await assert.rejects(apply('unknown', [
      { type: 'page.delete', targetId: original[0], payload: {} },
      { type: 'page.delete', targetId: original[0], payload: {} },
    ], hash), /no longer exists/u);
    assert.deepEqual([...session.pageIds], original);
    assert.equal(session.tainted, false);
  } finally { api.closeEngineSession(pdfium, session); }
});
