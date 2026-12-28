import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineErrorCode,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import {
  EngineSessionState,
  PdfEngineSessionOrchestrator,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand, createPdfTransaction } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';

// "Editing and export paused" must be recoverable without losing the edits
// that did commit, and must be diagnosable without document content.

const shellSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

function extract(startMarker, endMarker) {
  const start = shellSource.indexOf(startMarker);
  const end = shellSource.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Could not extract ${startMarker}.`);
  return shellSource.slice(start, end);
}

function response(request, { ok = true, result = {}, error = null, revision = request.revision } = {}) {
  return {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: request.requestId, type: request.type, ok,
    sessionId: request.sessionId || result?.sessionId || null, revision, transactionId: request.transactionId,
    result: ok ? result : null, error,
  };
}

test('a tainted orchestrator keeps a content-free failure summary and still serves the last committed bytes', async () => {
  const committed = new Uint8Array([37, 80, 68, 70, 1, 2, 3]);
  const session = new PdfEngineSessionOrchestrator({ transport: { async request(request) {
    if (request.type === EngineRequestType.OPEN_SESSION) return response(request, { result: { sessionId: 's', revision: 0 }, revision: 0 });
    if (request.type === EngineRequestType.APPLY_TRANSACTION) {
      return response(request, { ok: false, error: { code: EngineErrorCode.SESSION_TAINTED, message: 'tainted',
        details: { originalCode: 'pdfium-failure', originalMessage: 'The original PDF font resource could not be retained.' } } });
    }
    if (request.type === EngineRequestType.RECOVERY_SNAPSHOT) {
      return response(request, { result: { sessionId: 's', revision: request.revision, tainted: true, bytes: committed.slice() } });
    }
    throw new Error(`Unexpected ${request.type}`);
  } } });
  await session.open(new Uint8Array([1]));
  await assert.rejects(session.applyTransaction(createPdfTransaction({
    transactionId: 'tx-secret', sessionId: 's', baseRevision: 0, createdAt: 1,
    commands: [createPdfCommand({ commandId: 'c', type: CommandType.TEXT_REPLACE, targetId: 'page-1:object-1',
      payload: { text: 'SECRET CONTENT', sourceText: 'ORIGINAL CONTENT' } })],
  })), /tainted/);
  assert.equal(session.state, EngineSessionState.TAINTED);
  assert.deepEqual({ ...session.lastFailedTransaction, at: 0 }, {
    transactionId: 'tx-secret', baseRevision: 0, commandTypes: [CommandType.TEXT_REPLACE],
    code: EngineErrorCode.SESSION_TAINTED, at: 0,
  });
  assert.doesNotMatch(JSON.stringify(session.lastFailedTransaction), /CONTENT/u);
  const snapshot = await session.recoverySnapshot();
  assert.equal(snapshot.revision, 0);
  assert.deepEqual(snapshot.bytes, committed);
});

test('paused-session diagnostics name the original cause and carry no document text', () => {
  const window = { __fernworkLastLivePdfTransaction: { transactionId: 'tx-1', committedRevision: 3,
    dirtyPages: ['p1'], normalEditPath: 'semantic-kernel-session', effects: [{ text: 'COMMITTED CONTENT' }] },
  location: { href: 'http://127.0.0.1/tools/pdf-tools.html' } };
  const performance = { getEntriesByType: () => [{ name: 'http://127.0.0.1/tools/vendor/pdf-tools/oo-pdf-tools.js?v=test123' }] };
  const navigator = { userAgent: 'TestBrowser/1.0' };
  const source = extract('function livePdfTaintCause(runtime) {', '\nfunction PausedPdfSessionNotice(')
    .replace('import.meta.url', "'http://127.0.0.1/x.js'");
  const api = new Function('window', 'performance', 'navigator', `${source}; return { livePdfTaintCause, livePdfTaintDiagnostics };`)(
    window, performance, navigator);
  const runtime = {
    taintCause: { code: 'session-tainted', message: 'A PDF mutation failed after native state changed.',
      details: { originalCode: 'pdfium-failure', originalMessage: 'The original PDF font resource could not be retained.' } },
    lastRejectedCommit: { code: 'transaction-rejected', message: 'later refusal' },
    engine: { state: 'tainted', revision: 3, lastFailedTransaction: { transactionId: 'tx-2', baseRevision: 3,
      commandTypes: ['text-block.replace'], code: 'session-tainted' } },
  };
  assert.deepEqual(api.livePdfTaintCause(runtime), {
    code: 'pdfium-failure', message: 'The original PDF font resource could not be retained.', wrapperCode: 'session-tainted',
  });
  const diagnostics = api.livePdfTaintDiagnostics(runtime);
  assert.deepEqual({ ...diagnostics, at: '' }, {
    kind: 'fernwork-pdf-paused-session', version: 1, at: '', code: 'session-tainted',
    originalCode: 'pdfium-failure', originalMessage: 'The original PDF font resource could not be retained.',
    engineState: 'tainted', revision: 3,
    failedTransaction: { transactionId: 'tx-2', baseRevision: 3, commandTypes: ['text-block.replace'], code: 'session-tainted' },
    lastCommittedTransaction: { transactionId: 'tx-1', committedRevision: 3, dirtyPageCount: 1, normalEditPath: 'semantic-kernel-session' },
    browser: 'TestBrowser/1.0', bundleVersion: 'test123',
  });
  assert.doesNotMatch(JSON.stringify(diagnostics), /CONTENT/u);
});

test('a render refused by a newer revision is an expected race that waits for that revision', async () => {
  const source = extract('function isPdfiumRenderRevisionRace(error) {', '\nfunction paintPdfiumRaster(');
  const timers = { setTimeout, clearTimeout };
  const api = new Function('window', `${source}; return { isPdfiumRenderRevisionRace, waitForPdfiumRevisionAfter };`)(timers);
  assert.equal(api.isPdfiumRenderRevisionRace({ code: 'revision-conflict', message: 'Render revision 0 does not match 1.' }), true);
  assert.equal(api.isPdfiumRenderRevisionRace(new Error('PDFium render pdfium-render-1 became stale.')), true);
  assert.equal(api.isPdfiumRenderRevisionRace({ code: 'pdfium-failure', message: 'Render failed.' }), false);

  const listeners = new Set();
  const engine = { revision: 0, subscribeRevision(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
  const advanced = api.waitForPdfiumRevisionAfter({ engine }, 0, 5000);
  engine.revision = 1;
  for (const listener of [...listeners]) listener(1, {});
  assert.equal(await advanced, true);
  assert.equal(listeners.size, 0);
  assert.equal(await api.waitForPdfiumRevisionAfter({ engine }, 0), true, 'already past the refused revision');
  assert.equal(await api.waitForPdfiumRevisionAfter({ engine }, 1, 10), false, 'no newer revision: a real failure');
});

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, saveDocument, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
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

test('after a mutation fails midway the worker still hands out the last committed revision, never the uncertain state', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.addPage([300, 200]).drawText('MOVE ME', { x: 40, y: 120, size: 18, font, color: rgb(0, 0, 0) });
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: new Uint8Array(await document.save({ useObjectStreams: false })),
    requestedSessionId: 'paused-recovery', warmFidelityBaseline: false,
  } });
  const request = (type, extra = {}) => api.executeEngineSessionRequest(pdfium, {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: `${type}-${Math.random()}`, type,
    sessionId: session.id, revision: session.revision, transactionId: null, payload: {}, ...extra,
  });
  const generateContent = pdfium.FPDFPage_GenerateContent, loadDocument = pdfium.FPDF_LoadMemDocument;
  try {
    const text = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text');
    const move = (id, dx) => ({ transactionId: id, revision: session.revision, payload: { commands: [{
      commandId: id, type: 'object.transform', targetId: text.stableId,
      payload: { matrix: [text.matrix.a, text.matrix.b, text.matrix.c, text.matrix.d, text.matrix.e + dx, text.matrix.f] },
    }] } });
    await api.applySessionTransaction(pdfium, session, move('first', 20));
    const committed = api.saveDocument(pdfium, session.documentHandle, { internalSnapshot: true });

    // The second transaction fails after it has already mutated the page, and the document before it cannot be
    // opened again: only then the document is paused.
    pdfium.FPDF_LoadMemDocument = () => 0;
    pdfium.FPDFPage_GenerateContent = () => 0;
    await assert.rejects(api.applySessionTransaction(pdfium, session, move('second', 40)), error => {
      assert.equal(error.code, EngineErrorCode.SESSION_TAINTED);
      assert.equal(error.details.originalCode, EngineErrorCode.PDFIUM_FAILURE);
      assert.match(error.details.originalMessage, /GenerateContent failed/u);
      return true;
    });
    pdfium.FPDFPage_GenerateContent = generateContent;
    pdfium.FPDF_LoadMemDocument = loadDocument;
    assert.equal(session.tainted, true);
    await assert.rejects(request(EngineRequestType.EXPORT), /tainted/u);

    const { response } = await request(EngineRequestType.RECOVERY_SNAPSHOT);
    assert.equal(response.ok, true);
    assert.equal(response.result.revision, 1);
    assert.equal(response.result.tainted, true);
    assert.deepEqual(response.result.bytes, committed, 'exactly the bytes of the last committed revision');
  } finally {
    pdfium.FPDFPage_GenerateContent = generateContent;
    pdfium.FPDF_LoadMemDocument = loadDocument;
    api.closeEngineSession(pdfium, session);
  }
});
