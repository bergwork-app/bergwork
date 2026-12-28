import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { EngineRequestType } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { until } from '../../support/turns.mjs';

// The idle fidelity warm-up keeps the next edit's commit free of the
// multi-second content-regeneration probe. It must (1) run again for every
// committed revision of a page, (2) pause between probe phases instead of
// aborting and restarting, (3) let a transaction finish a paused probe
// instead of starting another one, (4) close a probe that went stale, and
// (5) keep speculative warm-ups out of the gap between a checkpoint and its
// commit.

const workerSource = (await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8'))
  .replace(/\r\n/g, '\n');

function warmupSource() {
  const start = workerSource.indexOf('const CONTENT_PROBE_WARMUP_DELAY_MS');
  const end = workerSource.indexOf('\nfunction startFidelityBaselineWarmup(', start);
  assert.ok(start >= 0 && end > start, 'Could not locate the content-probe warm-up.');
  return workerSource.slice(start, end)
    // Keep the test fast; the scheduling logic is unchanged.
    .replace('CONTENT_PROBE_WARMUP_DELAY_MS = 1500', 'CONTENT_PROBE_WARMUP_DELAY_MS = 5')
    .replace('CONTENT_PROBE_WARMUP_QUIET_MS = 1000', 'CONTENT_PROBE_WARMUP_QUIET_MS = 200')
    .replace('CONTENT_PROBE_WARMUP_POLL_MS = 150', 'CONTENT_PROBE_WARMUP_POLL_MS = 5');
}

function createRuntime() {
  const phaseLog = [];
  const env = { busy: false, onPhase: null, closed: 0, baselineStarts: [] };
  const session = {
    id: 'warm-session',
    revision: 0,
    tainted: false,
    documentHandle: 1,
    pending: 0,
    tail: Promise.resolve(),
    limits: { maxQueueDepth: 64 },
    contentGenerationSafety: new Map(),
    sourceTransparentPages: new Set([0, 1]),
    committedSnapshotBytes: new Uint8Array([1]),
  };
  const engineSessions = new Map([[session.id, session]]);
  const enqueueSessionOperation = (target, operation) => {
    target.pending += 1;
    const run = target.tail.then(operation, operation);
    target.tail = run.then(() => undefined, () => undefined);
    return run.finally(() => { target.pending -= 1; });
  };
  // Five phases like the real probe; the verdict is written at the end.
  async function* probePageContentRegenerationPhases(_pdfium, target, item) {
    const run = { revision: target.revision, page: item.pageIndex };
    try {
      for (let phase = 0; phase < 5; phase += 1) {
        phaseLog.push(`${run.revision}:${run.page}:${phase}`);
        await env.onPhase?.(phase);
        if (phase < 4) yield;
      }
      const result = { safe: true, pageIndex: item.pageIndex };
      target.contentGenerationSafety.set(`${item.pageIndex}:safe-top-level`, result);
      if (item.command?.type === 'object.transform') {
        target.contentGenerationSafety.set(`${item.pageIndex}:safe-top-level-transform`, result);
      }
      return result;
    } finally {
      env.closed += 1;
    }
  }
  const load = new Function(
    'engineSessions', 'CONTENT_REGENERATION_PROBE_LIMITS', 'fidelityBaselineWorkerIdle', 'activeFidelityBaselineWarmup',
    'enqueueSessionOperation', 'pageRewriteProbeSentinel', 'probePageContentRegenerationPhases', 'recentWorkerRequests',
    'EngineRequestType', 'startFidelityBaselineWarmup',
    `let lastWorkerRequestFinishedAt = 0;
    ${warmupSource()}
    return {
      scheduleContentProbeWarmup, finishPausedContentProbeWarmup, noteContentProbeCommitHold,
      foregroundFinished: () => { lastWorkerRequestFinishedAt = performance.now(); },
      blockOrdinaryQuietPeriod: () => { lastWorkerRequestFinishedAt = performance.now() + 60_000; },
      active: () => activeContentProbeWarmup,
    };`,
  );
  const api = load(
    engineSessions,
    { maxDocumentBytes: 64 * 1024 * 1024 },
    () => !env.busy,
    null,
    enqueueSessionOperation,
    () => ({ probeObjectIndexes: [0], probeOriginalBounds: { left: 0, right: 1, bottom: 0, top: 1 } }),
    probePageContentRegenerationPhases,
    [],
    EngineRequestType,
    (...args) => env.baselineStarts.push(args),
  );
  const pdfium = { FPDF_LoadPage: () => 7, FPDF_ClosePage() {} };
  return { api, env, phaseLog, pdfium, session, enqueueSessionOperation };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a foreground request pauses the warm-up between phases without repeating any phase', async () => {
  const { api, env, phaseLog, pdfium, session } = createRuntime();
  env.onPhase = async phase => {
    if (phase !== 2) return;
    // A request arrives while phase 2 runs and keeps the worker busy a while.
    env.busy = true;
    setTimeout(() => { env.busy = false; api.foregroundFinished(); }, 60);
  };
  api.scheduleContentProbeWarmup(pdfium, session, 0);
  await until(() => session.contentGenerationSafety.has('0:safe-top-level'), 'the warm verdict');
  assert.deepEqual(phaseLog, ['0:0:0', '0:0:1', '0:0:2', '0:0:3', '0:0:4']);
  await until(() => api.active() === null, 'the warm-up to finish');
  assert.equal(env.closed, 1);
});

