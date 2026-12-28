import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { RenderWorkerPool, renderWorkerCount } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/render-workers.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand, createPdfTransaction } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { turns, until } from '../../support/turns.mjs';

// K8: the edit worker edits, render workers render the confirmed revision. A commit that holds the edit worker must
// not hold a tile of the revision before it; after the commit every tile comes from the new revision's bytes.

function reply(request, { ok = true, result = {}, error = null, revision = request.revision ?? 0, sessionId } = {}) {
  return { protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: request.requestId, type: request.type, ok,
    sessionId: sessionId || request.sessionId || null, revision, transactionId: request.transactionId ?? null,
    result: ok ? result : null, error };
}

/** The edit worker: commits can be held open, and each answers with the new revision's bytes when asked to. */
class EditTransport {
  renders = [];
  transactions = [];
  hold = null;
  publish = true;
  closed = false;
  async request(request) {
    if (request.type === EngineRequestType.OPEN_SESSION) {
      this.openPayload = request.payload;
      return reply(request, { result: { sessionId: 'edit', revision: 0, editRenderPageStamp: 'stamp-0' }, sessionId: 'edit', revision: 0 });
    }
    if (request.type === EngineRequestType.APPLY_TRANSACTION) {
      this.transactions.push(request);
      if (this.hold) await this.hold;
      const committedRevision = request.revision + 1;
      this.revision = committedRevision;
      // The worker's render page stamp: unchanged by an annotation-only commit (`annotationOnly` in these tests).
      if (!this.annotationOnly) this.stamp = (this.stamp || 0) + 1;
      return reply(request, { revision: committedRevision, result: { committedRevision, dirtyPages: ['page-0'], pageEpochs: {},
        ...(this.parsed ? { editCommittedPageIndexes: [0] } : {}),
        editRenderPageStamp: `stamp-${this.stamp || 0}`,
        ...(request.payload.publishCommittedSnapshot && this.publish
          ? { committedSnapshot: new Uint8Array([37, 80, 68, 70, committedRevision]) } : {}) } });
    }
    if (request.type === EngineRequestType.RENDER) {
      this.renders.push(request);
      if (request.revision !== (this.revision || 0)) {
        return reply(request, { ok: false, error: { code: 'revision-conflict', message: 'stale' }, revision: this.revision });
      }
      return reply(request, { result: { revision: request.revision, from: 'edit' } });
    }
    if (request.type === EngineRequestType.RECOVERY_SNAPSHOT) {
      return reply(request, { result: { revision: request.revision, bytes: new Uint8Array([37, 80, 68, 70, 99]) } });
    }
    if (request.type === EngineRequestType.CANCEL_RENDER) return reply(request, { result: { cancelled: true } });
    if (request.type === EngineRequestType.CLOSE_SESSION) return reply(request);
    throw new Error(`Unexpected ${request.type}`);
  }
  close() { this.closed = true; }
}

/** A render worker: sessions hold the bytes they were opened with; a render reports which bytes it drew. */
class RenderTransport {
  constructor(name) { this.name = name; this.sessions = new Map(); this.renders = []; this.cancels = []; this.closed = false; this.opens = []; this.queues = new Map(); }
  request(request) {
    // Like the worker: one queue per session, so a close runs after the renders sent before it.
    if (request.type === EngineRequestType.OPEN_SESSION || request.type === EngineRequestType.CANCEL_RENDER) return this.handle(request);
    const tail = this.queues.get(request.sessionId) || Promise.resolve();
    const next = tail.then(() => this.handle(request));
    this.queues.set(request.sessionId, next.catch(() => {}));
    return next;
  }
  async handle(request) {
    if (this.closed) throw new Error('closed');
    if (request.type === EngineRequestType.OPEN_SESSION) {
      this.opens.push(request.payload);
      const id = `${this.name}-s${this.sessions.size + this.opens.length}`;
      this.sessions.set(id, request.payload.bytes);
      return reply(request, { result: { sessionId: id, revision: 0 }, sessionId: id, revision: 0 });
    }
    if (request.type === EngineRequestType.RENDER) {
      this.renders.push(request);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (this.hold) await this.hold;
      const bytes = this.sessions.get(request.sessionId);
      if (!bytes) return reply(request, { ok: false, error: { code: 'session-not-found', message: 'gone' } });
      return reply(request, { result: { revision: request.revision, from: this.name, bytesTag: bytes[4] } });
    }
    if (request.type === EngineRequestType.CANCEL_RENDER) { this.cancels.push(request.payload.jobId); return reply(request, { result: { cancelled: true } }); }
    if (request.type === EngineRequestType.CLOSE_SESSION) { this.sessions.delete(request.sessionId); return reply(request); }
    throw new Error(`Unexpected ${request.type}`);
  }
  close() { this.closed = true; }
}

