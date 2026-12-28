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
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { RenderHelperPool, renderHelperCount } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/render-helpers.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { until } from '../../support/turns.mjs';

// Tiles may come from a second PDFium instance only if that changes nothing:
// same pixels, same revision rules, and the primary as the fallback.

function reply(request, { ok = true, result = {}, error = null, revision = request.revision ?? 0, sessionId } = {}) {
  return { protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: request.requestId, type: request.type, ok,
    sessionId: sessionId || request.sessionId || null, revision, transactionId: request.transactionId ?? null,
    result: ok ? result : null, error };
}

class FakeTransport {
  constructor(name, { fail = false } = {}) { this.name = name; this.fail = fail; this.renders = []; this.closed = false; this.cancels = []; }
  async request(request) {
    if (request.type === EngineRequestType.OPEN_SESSION) return reply(request, { result: { sessionId: this.name, revision: 0 }, sessionId: this.name, revision: 0 });
    if (request.type === EngineRequestType.RECOVERY_SNAPSHOT) return reply(request, { result: { revision: request.revision, bytes: new Uint8Array([37, 80, 68, 70]) } });
    if (request.type === EngineRequestType.RENDER) {
      this.renders.push(request);
      await new Promise(resolve => setTimeout(resolve, this.delay ?? 0));
      if (this.fail) return reply(request, { ok: false, error: { code: 'pdfium-failure', message: 'broken' } });
      // Like the worker, the answer names the tile's cost; the session judges "slow" by it, not by this machine's clock.
      return reply(request, { result: { revision: request.revision, from: this.name, timing: { wallMs: this.tileMs ?? 1 } } });
    }
    if (request.type === EngineRequestType.CANCEL_RENDER) { this.cancels.push(request.payload.jobId); return reply(request, { result: { cancelled: true } }); }
    if (request.type === EngineRequestType.CLOSE_SESSION) return reply(request);
    throw new Error(`Unexpected ${request.type}`);
  }
  close() { this.closed = true; }
}

function engineWithHelpers({ fail = false } = {}) {
  const primary = new FakeTransport('primary');
  const helpers = [];
  const pool = new RenderHelperPool({
    size: 2,
    idleCloseMs: 60_000,
    createTransport: () => {
      const transport = new FakeTransport(`helper-${helpers.length}`, { fail });
      helpers.push(transport);
      return transport;
    },
  });
  return { primary, helpers, pool, engine: new PdfEngineSessionOrchestrator({ transport: primary, renderHelpers: pool }) };
}

const tile = { x: 0, y: 0, width: 256, height: 256 };
const render = (engine, jobId, extra = {}) => engine.render({ pageId: 'page-0', pageIndex: 0, scale: 1, tile, jobId, ...extra });

async function openHelpers(engine, pool, primary) {
  primary.tileMs = 160;
  await render(engine, 'slow-1');
  await render(engine, 'slow-2');
  primary.tileMs = 1;
  await until(() => !pool.opening, 'the helpers to open');
  assert.equal(pool.readyFor(engine.revision), true);
}

test('cheap tiles never open a helper', async () => {
  const { engine, primary, helpers, pool } = engineWithHelpers();
  await engine.open(new Uint8Array([1]));
  for (let index = 0; index < 5; index += 1) await render(engine, `fast-${index}`);
  assert.equal(helpers.length, 0);
  assert.equal(pool.capacity(engine.revision), 1);
  assert.equal(primary.renders.length, 5);
});

test('after two slow tiles the helpers take tiles and the capacity rises', async () => {
  const { engine, primary, helpers, pool } = engineWithHelpers();
  const capacities = [];
  pool.onCapacityChanged(capacity => capacities.push(capacity));
  await engine.open(new Uint8Array([1]));
  await openHelpers(engine, pool, primary);
  assert.deepEqual(capacities, [3]);
  assert.equal(helpers.length, 2);
  const results = await Promise.all([render(engine, 'a'), render(engine, 'b'), render(engine, 'c')]);
  assert.deepEqual(results.map(result => result.from).sort(), ['helper-0', 'helper-1', 'primary']);
  for (const result of results) {
    assert.equal(result.revision, engine.revision);
  }
  const helperRequest = helpers[0].renders[0];
  assert.equal(helperRequest.sessionId, 'helper-0');
  assert.equal(helperRequest.payload.pageIndex, 0);
  assert.equal(helperRequest.payload.pageEpoch, undefined);
  await engine.close();
  assert.equal(helpers.every(helper => helper.closed), true);
});