test('opening-page warm-up runs eagerly and starts the baseline builder only after its verdict', async () => {
  const { api, env, phaseLog, pdfium, session } = createRuntime();
  session.warmFidelityBaselineEnabled = true;
  // Progressive inspection/render responses keep advancing the normal quiet
  // clock while the opening page is prepared. Eager coverage must keep using
  // the gaps between them instead of waiting for a quiet period after phase 1.
  // Keep the normal quiet clock blocked far beyond this test's timeout. An
  // eager warm-up must still resume; this asserts scheduling semantics without
  // a wall-clock budget that flakes when the full unit suite runs in parallel.
  env.onPhase = async () => api.blockOrdinaryQuietPeriod();
  api.scheduleContentProbeWarmup(pdfium, session, 0, { eager: true, warmBaselineAfter: true });
  await until(() => session.contentGenerationSafety.has('0:safe-top-level'), 'the eager page verdict');
  assert.deepEqual(phaseLog, ['0:0:0', '0:0:1', '0:0:2', '0:0:3', '0:0:4']);
  assert.ok(session.contentGenerationSafety.has('0:safe-top-level-transform'));
  await until(() => env.baselineStarts.length === 1, 'the deferred baseline warm-up');
  assert.equal(env.baselineStarts[0][1], session);
  assert.equal(env.baselineStarts[0][2], 0);
});

test('every committed revision of a page earns a fresh warm-up', async () => {
  const { api, phaseLog, pdfium, session } = createRuntime();
  api.scheduleContentProbeWarmup(pdfium, session, 0);
  await until(() => session.contentGenerationSafety.has('0:safe-top-level'), 'the first verdict');
  await until(() => api.active() === null, 'the first warm-up to finish');
  // A commit invalidates the verdict and replaces the committed snapshot.
  session.revision = 1;
  session.committedSnapshotBytes = new Uint8Array([2]);
  session.contentGenerationSafety.clear();
  api.scheduleContentProbeWarmup(pdfium, session, 0);
  await until(() => session.contentGenerationSafety.has('0:safe-top-level'), 'the re-armed verdict');
  assert.deepEqual(phaseLog.filter(entry => entry.startsWith('1:0:')), ['1:0:0', '1:0:1', '1:0:2', '1:0:3', '1:0:4']);
});