function setup({ size = 2, idleCloseMs = 60_000, rewarmDelayMs = 0, closeDelayMs = 0 } = {}) {
  const edit = new EditTransport();
  const workers = [];
  const pool = new RenderWorkerPool({ size, idleCloseMs, rewarmDelayMs, closeDelayMs, createTransport: () => {
    const transport = new RenderTransport(`render-${workers.length}`);
    workers.push(transport);
    return transport;
  } });
  const engine = new PdfEngineSessionOrchestrator({ transport: edit, renderHelpers: pool });
  return { edit, workers, pool, engine };
}

const tile = { x: 0, y: 0, width: 256, height: 256 };
const render = (engine, jobId, extra = {}) => engine.render({ pageId: 'page-0', pageIndex: 0, scale: 1, tile, jobId, ...extra });
const move = (engine, id) => engine.applyTransaction(createPdfTransaction({ transactionId: id, sessionId: engine.sessionId,
  baseRevision: engine.revision, createdAt: 1, commands: [createPdfCommand({ commandId: `${id}-c`,
    type: CommandType.OBJECT_TRANSFORM, targetId: 'page-0:object-1', payload: { matrix: [1, 0, 0, 1, 5, 5] } })] }));
const settle = () => turns();
/** With the test's own clock (t.mock.timers): lets `promise` settle, each turn moves that clock by 1 ms. */
const drive = async (t, promise) => {
  let open = true;
  const settled = Promise.resolve(promise).finally(() => { open = false; });
  settled.catch(() => {});
  for (let turn = 0; turn < 500 && open; turn += 1) {
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(open, false, 'still running after 500 turns');
  return settled;
};
/** Two tiles of a page no render worker has parsed: the idle edit worker draws one, a render worker the other. */
const warmUp = async engine => {
  const results = await Promise.all([render(engine, `warm-${Math.random()}`), render(engine, `warm-${Math.random()}`)]);
  await settle();
  return results;
};
/** Renders until a render worker has parsed page 0 at the current revision (it parses in the background). */
const untilWarm = async (engine, pool) => {
  for (let attempt = 0; attempt < 50 && !pool.warmFor(engine.revision, 0); attempt += 1) {
    await Promise.all([render(engine, `poke-${Math.random()}`), render(engine, `poke-${Math.random()}`)]);
    await settle();
  }
  assert.equal(pool.warmFor(engine.revision, 0), true);
};

test('render workers open the document with the edit worker and take tiles and page rasters', async () => {
  const { engine, edit, workers, pool } = setup();
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  assert.equal(edit.openPayload.renderWorkers, true);
  assert.equal(workers.length, 2);
  assert.deepEqual(workers.map(worker => worker.opens[0].renderOnly), [true, true]);
  const warm = await warmUp(engine);
  assert.deepEqual(warm.map(result => result.from), ['edit', 'render-0'], 'one cold raster goes to the idle edit worker');
  const results = await Promise.all([render(engine, 'a'), render(engine, 'b'), render(engine, 'page', { tile: null })]);
  assert.equal(results.every(result => result.from.startsWith('render-') && result.revision === 0), true);
  assert.equal(new Set(results.map(result => result.from)).size, 2, 'both render workers draw');
  assert.equal(edit.renders.length, 1);
  assert.equal(pool.rendered, 4);
  // Hidden objects are the edit session's Stable IDs: only the edit worker can hide them.
  await render(engine, 'hidden', { hiddenNativeStableIds: ['object-1'] });
  assert.equal(edit.renders.length, 2);
  await engine.close();
  assert.equal(workers.every(worker => worker.closed), true);
});

test('a held commit does not hold tiles of the confirmed revision', async () => {
  const { engine, edit, workers } = setup();
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  let release;
  edit.hold = new Promise(resolve => { release = resolve; });
  const commit = move(engine, 'tx-1');
  await settle();
  assert.equal(edit.transactions.length, 1, 'the commit is with the edit worker');
  let during = null;
  void render(engine, 'during').then(result => { during = result; });
  await settle();
  assert.ok(during, 'the tile waited for the commit');
  assert.equal(during.revision, 0);
  assert.equal(during.bytesTag, 0);
  assert.equal(edit.renders.length, 0);
  release();
  await commit;
  assert.equal(engine.revision, 1);
  assert.equal(edit.transactions[0].payload.publishCommittedSnapshot, true);
  // The next tile is drawn from the committed revision's bytes in a render worker.
  const after = await render(engine, 'after');
  assert.equal(after.revision, 1);
  assert.equal(after.bytesTag, 1);
  assert.equal(after.from.startsWith('render-'), true);
  await settle();
  // The previous revision's sessions are closed once the new one is open.
  assert.equal(workers.every(worker => [...worker.sessions.values()].every(bytes => bytes[4] === 1)), true);
  await engine.close();
});

// PDF-A1: closing a dense document takes a render worker ~0.1 s; sent at once, the close sat in front of the new
// revision's first tiles. It waits a moment now, and at most one closed session waits per worker.
test('a render worker closes the previous revision after its first tiles, and at most one waits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { engine, workers } = setup({ size: 1, closeDelayMs: 2_000 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await move(engine, 'tx-1');
  await drive(t, render(engine, 'after-1'));
  await drive(t, turns());
  assert.deepEqual([...workers[0].sessions.values()].map(bytes => bytes[4]).sort(), [0, 1],
    'the previous revision is still open while the first tiles draw');
  await move(engine, 'tx-2');
  await drive(t, render(engine, 'after-2'));
  await drive(t, turns());
  assert.deepEqual([...workers[0].sessions.values()].map(bytes => bytes[4]).sort(), [1, 2],
    'a further revision closes the waiting session at once');
  t.mock.timers.tick(2_000);
  await drive(t, turns());
  assert.deepEqual([...workers[0].sessions.values()].map(bytes => bytes[4]), [2], 'the waiting session closes after the delay');
  await drive(t, engine.close());
});

