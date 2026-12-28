import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { EngineRequestType } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import {
  newProbeDiag,
  accumulateProbeWordDiff,
  probeDivergenceIsWithinTolerance,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/content-regeneration-tolerance.js';

const workerPath = path.resolve(import.meta.dirname, '../../../../../packages/pdf-editor/src/pdfium-worker.js');

function extractHelpers(workerSource) {
  workerSource = workerSource.replace(/\r\n/g, '\n');
  const helperStartMarker = '// Losslessly retain one complete immutable baseline raster';
  const helperEndMarker = '\n\nconst UNSAFE_PAGE_CONTENT_MESSAGE =';
  const helperStart = workerSource.indexOf(helperStartMarker);
  const helperEnd = workerSource.indexOf(helperEndMarker, helperStart + helperStartMarker.length);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, 'Could not locate fidelity baseline helpers.');

  const wrapperStartMarker = 'async function compareProbePages(';
  const wrapperEndMarker = '\n\nasync function probePageContentRegeneration(';
  const wrapperStart = workerSource.indexOf(wrapperStartMarker, helperEnd);
  const wrapperEnd = workerSource.indexOf(wrapperEndMarker, wrapperStart + wrapperStartMarker.length);
  assert.ok(wrapperStart >= 0 && wrapperEnd > wrapperStart, 'Could not locate cache comparison wrapper.');
  return `${workerSource.slice(helperStart, helperEnd)}\n\n${workerSource.slice(wrapperStart, wrapperEnd)}`;
}

