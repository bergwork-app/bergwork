import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// A native text retype takes an exact-Undo snapshot before every commit. The
// worker registers its own checkpoint as that snapshot resource on request,
// so the client never ships the whole document back through putResource.

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, executeEngineSessionRequest, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return instance.exports;
}

async function fixtureBytes() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([400, 300]).drawText('Retained checkpoint', { x: 40, y: 200, size: 18, font });
  pdf.addPage([400, 300]).drawText('Second page', { x: 40, y: 200, size: 18, font });
  return new Uint8Array(await pdf.save());
}

let requestCounter = 0;
function request(session, type, payload = {}, extra = {}) {
  requestCounter += 1;
  return { protocolVersion: 1, requestId: `retained-${requestCounter}`, type, sessionId: session.id,
    revision: session.revision, transactionId: null, payload, ...extra };
}

test('a checkpoint retained as a resource is usable by the next transaction without putResource', async t => {
  const api = await loadRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: await fixtureBytes(), requestedSessionId: 'retained-checkpoint', warmFidelityBaseline: false },
  });
  try {
    const inspected = await api.executeEngineSessionRequest(pdfium, request(session, 'inspectPage', { pageIndex: 0 }));
    assert.equal(inspected.response.ok, true);
    // Snapshot binding records carry every semantic source id of their Stable
    // ID in binding order (built in one pass over the semantic bindings).
    const [firstStableId, secondStableId] = [...session.bindings.keys()];
    session.semanticBindings.set('semantic-b', firstStableId);
    if (secondStableId) session.semanticBindings.set('semantic-other', secondStableId);
    session.semanticBindings.set('semantic-a', firstStableId);

    // Without the option nothing is retained (unchanged behaviour).
    const plain = await api.executeEngineSessionRequest(pdfium, request(session, 'checkpoint'));
    assert.equal(plain.response.ok, true);
    assert.equal(plain.response.result.retainedAsResource, undefined);
    assert.equal(session.resources.has(plain.response.result.hash), false);

    const retained = await api.executeEngineSessionRequest(pdfium,
      request(session, 'checkpoint', { retainAsResource: true }));
    assert.equal(retained.response.ok, true);
    const { hash, bytes, bindingsSidecar, bindingsCount } = retained.response.result;
    assert.equal(retained.response.result.retainedAsResource, true);
    // The records the client only persists come as the journal's sidecar
    // encoding (one transferable buffer), not as objects.
    assert.equal(retained.response.result.bindings, undefined);
    assert.ok(bindingsSidecar instanceof Uint8Array);
    const bindings = JSON.parse(new TextDecoder().decode(bindingsSidecar));
    assert.equal(bindingsCount, bindings.length);
    assert.deepEqual(bindings, JSON.parse(JSON.stringify(plain.response.result.bindings)));
    assert.match(hash, /^[0-9a-f]{64}$/u);
    assert.ok(bindings.length > 0);
    assert.deepEqual(bindings.find(record => record.stableId === firstStableId).semanticSourceIds,
      ['semantic-b', 'semantic-a']);
    if (secondStableId) {
      assert.deepEqual(bindings.find(record => record.stableId === secondStableId).semanticSourceIds, ['semantic-other']);
    }
    assert.ok(bindings.filter(record => record.kind !== 'annotation' &&
      ![firstStableId, secondStableId].includes(record.stableId)).every(record =>
      Array.isArray(record.semanticSourceIds) && record.semanticSourceIds.length === 0));
    const resource = session.resources.get(hash);
    assert.equal(resource?.kind, 'pdf-snapshot');
    assert.equal(resource.pageCount, 2);
    assert.equal(resource.bindings.length, bindings.length);
    assert.deepEqual(resource.bytes, bytes);
    // The client's copy is transferred (detached) in the browser; the worker
    // must keep its own buffer.
    assert.notEqual(resource.bytes.buffer, bytes.buffer);
    assert.equal(session.resourceBytes, resource.bytes.byteLength);
    bytes.fill(0);

    // The exact-Undo command references the snapshot without a putResource.
    const restored = await api.executeEngineSessionRequest(pdfium, request(session, 'applyTransaction', {
      commands: [{ commandId: 'restore', type: 'document.restore-snapshot', targetId: 'document',
        payload: { resourceHash: hash } }],
      resourceHashes: [hash],
    }, { transactionId: 'retained-restore' }));
    assert.equal(restored.response.ok, true, JSON.stringify(restored.response.error));
    assert.equal(restored.response.result.effects[0].action, 'document.restore-snapshot');
    assert.equal(restored.response.result.effects[0].restoredSnapshotHash, hash);

    const released = await api.executeEngineSessionRequest(pdfium,
      request(session, 'releaseResource', { hash }));
    assert.equal(released.response.result.released, true);
    assert.equal(session.resourceBytes, 0);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