test('a tile that lands after its revision was replaced is refused, never shown as the new revision', async () => {
  const { engine, workers, pool } = setup({ size: 1 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await warmUp(engine);
  let land;
  workers[0].hold = new Promise(resolve => { land = resolve; });
  const old = render(engine, 'old');
  await settle();
  await move(engine, 'tx-1');
  workers[0].hold = null;
  land();
  await assert.rejects(old, error => error.code === 'revision-conflict');
  await untilWarm(engine, pool);
  const fresh = await render(engine, 'fresh');
  assert.equal(fresh.bytesTag, 1);
  await engine.close();
});

test('a commit without bytes leaves that revision to the edit worker and frees the render workers', async () => {
  const { engine, edit, workers, pool } = setup();
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  edit.publish = false;
  await move(engine, 'tx-1');
  await settle();
  assert.equal(workers.every(worker => worker.closed), true);
  const result = await render(engine, 'fallback');
  assert.equal(result.from, 'edit');
  assert.equal(pool.readyFor(1), false);
  edit.publish = true;
  await move(engine, 'tx-2');
  const back = await render(engine, 'back');
  assert.equal(back.from.startsWith('render-'), true);
  assert.equal(back.bytesTag, 2);
  await engine.close();
});

test('several quick commits load only the newest revision', async () => {
  const { engine, workers } = setup({ size: 1 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await move(engine, 'tx-1');
  await move(engine, 'tx-2');
  const result = await render(engine, 'newest');
  assert.equal(result.bytesTag, 2);
  assert.equal(workers[0].sessions.size, 1);
  await engine.close();
});

test('cancelling a tile reaches the render worker that draws it', async () => {
  const { engine, workers } = setup({ size: 1 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await warmUp(engine);
  let land;
  workers[0].hold = new Promise(resolve => { land = resolve; });
  const pending = render(engine, 'cancel-me');
  await settle();
  assert.equal(await engine.cancelRender('cancel-me'), true);
  assert.deepEqual(workers[0].cancels, ['cancel-me']);
  land();
  await pending.catch(() => {});
  await engine.close();
});

test('idle render workers end and reopen from the committed snapshot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { engine, edit, workers, pool } = setup({ size: 1, idleCloseMs: 60_000 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await drive(t, render(engine, 'first'));
  assert.equal(workers[0].closed, false);
  t.mock.timers.tick(60_000);
  await drive(t, turns());
  assert.equal(workers[0].closed, true);
  assert.equal(pool.running, 0);
  const meanwhile = await drive(t, render(engine, 'meanwhile'));
  assert.equal(meanwhile.from, 'edit');
  await drive(t, turns());
  assert.equal(pool.running, 1, 'reopened from the recovery snapshot');
  let release;
  edit.hold = new Promise(resolve => { release = resolve; });
  const commit = move(engine, 'tx-idle');
  await drive(t, turns());
  const reopened = await drive(t, render(engine, 'reopened'));
  assert.equal(reopened.from, 'render-1');
  assert.equal(reopened.bytesTag, 99);
  release();
  await drive(t, commit);
  await drive(t, engine.close());
});

test('a page no render worker has parsed goes to an idle edit worker, never to a busy one', async () => {
  const { engine, edit, workers, pool } = setup({ size: 1 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  assert.equal((await render(engine, 'cold')).from, 'edit', 'idle edit worker, cold render worker');
  let release;
  edit.hold = new Promise(resolve => { release = resolve; });
  const commit = move(engine, 'tx-1');
  await settle();
  let during = null;
  void render(engine, 'during').then(result => { during = result; });
  await settle();
  assert.equal(during?.from, 'render-0', 'never behind a commit');
  release();
  await commit;
  // The render worker parses the page again for the new revision on its own (rewarm delay 0, but asynchronous):
  // wait for that instead of a fixed 5 ms, which lost the race under load.
  await until(() => pool.warmFor(engine.revision, 0), 'the page to be parsed again');
  // ... so tiles stay with it.
  assert.equal(workers[0].renders.at(-1).payload.scale, 0.02);
  assert.equal((await render(engine, 'after')).from, 'render-0');
  await engine.close();
});

// picture-late-after-undo: on a 100-page document the next step's picture waited behind dozens of pages nobody looked at.
const OVERSCAN = 10;
const parsedAhead = workers => workers.flatMap(worker => worker.renders).filter(request => request.payload.scale === 0.02)
  .map(request => request.payload.pageIndex);

test('after a commit the render workers parse the pages on screen again, not every page a thumbnail was drawn of', async () => {
  const { engine, edit, workers } = setup({ size: 1 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  // Hidden behind a commit, so that the render worker draws all of them and none goes to the idle edit worker.
  let release;
  edit.hold = new Promise(resolve => { release = resolve; });
  const first = move(engine, 'tx-1');
  await settle();
  for (let index = 1; index <= 9; index += 1) {
    await render(engine, `thumbnail-${index}`, { pageId: `page-${index}`, pageIndex: index, tile: null, priority: OVERSCAN });
  }
  await render(engine, 'shown');
  release();
  await first;
  await until(() => parsedAhead(workers).includes(0), 'the page on screen to be parsed again');
  await settle();
  assert.deepEqual([...new Set(parsedAhead(workers))], [0]);
  await engine.close();
});

test('a thumbnail does not make the workers parse its page', async () => {
  const { engine, workers, edit } = setup({ size: 2 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await render(engine, 'thumbnail', { pageId: 'page-4', pageIndex: 4, tile: null, priority: OVERSCAN });
  await settle();
  assert.deepEqual(parsedAhead([...workers, edit]), []);
  await engine.close();
});

test('the tiles of a new revision go to all render workers, also when one has it a moment earlier', async () => {
  const { engine, workers } = setup({ size: 3 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await settle();
  const late = [];
  for (const worker of workers.slice(1)) {
    const handle = worker.handle.bind(worker);
    worker.handle = async request => {
      if (request.type === EngineRequestType.OPEN_SESSION) await new Promise(resolve => late.push(resolve));
      return handle(request);
    };
  }
  let land;
  const drawn = new Promise(resolve => { land = resolve; });
  for (const worker of workers) worker.hold = drawn;
  await move(engine, 'tx-1');
  const drawnBefore = workers[0].renders.length;
  const tiles = Promise.all(['a', 'b', 'c'].map(id => render(engine, id)));
  await settle();
  assert.equal(workers[0].renders.length, drawnBefore + 1, 'the first tile starts with the first worker that has the revision');
  late.splice(0).forEach(open => open());
  await settle();
  land();
  const from = (await tiles).map(result => result.from);
  assert.equal(new Set(from).size, 3, `each worker one: ${from}`);
  await engine.close();
});

test('after an annotation-only commit the edit worker, which keeps the page parsed, draws all its tiles', async () => {
  // The render worker parses the new revision's page only later (rewarm delay); until then it is cold.
  const { engine, edit, workers, pool } = setup({ size: 1, rewarmDelayMs: 10_000 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  await warmUp(engine);
  edit.annotationOnly = true;
  await move(engine, 'tx-annotation');
  await settle();
  assert.equal(pool.warmFor(engine.revision, 0), false);
  const results = await Promise.all([render(engine, "a"), render(engine, "b"), render(engine, "c")]);

  assert.deepEqual(results.map(result => result.from), ['edit', 'edit', 'edit']);
  // A content commit: the edit worker parses anew too, so one tile goes there and the rest to the render worker.
  edit.annotationOnly = false;
  await move(engine, 'tx-content');
  await settle();
  const after = await Promise.all([render(engine, 'd'), render(engine, 'e')]);
  assert.deepEqual(after.map(result => result.from).sort(), ['edit', 'render-0']);
  void workers;
  await engine.close();
});

test('the render worker count follows the machine and the document', () => {
  assert.equal(renderWorkerCount({ hardwareConcurrency: 4, deviceMemory: 1 }), 0);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 2, deviceMemory: 8 }), 1);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 8, deviceMemory: 2 }), 1);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 8, deviceMemory: 4 }), 1);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 4, deviceMemory: 8 }), 2);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 6 }), 2);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 16, deviceMemory: 8 }), 3);
  assert.equal(renderWorkerCount({ hardwareConcurrency: 16, deviceMemory: 8 }, 80 * 1024 * 1024), 1);
  assert.equal(renderWorkerCount(undefined), 1);
});

