import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { turns } from '../../support/turns.mjs';

// The lead-in of a text commit or a style change before the kernel (text-commit-lead-in-render,
// style-change-first-picture-slow): the pre-edit checkpoint must not wait behind a speculative drag raster, and
// a text commit with nothing queued ahead posts it before React renders the optimistic edit.

function success(request, result = {}, revision = request.revision) {
  return {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: request.requestId, type: request.type, ok: true,
    sessionId: request.sessionId || result.sessionId || null, revision, transactionId: request.transactionId,
    result, error: null,
  };
}

async function preparingSession() {
  const calls = [];
  let releasePreparation;
  const session = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) {
      calls.push(request);
      if (request.type === EngineRequestType.OPEN_SESSION) {
        return success(request, { sessionId: 'lead-in-session', revision: 0, pageEpochs: { 'page-1': 0 } }, 0);
      }
      if (request.type === EngineRequestType.RENDER_DRAG_COMPOSITION) {
        return new Promise(resolve => {
          releasePreparation = () => resolve(success(request, {
            previewKind: 'outline', reason: 'cancelled', revision: 0, pageIndex: 0, pageEpoch: 0,
          }, 0));
        });
      }
      if (request.type === EngineRequestType.CANCEL_RENDER) {
        releasePreparation?.();
        return success(request, { cancelled: true, jobId: request.payload.jobId }, 0);
      }
      if (request.type === EngineRequestType.CHECKPOINT) {
        return success(request, { bytes: new Uint8Array([1, 2, 3]), revision: 0 }, 0);
      }
      throw new Error(`Unexpected ${request.type}`);
    },
  } });
  await session.open(new Uint8Array([1]));
  const pending = session.renderDragComposition({ jobId: 'prewarm-1', pageIndex: 0, pageEpoch: 0 });
  await Promise.resolve();
  assert.equal(calls.at(-1)?.type, EngineRequestType.RENDER_DRAG_COMPOSITION);
  return { session, calls, pending, release: () => releasePreparation?.() };
}

test('the pre-edit checkpoint of an edit cancels the speculative drag preparation', async () => {
  const { session, calls, pending } = await preparingSession();
  const settled = pending.then(() => 'prepared', error => error?.name || 'error');
  const checkpoint = await session.checkpoint({ retainAsResource: true });
  let outcome = 'still running';
  void settled.then(result => { outcome = result; });
  await turns();
  assert.equal(outcome, 'AbortError');
  assert.deepEqual([...checkpoint.bytes], [1, 2, 3]);
  const types = calls.map(request => request.type);
  assert.ok(types.includes(EngineRequestType.CANCEL_RENDER));
  assert.ok(types.indexOf(EngineRequestType.CANCEL_RENDER) < types.indexOf(EngineRequestType.CHECKPOINT));
});

test('a plain checkpoint (no edit follows) leaves the drag preparation running', async () => {
  const { session, calls, pending, release } = await preparingSession();
  const checkpoint = session.checkpoint();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.some(request => request.type === EngineRequestType.CANCEL_RENDER), false);
  release();
  const prepared = await pending;
  assert.equal(prepared.previewKind, 'outline');
  await checkpoint;
});

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = source.indexOf('function queuedAfterRejectedEditError(');
const end = source.indexOf('function isLatestLiveEditCommit(', start);
let nextCommitId = 0;
const enqueue = new Function('persistLiveUiBaseline', 'requestAnimationFrame', 'uid', 'refreshableBindingError', 'noteFailedChange',
  `${source.slice(start, end)}; return enqueueLiveNativeCommit;`)(
  async () => {}, callback => setTimeout(callback, 0), () => `lead-in-${++nextCommitId}`, () => false, () => {});

test('startNow begins the commit inside the call; the default starts it in a microtask', async () => {
  const order = [];
  const runtime = { pendingCommits: new Set() };
  const now = enqueue(runtime, async () => { order.push('now'); return 'now'; }, null, { startNow: true });
  order.push('after-now');
  assert.deepEqual(order, ['now', 'after-now']);
  assert.equal(runtime.nativeCommitTail, now);
  assert.equal(runtime.pendingCommits.has(now), true);
  assert.equal(await now, 'now');
  const later = enqueue(runtime, async () => { order.push('later'); return 'later'; });
  order.push('after-later');
  assert.equal(await later, 'later');
  assert.deepEqual(order, ['now', 'after-now', 'after-later', 'later']);
  assert.equal(runtime.nativeCommitTail, null);
});

test('startNow still waits for a commit queued ahead', async () => {
  const order = [];
  const runtime = { pendingCommits: new Set() };
  let finishFirst;
  const first = enqueue(runtime, () => new Promise(resolve => { finishFirst = () => { order.push('first'); resolve(1); }; }),
    null, { startNow: true });
  const second = enqueue(runtime, async () => { order.push('second'); return 2; }, null, { startNow: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, []);
  finishFirst();
  assert.deepEqual([await first, await second], [1, 2]);
  assert.deepEqual(order, ['first', 'second']);
});

test('a synchronous failure under startNow rejects and frees the queue', async () => {
  const runtime = { pendingCommits: new Set() };
  await assert.rejects(enqueue(runtime, () => { throw new Error('bind failed'); }, null, { startNow: true }), /bind failed/);
  assert.equal(runtime.nativeCommitTail, null);
  assert.equal(runtime.pendingCommits.size, 0);
});