test('hidden objects and full-page renders stay on the primary', async () => {
  const { engine, primary, helpers, pool } = engineWithHelpers();
  await engine.open(new Uint8Array([1]));
  await openHelpers(engine, pool, primary);
  const before = primary.renders.length;
  await render(engine, 'hidden', { hiddenNativeStableIds: ['object-1'] });
  await render(engine, 'hidden-annotation', { hiddenAnnotationObjectNumbers: [12] });
  await render(engine, 'page', { tile: null });
  assert.equal(primary.renders.length, before + 3);
  assert.equal(helpers[0].renders.length + helpers[1].renders.length, 0);
});

test('a new revision retires the helpers and their capacity', async () => {
  const { engine, primary, helpers, pool } = engineWithHelpers();
  const capacities = [];
  pool.onCapacityChanged(capacity => capacities.push(capacity));
  await engine.open(new Uint8Array([1]));
  await openHelpers(engine, pool, primary);
  pool.invalidate();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(capacities, [3, 1]);
  assert.equal(pool.readyFor(engine.revision), false);
  assert.equal(helpers.every(helper => helper.closed), true);
  assert.equal(pool.render({ payload: {}, jobId: 'late', revision: engine.revision }), null);
});

test('a failing helper leaves the tile to the primary', async () => {
  const { engine, primary, pool } = engineWithHelpers({ fail: true });
  await engine.open(new Uint8Array([1]));
  await openHelpers(engine, pool, primary);
  const result = await render(engine, 'retry');
  assert.equal(result.from, 'primary');
});

test('a cancelled helper job is cancelled in the helper', async () => {
  const { engine, primary, helpers, pool } = engineWithHelpers();
  await engine.open(new Uint8Array([1]));
  await openHelpers(engine, pool, primary);
  helpers[0].delay = 20;
  const pending = render(engine, 'cancel-me');
  assert.equal(await engine.cancelRender('cancel-me'), true);
  assert.deepEqual(helpers[0].cancels, ['cancel-me']);
  await pending.catch(() => {});
  await engine.close();
});

test('the helper count follows the machine', () => {
  assert.equal(renderHelperCount({ hardwareConcurrency: 2, deviceMemory: 8 }), 0);
  assert.equal(renderHelperCount({ hardwareConcurrency: 4, deviceMemory: 2 }), 0);
  assert.equal(renderHelperCount({ hardwareConcurrency: 4, deviceMemory: 8 }), 2);
  assert.equal(renderHelperCount({ hardwareConcurrency: 16 }), 2);
  assert.equal(renderHelperCount(undefined), 0);
});

test('a session on the committed bytes renders the same tile pixels as the edited session', async t => {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  t.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([500, 500]);
  for (let index = 0; index < 40; index += 1) {
    page.drawRectangle({ x: 10 + index * 11, y: 20 + index * 9, width: 30, height: 20, color: rgb(index / 40, 0.3, 0.6), opacity: 0.7 });
    page.drawText(`Line ${index}`, { x: 20, y: 480 - index * 11, size: 9, font });
  }
  const primary = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(await document.save({ useObjectStreams: false })),
    requestedSessionId: 'helper-primary', warmFidelityBaseline: false } });
  let helper = null;
  try {
    const request = (session, type, payload) => api.executeEngineSessionRequest(pdfium, {
      protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: `${type}-${Math.random()}`, type,
      sessionId: session.id, revision: session.revision, transactionId: null, payload,
    });
    const object = api.inspectSessionPage(pdfium, primary, { pageIndex: 0 }).objects.find(item => item.typeName === 'path');
    await api.applySessionTransaction(pdfium, primary, { transactionId: 'move', revision: primary.revision,
      payload: { commands: [{ commandId: 'move', type: 'object.transform', targetId: object.stableId,
        payload: { matrix: [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d, object.matrix.e + 9, object.matrix.f + 4] } }] } });
    const snapshot = (await request(primary, EngineRequestType.RECOVERY_SNAPSHOT, {})).response.result.bytes;
    helper = api.openEngineSession(pdfium, { payload: { bytes: snapshot, requestedSessionId: 'helper-secondary', warmFidelityBaseline: false } });
    const tileRender = async (session, jobId) => {
      const { response } = await request(session, EngineRequestType.RENDER, { pageIndex: 0, scale: 2,
        tile: { x: 0, y: 0, width: 250, height: 250 }, rotation: 0, byteOrder: 'RGBA', annotationMode: 'document',
        hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [], jobId });
      assert.equal(response.ok, true, response.error?.message);
      return response.result;
    };
    const live = await tileRender(primary, 'live');
    const copy = await tileRender(helper, 'copy');
    assert.equal(live.width, copy.width);
    assert.deepEqual(Buffer.compare(Buffer.from(live.pixels), Buffer.from(copy.pixels)), 0);
  } finally {
    api.closeEngineSession(pdfium, primary);
    if (helper) api.closeEngineSession(pdfium, helper);
  }
});