test('the committed bytes a transaction publishes render the same pixels in a render-only session', async t => {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, executeEngineSessionRequest, fidelityBaselineYieldChannel, engineSessions };`,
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
  const page = document.addPage([400, 400]);
  for (let index = 0; index < 30; index += 1) {
    page.drawRectangle({ x: 10 + index * 12, y: 15 + index * 11, width: 28, height: 18, color: rgb(index / 30, 0.4, 0.7) });
  }
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const edit = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'k8-edit', warmFidelityBaseline: false,
    renderWorkers: true } });
  let renderSession = null;
  try {
    const request = (session, type, payload, extra = {}) => api.executeEngineSessionRequest(pdfium, {
      protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: `${type}-${Math.random()}`, type,
      sessionId: session.id, revision: session.revision, transactionId: null, payload, ...extra,
    });
    const object = api.inspectSessionPage(pdfium, edit, { pageIndex: 0 }).objects.find(item => item.typeName === 'path');
    const { response, transfer } = await request(edit, EngineRequestType.APPLY_TRANSACTION, {
      publishCommittedSnapshot: true,
      commands: [{ commandId: 'move', type: 'object.transform', targetId: object.stableId,
        payload: { matrix: [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d, object.matrix.e + 11, object.matrix.f + 6] } }],
    }, { transactionId: 'k8-move' });
    assert.equal(response.ok, true, response.error?.message);
    const snapshot = response.result.committedSnapshot;
    assert.ok(snapshot instanceof Uint8Array && snapshot.byteLength > 0, 'the commit publishes its bytes');
    assert.ok(transfer.includes(snapshot.buffer), 'the bytes are transferred, not cloned');
    assert.notEqual(snapshot.buffer, edit.committedSnapshotBytes.buffer, 'the edit worker keeps its own copy');
    const tileRender = async (session, jobId, revision) => {
      const { response: rendered } = await request(session, EngineRequestType.RENDER, { pageIndex: 0, scale: 2,
        tile: { x: 0, y: 0, width: 400, height: 400 }, rotation: 0, byteOrder: 'RGBA', annotationMode: 'document',
        hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [], jobId }, { revision });
      assert.equal(rendered.ok, true, rendered.error?.message);
      return rendered.result;
    };
    const live = await tileRender(edit, 'live', edit.revision);
    renderSession = api.openEngineSession(pdfium, { payload: { bytes: snapshot, requestedSessionId: 'k8-render',
      warmFidelityBaseline: false, renderOnly: true } });
    assert.equal(renderSession.committedSnapshotBytes, null, 'a render-only session keeps no second copy');
    const fromSnapshot = await tileRender(renderSession, 'snapshot', 0);
    assert.equal(Buffer.compare(Buffer.from(live.pixels), Buffer.from(fromSnapshot.pixels)), 0,
      'the render worker draws exactly what the edit session holds');
    const original = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'k8-original',
      warmFidelityBaseline: false, renderOnly: true } });
    try {
      const fromOriginal = await tileRender(original, 'original', 0);
      assert.notEqual(Buffer.compare(Buffer.from(fromSnapshot.pixels), Buffer.from(fromOriginal.pixels)), 0,
        'the published bytes contain the move');
    } finally {
      api.closeEngineSession(pdfium, original);
    }
    // Without the flag, nothing extra is sent.
    const plain = await request(edit, EngineRequestType.APPLY_TRANSACTION, {
      commands: [{ commandId: 'move-2', type: 'object.transform', targetId: object.stableId,
        payload: { matrix: [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d, object.matrix.e + 20, object.matrix.f + 6] } }],
    }, { transactionId: 'k8-move-2', revision: edit.revision });
    assert.equal(plain.response.ok, true, plain.response.error?.message);
    assert.equal(plain.response.result.committedSnapshot, undefined);
  } finally {
    api.closeEngineSession(pdfium, edit);
    if (renderSession) api.closeEngineSession(pdfium, renderSession);
  }
});

test('the commit exposes the parsed page for this revision only (PDF-A1)', async () => {
  const { engine, edit } = setup({ size: 1 });
  await engine.open(new Uint8Array([37, 80, 68, 70, 0]));
  try {
    assert.equal((await move(engine, 'before')).editCommittedPageIndexes, undefined);
    edit.parsed = true;
    assert.deepEqual((await move(engine, 'parsed')).editCommittedPageIndexes, [0]);
    edit.parsed = false;
    assert.equal((await move(engine, 'after')).editCommittedPageIndexes, undefined);
  } finally {
    await engine.close();
  }
});