function createRuntime(helperSource, options = {}) {
  const engineSessions = new Map();
  const timers = new Map();
  const closed = [];
  const heap = new Uint8Array(32 * 1024 * 1024);
  let nextTimerId = 1;
  let nextBitmap = 80;
  let renderCount = 0;
  let coldCalls = 0;
  let coldHandler = () => ({ safe: true, width: 2, height: 1, comparedPixels: 2 });
  let renderedBytes = new Uint8Array(8);
  const dimensions = options.dimensions || { width: 4096, height: 2048 };
  const fakeSetTimeout = (callback, delay = 0) => {
    const id = nextTimerId++;
    timers.set(id, { callback, delay });
    return id;
  };
  const fakeClearTimeout = id => timers.delete(id);
  const compareProbePagesCold = (...args) => {
    coldCalls += 1;
    return coldHandler(...args);
  };
  const load = new Function(
    'CONTENT_REGENERATION_PROBE_LIMITS',
    'PDFIUM_RENDER_FLAGS',
    'engineSessions',
    'MessageChannel',
    'sessionPageId',
    'openProbeDocument',
    'closeProbeDocument',
    'probePageDimensions',
    'enqueueSessionOperation',
    'EngineRequestType',
    'setTimeout',
    'clearTimeout',
    'performance',
    'console',
    'CompressionStream',
    'DecompressionStream',
    'compareProbePagesCold',
    'dropRenderPageCache',
    'newProbeDiag',
    'accumulateProbeWordDiff',
    'probeDivergenceIsWithinTolerance',
    `${helperSource}\nreturn {
      startFidelityBaselineWarmup,
      memoizeFidelityBaselineFailure,
      cancelFidelityBaselineWarmup,
      noteFidelityBaselineRequestArrival,
      finishFidelityBaselineRequestArrival,
      finalizeFidelityBaselineWarmup,
      createFidelityBaselineIdentity,
      deflateFidelityBaselineBytes,
      compareProbePages,
      getActive: () => activeFidelityBaselineWarmup,
      getQueued: () => queuedFidelityBaselineWarmup,
      signature: FIDELITY_BASELINE_SIGNATURE,
    };`,
  );
  const helpers = load(
    Object.freeze({
      maxDocumentBytes: 64 * 1024 * 1024,
      maxPagePixels: 64 * 1024 * 1024,
      scale: 2,
      tileEdge: 2048,
    }),
    Object.freeze({ annotations: 1, lcdText: 2 }),
    engineSessions,
    undefined,
    (session, pageIndex) => session.pageIds[pageIndex],
    () => ({ documentHandle: 71, inputPtr: 72 }),
    (_pdfium, probe) => { if (probe) closed.push(['probe', probe.documentHandle]); },
    () => ({ ...dimensions }),
    async (_session, operation) => operation(),
    EngineRequestType,
    fakeSetTimeout,
    fakeClearTimeout,
    performance,
    { log() {} },
    CompressionStream,
    DecompressionStream,
    compareProbePagesCold,
    (_pdfium, session) => { session.renderCacheReleased = true; },
    newProbeDiag,
    accumulateProbeWordDiff,
    probeDivergenceIsWithinTolerance,
  );
  const pdfium = {
    FPDF_LoadPage: () => 73,
    FPDF_ClosePage: pageHandle => closed.push(['page', pageHandle]),
    FPDFBitmap_Create: () => nextBitmap++,
    FPDFBitmap_FillRect: () => {},
    FPDF_RenderPageBitmap: () => {
      renderCount += 1;
      heap.set(renderedBytes, 64);
    },
    FPDFBitmap_GetStride: () => dimensions.width * 4,
    FPDFBitmap_GetBuffer: () => 64,
    FPDFBitmap_Destroy: () => {},
    pdfium: { HEAPU8: heap },
  };
  const createSession = (id = 'lifecycle-session') => ({
    id,
    documentHandle: 1,
    tainted: false,
    committedSnapshotBytes: new Uint8Array(1024),
    revision: 0,
    initialRevision: 0,
    pageCount: 1,
    pageIds: [`${id}:page-0`],
    pageEpochs: new Map([[0, 0]]),
    sourceTransparentPages: new Set([0]),
    warmFidelityBaselineEnabled: true,
    fidelityBaselineAttempt: null,
    fidelityBaselineWarmup: null,
    fidelityBaselineCache: null,
    fidelityBaselineArrivalCount: 0,
    pending: 0,
  });
  const runTimers = delay => {
    const selected = [...timers.entries()].filter(([, timer]) => timer.delay === delay);
    for (const [id, timer] of selected) {
      timers.delete(id);
      timer.callback();
    }
    return selected.length;
  };
  return {
    engineSessions,
    timers,
    closed,
    helpers,
    pdfium,
    createSession,
    runTimers,
    get renderCount() { return renderCount; },
    get coldCalls() { return coldCalls; },
    setColdHandler(handler) { coldHandler = handler; },
    setRenderedBytes(bytes) { renderedBytes = bytes; },
  };
}

async function createCompleteCache(runtime, session, baselineBytes) {
  const compressed = await runtime.helpers.deflateFidelityBaselineBytes(baselineBytes, 1024);
  const identity = runtime.helpers.createFidelityBaselineIdentity(session, 0);
  session.fidelityBaselineCache = Object.freeze({
    complete: true,
    identity,
    signature: runtime.helpers.signature,
    width: 2,
    height: 1,
    tiles: Object.freeze([Object.freeze({
      x: 0,
      y: 0,
      width: 2,
      height: 1,
      pairWidth: 2,
      pairHeight: 1,
      stride: 8,
      rawBytes: 8,
      compressedChunks: Object.freeze(compressed.chunks),
      compressedBytes: compressed.byteLength,
    })]),
  });
}