test('a transaction finishes a paused warm-up of its page instead of probing again', async () => {
  const { api, env, phaseLog, pdfium, session, enqueueSessionOperation } = createRuntime();
  env.onPhase = async phase => { if (phase === 1) env.busy = true; };
  api.scheduleContentProbeWarmup(pdfium, session, 0);
  await until(() => phaseLog.length === 2 && api.active() && !api.active().busy, 'the warm-up to pause');
  await wait(30);
  assert.equal(phaseLog.length, 2, 'a paused warm-up does not advance while the worker is busy');
  assert.equal(await enqueueSessionOperation(session, () => api.finishPausedContentProbeWarmup(session, 1)), false,
    'a warm-up of another page is left alone');
  assert.equal(await enqueueSessionOperation(session, () => api.finishPausedContentProbeWarmup(session, 0)), true);
  assert.deepEqual(phaseLog, ['0:0:0', '0:0:1', '0:0:2', '0:0:3', '0:0:4']);
  assert.ok(session.contentGenerationSafety.has('0:safe-top-level'));
  env.busy = false;
  await until(() => api.active() === null, 'the joined warm-up to be disposed');
  assert.equal(phaseLog.length, 5);
  assert.equal(env.closed, 1);
});

test('a paused warm-up of an older revision is closed without a verdict', async () => {
  const { api, env, phaseLog, pdfium, session } = createRuntime();
  env.onPhase = async phase => { if (phase === 1) env.busy = true; };
  api.scheduleContentProbeWarmup(pdfium, session, 0);
  await until(() => phaseLog.length === 2 && api.active() && !api.active().busy, 'the warm-up to pause');
  session.revision = 1;
  session.committedSnapshotBytes = new Uint8Array([3]);
  env.busy = false;
  await until(() => api.active() === null, 'the stale warm-up to be disposed');
  assert.equal(env.closed, 1, 'the probe documents of the stale warm-up are closed');
  assert.equal(phaseLog.length, 2);
  assert.equal(session.contentGenerationSafety.has('0:safe-top-level'), false);
  assert.equal(await api.finishPausedContentProbeWarmup(session, 0), false);
});

test('between a checkpoint and its commit only the edited page keeps warming up', async () => {
  const { api, phaseLog, pdfium, session } = createRuntime();
  api.noteContentProbeCommitHold(session, EngineRequestType.CHECKPOINT);
  api.scheduleContentProbeWarmup(pdfium, session, 1);
  await wait(80);
  assert.deepEqual(phaseLog, [], 'a merely rendered page waits for the commit');
  api.scheduleContentProbeWarmup(pdfium, session, 0, { edited: true });
  await until(() => session.contentGenerationSafety.has('0:safe-top-level'), 'the edited page verdict');
  assert.ok(phaseLog.every(entry => entry.startsWith('0:0:')));
  api.noteContentProbeCommitHold(session, EngineRequestType.APPLY_TRANSACTION);
  await until(() => session.contentGenerationSafety.has('1:safe-top-level'), 'the rendered page verdict');
  assert.deepEqual(phaseLog.filter(entry => entry.startsWith('0:1:')), ['0:1:0', '0:1:1', '0:1:2', '0:1:3', '0:1:4']);
});

test('a page whose last regeneration was slow is not warmed at idle', async () => {
  const { api, phaseLog, pdfium, session } = createRuntime();
  session.pageIds = ['slow-page', 'quick-page'];
  session.pageRegenerationMs = new Map([['slow-page', 7_500], ['quick-page', 40]]);
  api.scheduleContentProbeWarmup(pdfium, session, 0, { edited: true });
  api.scheduleContentProbeWarmup(pdfium, session, 1, { edited: true });
  await until(() => session.contentGenerationSafety.has('1:safe-top-level'), 'the quick page verdict');
  await until(() => api.active() === null, 'the warm-up to finish');
  assert.ok(!phaseLog.some(entry => entry.endsWith(':0:0')), 'no probe phase ran for the slow page');
  assert.ok(!session.contentGenerationSafety.has('0:safe-top-level'));
});