test('fidelity baseline lifecycle and comparison contracts', { timeout: 120_000 }, async t => {
  const helperSource = extractHelpers(await readFile(workerPath, 'utf8'));

  await t.test('stale memo and invalid entry points are rejected before allocation', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('stale');
    session.fidelityBaselineAttempt = {
      sourceBytesRef: session.committedSnapshotBytes,
      revision: 0,
      pageIndex: 0,
      pageId: session.pageIds[0],
      pageEpoch: 0,
      status: 'failed',
      reason: 'old-failure',
    };
    assert.deepEqual(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0),
      { started: false, reason: 'stale-identity' },
    );
    runtime.engineSessions.set(session.id, session);
    assert.deepEqual(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 1),
      { started: false, reason: 'ineligible' },
    );
    session.committedSnapshotBytes = { byteLength: 64 * 1024 * 1024 + 1 };
    assert.deepEqual(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0),
      { started: false, reason: 'ineligible' },
    );
    assert.equal(runtime.closed.length, 0);
  });

  await t.test('stale asynchronous failure cannot replace a newer attempt', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('stale-memo');
    runtime.engineSessions.set(session.id, session);
    const staleState = {
      identity: runtime.helpers.createFidelityBaselineIdentity(session, 0),
    };
    const newerAttempt = { status: 'pending', token: 'newer-attempt' };
    session.committedSnapshotBytes = new Uint8Array(1024);
    session.revision = 1;
    session.fidelityBaselineAttempt = newerAttempt;
    runtime.helpers.memoizeFidelityBaselineFailure(staleState, 'late-failure');
    assert.equal(session.fidelityBaselineAttempt, newerAttempt);
  });

  await t.test('mutation-cancelled busy builder queues and restarts after finalization', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('mutation');
    runtime.engineSessions.set(session.id, session);
    assert.equal(runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0).started, true);
    const oldState = runtime.helpers.getActive();
    oldState.busy = true;
    const arrival = runtime.helpers.noteFidelityBaselineRequestArrival({
      type: EngineRequestType.APPLY_TRANSACTION,
      sessionId: session.id,
    });
    assert.equal(oldState.cancelled, true);
    assert.equal(oldState.cancelReason, 'mutation-arrival');
    assert.deepEqual(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0),
      { started: false, reason: 'queued-after-cancelled' },
    );
    runtime.helpers.finishFidelityBaselineRequestArrival(runtime.pdfium, arrival);
    oldState.busy = false;
    runtime.helpers.finalizeFidelityBaselineWarmup(runtime.pdfium, oldState, oldState.cancelReason);
    assert.equal(runtime.runTimers(0), 2);
    const replacement = runtime.helpers.getActive();
    assert.ok(replacement && replacement !== oldState);
    assert.equal(replacement.cancelled, false);
    assert.equal(session.fidelityBaselineWarmup, replacement);
  });

  await t.test('expiry memo blocks false resume of its busy builder', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('expiry');
    runtime.engineSessions.set(session.id, session);
    assert.equal(runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0).started, true);
    const state = runtime.helpers.getActive();
    state.busy = true;
    assert.equal(runtime.runTimers(30_000), 1);
    assert.equal(state.cancelled, true);
    assert.equal(state.cancelReason, 'warmup-wall-time-limit');
    assert.equal(session.fidelityBaselineAttempt?.status, 'failed');
    assert.deepEqual(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0),
      { started: false, reason: 'memoized-failure' },
    );
    assert.equal(runtime.helpers.getQueued(), null);
  });

  await t.test('explicit cancel queues a fresh builder instead of resuming cancelled state', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('cancel');
    runtime.engineSessions.set(session.id, session);
    assert.equal(runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0).started, true);
    const oldState = runtime.helpers.getActive();
    oldState.busy = true;
    runtime.helpers.cancelFidelityBaselineWarmup(runtime.pdfium, session, 'test-cancel', false);
    assert.deepEqual(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0),
      { started: false, reason: 'queued-after-cancelled' },
    );
    oldState.busy = false;
    runtime.helpers.finalizeFidelityBaselineWarmup(runtime.pdfium, oldState, oldState.cancelReason);
    assert.equal(runtime.runTimers(0), 2);
    assert.notEqual(runtime.helpers.getActive(), oldState);
  });

  await t.test('queued callback rechecks identity after source replacement', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('queued-stale');
    runtime.engineSessions.set(session.id, session);
    assert.equal(runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0).started, true);
    const oldState = runtime.helpers.getActive();
    oldState.busy = true;
    runtime.helpers.cancelFidelityBaselineWarmup(runtime.pdfium, session, 'test-cancel', false);
    assert.equal(
      runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0).reason,
      'queued-after-cancelled',
    );
    oldState.busy = false;
    runtime.helpers.finalizeFidelityBaselineWarmup(runtime.pdfium, oldState, oldState.cancelReason);
    session.committedSnapshotBytes = new Uint8Array(1024);
    assert.equal(runtime.runTimers(0), 2);
    assert.equal(runtime.helpers.getActive(), null);
    assert.equal(session.fidelityBaselineWarmup, null);
  });

  await t.test('OPEN_SESSION pauses the active builder until request completion', () => {
    const runtime = createRuntime(helperSource);
    const session = runtime.createSession('open-pause');
    runtime.engineSessions.set(session.id, session);
    assert.equal(runtime.helpers.startFidelityBaselineWarmup(runtime.pdfium, session, 0).started, true);
    const state = runtime.helpers.getActive();
    const arrival = runtime.helpers.noteFidelityBaselineRequestArrival({
      type: EngineRequestType.OPEN_SESSION,
    });
    assert.equal(arrival.session, undefined);
    assert.equal(state.paused, true);
    assert.equal(runtime.runTimers(0), 1);
    assert.equal(runtime.renderCount, 0);
    assert.equal(state.nextTileIndex, 0);
    runtime.helpers.finishFidelityBaselineRequestArrival(runtime.pdfium, arrival);
    assert.equal(state.paused, false);
    assert.ok(state.timer, 'Completing OPEN_SESSION should schedule the paused builder.');
  });

  await t.test('a gross cached pixel mismatch is unsafe without a cold retry', async () => {
    const runtime = createRuntime(helperSource, { dimensions: { width: 2, height: 1 } });
    const session = runtime.createSession('mismatch');
    runtime.engineSessions.set(session.id, session);
    await createCompleteCache(runtime, session, new Uint8Array(8).fill(1));
    // Every pixel changes strongly (delta 199): far beyond re-serialization
    // noise, so the tolerance still rejects it and the cached path does not
    // fall back to a cold comparison.
    runtime.setRenderedBytes(new Uint8Array(8).fill(200));
    const result = await runtime.helpers.compareProbePages(
      runtime.pdfium,
      11,
      12,
      0,
      session,
      session.committedSnapshotBytes,
    );
    assert.equal(result.safe, false);
    assert.equal(result.width, 2);
    assert.equal(result.height, 1);
    assert.equal(runtime.coldCalls, 0);
    assert.equal(session.renderCacheReleased, true, 'cached comparisons evict idle display decoder caches');
  });

  await t.test('corrupt cached data discards the cache and performs one cold comparison', async () => {
    const runtime = createRuntime(helperSource, { dimensions: { width: 2, height: 1 } });
    const session = runtime.createSession('corrupt');
    runtime.engineSessions.set(session.id, session);
    await createCompleteCache(runtime, session, new Uint8Array(8).fill(1));
    const validCache = session.fidelityBaselineCache;
    session.fidelityBaselineCache = Object.freeze({
      ...validCache,
      tiles: Object.freeze([Object.freeze({
        ...validCache.tiles[0],
        compressedChunks: Object.freeze([Uint8Array.of(0xff, 0, 0xff, 0x13, 0x37)]),
      })]),
    });
    const coldResult = { safe: true, width: 2, height: 1, comparedPixels: 2, cold: true };
    runtime.setColdHandler(() => coldResult);
    const result = await runtime.helpers.compareProbePages(
      runtime.pdfium,
      11,
      12,
      0,
      session,
      session.committedSnapshotBytes,
    );
    assert.equal(result, coldResult);
    assert.equal(runtime.coldCalls, 1);
    assert.equal(session.renderCacheReleased, true, 'cold fallback does not retain display decoder caches');
    assert.equal(session.fidelityBaselineCache, null);
  });
});
