import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineErrorCode,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import {
  EngineSessionState,
  PdfEngineSessionOrchestrator,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import {
  CommandType,
  createPdfCommand,
  createPdfTransaction,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';

function success(request, result = {}, revision = request.revision) {
  return {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION,
    requestId: request.requestId,
    type: request.type,
    ok: true,
    sessionId: request.sessionId || result.sessionId || null,
    revision,
    transactionId: request.transactionId,
    result,
    error: null,
  };
}

function transaction(sessionId, transactionId, baseRevision) {
  return createPdfTransaction({
    transactionId,
    sessionId,
    baseRevision,
    createdAt: 1,
    commands: [
      createPdfCommand({
        commandId: `${transactionId}-command`,
        type: CommandType.OBJECT_TRANSFORM,
        targetId: 'page-1:object-1',
        payload: { matrix: [1, 0, 0, 1, 10, 20] },
      }),
    ],
  });
}

test('checkpoint sessions preserve their initial revision in the transport contract', async () => {
  const calls = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        calls.push(request);
        if (request.type === 'openSession') {
          return success(request, { sessionId: 'restored-session', revision: 17 }, 17);
        }
        if (request.type === 'closeSession') return success(request, {}, request.revision);
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  const opened = await session.open(new Uint8Array([1]), {
    initialRevision: 17,
    restoredCheckpoint: true,
  });
  assert.equal(calls[0].payload.initialRevision, 17);
  assert.equal(calls[0].payload.restoredCheckpoint, true);
  assert.equal(opened.revision, 17);
  assert.equal(session.revision, 17);
  await session.close();
});

test('session opens once and serializes idempotent transactions by revision', async () => {
  const calls = [];
  let inWrite = false;
  const transport = {
    async request(request) {
      calls.push(request);
      if (request.type === 'openSession') {
        return success(request, { sessionId: 'session-1', revision: 0, pageEpochs: { 'page-1': 0 } }, 0);
      }
      if (request.type === 'applyTransaction') {
        assert.equal(inWrite, false);
        inWrite = true;
        await new Promise(resolve => setTimeout(resolve, 5));
        inWrite = false;
        return success(
          request,
          {
            committedRevision: request.revision + 1,
            pageEpochs: { 'page-1': request.revision + 1 },
            dirtyPages: ['page-1'],
            effectDigest: `effect-${request.transactionId}`,
          },
          request.revision + 1,
        );
      }
      if (request.type === 'closeSession') return success(request, {}, request.revision);
      throw new Error(`Unexpected ${request.type}`);
    },
  };
  const session = new PdfEngineSessionOrchestrator({ transport });
  await session.open(new Uint8Array([1, 2, 3]));
  const first = transaction('session-1', 'tx-1', 0);
  const [left, right] = await Promise.all([
    session.applyTransaction(first),
    session.applyTransaction(first),
  ]);
  assert.equal(left.committedRevision, 1);
  assert.strictEqual(left, right);
  assert.equal(calls.filter(call => call.type === 'applyTransaction').length, 1);
  assert.equal(session.revision, 1);
  assert.equal(session.pageEpoch('page-1'), 1);
  await session.close();
  assert.equal(session.state, EngineSessionState.CLOSED);
});

// Resttrend (2026-11-26): the session kept the last 512 settled transactions for retry coalescing, each with its
// result (the committed effects with the moved object's fresh descriptor), so every edit and Undo kept one more
// descriptor alive for 512 steps (heap guard, move+Undo: +2 descriptors per pair). Coalescing needs the requests
// in flight and a short window after them; older settled transactions are let go.
test('settled transactions are kept only for a short retry window, writes in flight always', async () => {
  let applies = 0;
  const transport = {
    async request(request) {
      if (request.type === 'openSession') {
        return success(request, { sessionId: 'session-window', revision: 0, pageEpochs: { 'page-1': 0 } }, 0);
      }
      if (request.type === 'applyTransaction') {
        applies += 1;
        await new Promise(resolve => setTimeout(resolve, 1));
        return success(request, {
          committedRevision: request.revision + 1,
          pageEpochs: { 'page-1': request.revision + 1 },
          dirtyPages: ['page-1'],
          effectDigest: `effect-${request.transactionId}`,
        }, request.revision + 1);
      }
      if (request.type === 'closeSession') return success(request, {}, request.revision);
      throw new Error(`Unexpected ${request.type}`);
    },
  };
  const session = new PdfEngineSessionOrchestrator({ transport });
  await session.open(new Uint8Array([1]));
  // More writes in flight than the window: every one of them still coalesces with its retry.
  const queued = Array.from({ length: 24 }, (_, index) => transaction('session-window', `tx-${index}`, index));
  const first = queued.map(item => session.applyTransaction(item));
  const retried = queued.map(item => session.applyTransaction(item));
  const results = await Promise.all(first);
  const retriedResults = await Promise.all(retried);
  assert.equal(applies, 24);
  for (const [index, result] of results.entries()) assert.strictEqual(retriedResults[index], result);
  for (let index = 24; index < 40; index += 1) {
    await session.applyTransaction(transaction('session-window', `tx-${index}`, index));
  }
  assert.equal(applies, 40);
  // The newest settled transaction still coalesces: no second write.
  const newest = transaction('session-window', 'tx-39', 39);
  assert.equal((await session.applyTransaction(newest)).committedRevision, 40);
  assert.equal(applies, 40);
  // An old one is no longer held: its retry is a new write and the worker sees the stale base revision.
  await assert.rejects(session.applyTransaction(queued[0]), error => error.code === EngineErrorCode.REVISION_CONFLICT);
  assert.equal(applies, 40);
  await session.close();
});

test('revision conflict is rejected before worker mutation', async () => {
  let applies = 0;
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === 'openSession') {
          return success(request, { sessionId: 'session-1', revision: 2 }, 2);
        }
        if (request.type === 'applyTransaction') applies += 1;
        return success(request, {}, request.revision);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  await assert.rejects(
    session.applyTransaction(transaction('session-1', 'tx-stale', 1)),
    error => error.code === EngineErrorCode.REVISION_CONFLICT,
  );
  assert.equal(applies, 0);
});

for (const close of [false, true]) test('unknown transaction result blocks later writes' +
  (close ? ' even when the caller immediately closes' : ''), async () => {
  const sent = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === 'openSession') {
          return success(request, { sessionId: 'session-1', revision: 0 }, 0);
        }
        if (request.type === EngineRequestType.CLOSE_SESSION) return success(request);
        sent.push(request.transactionId);
        return {
          ...success(request),
          ok: false,
          result: null,
          error: {
            code: EngineErrorCode.TRANSACTION_UNKNOWN,
            message: 'Mutation outcome is unknown.',
          },
        };
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const first = session.applyTransaction(transaction('session-1', 'tx-1', 0));
  const queued = session.applyTransaction(transaction('session-1', 'tx-queued', 0));
  await Promise.all([
    close && first.catch(() => session.close()),
    assert.rejects(first, error => error.code === EngineErrorCode.TRANSACTION_UNKNOWN),
    assert.rejects(queued, error => error.code === EngineErrorCode.SESSION_TAINTED),
  ]);
  assert.deepEqual(sent, ['tx-1']);
  if (close) {
    assert.equal(session.state, EngineSessionState.CLOSED);
    return;
  }
  assert.equal(session.state, EngineSessionState.TAINTED);
  assert.throws(
    () => session.applyTransaction(transaction('session-1', 'tx-2', 0)),
    /tainted/,
  );
});

test('ordinary close drains the write accepted just before it', async () => {
  const sent = [];
  const session = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) {
      sent.push(request.type);
      if (request.type === EngineRequestType.OPEN_SESSION) return success(request, { sessionId: 's', revision: 0 }, 0);
      return success(request, {}, 1);
    },
  } });
  await session.open(new Uint8Array([1]));
  const write = session.applyTransaction(transaction('s', 'tx', 0));
  const closing = session.close();
  assert.throws(() => session.applyTransaction(transaction('s', 'other', 0)), /closing/);
  assert.equal((await write).committedRevision, 1);
  await closing;
  assert.deepEqual(sent, [EngineRequestType.OPEN_SESSION, EngineRequestType.APPLY_TRANSACTION, EngineRequestType.CLOSE_SESSION]);
});

test('drag preview restore failure taints the engine immediately', async () => {
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'session-drag', revision: 0 }, 0);
        }
        if (request.type === EngineRequestType.RENDER_DRAG_COMPOSITION) {
          return { ...success(request), ok: false, result: null,
            error: { code: EngineErrorCode.SESSION_TAINTED,
              message: 'Drag composition could not restore native object state.' } };
        }
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  await assert.rejects(session.renderDragComposition({ pageIndex: 0, pageEpoch: 0, jobId: 'taint' }),
    error => error.code === EngineErrorCode.SESSION_TAINTED);
  assert.equal(session.state, EngineSessionState.TAINTED);
  assert.throws(() => session.applyTransaction(transaction('session-drag', 'after-taint', 0)), /tainted/);
});

test('content-addressed resources are transferred without advancing revision', async () => {
  const calls = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request, transfer = []) {
        calls.push({ request, transfer });
        if (request.type === 'openSession') {
          return success(request, { sessionId: 'session-resource', revision: 0 }, 0);
        }
        if (request.type === 'putResource') {
          return success(request, {
            hash: request.payload.hash,
            byteLength: request.payload.bytes.byteLength,
          }, 0);
        }
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const bytes = new Uint8Array([255, 0, 0, 255]);
  const result = await session.putResource({
    hash: 'a'.repeat(64),
    kind: 'rgba8',
    width: 1,
    height: 1,
    bytes,
  });
  assert.equal(result.byteLength, 4);
  assert.equal(session.revision, 0);
  assert.equal(calls.at(-1).transfer.length, 1);
  assert.deepEqual(bytes, new Uint8Array([255, 0, 0, 255]));
});


test('image preview waits for prior writes and keeps the committed revision', async () => {
  const calls = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request, transfer = []) {
        calls.push({ request, transfer });
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, {
            sessionId: 'preview-session',
            revision: 0,
            pageEpochs: { 'page-1': 0 },
          }, 0);
        }
        if (request.type === EngineRequestType.APPLY_TRANSACTION) {
          await new Promise(resolve => setTimeout(resolve, 5));
          return success(request, {
            committedRevision: 1,
            pageEpochs: { 'page-1': 1 },
            dirtyPages: ['page-1'],
          }, 1);
        }
        if (request.type === EngineRequestType.RENDER_IMAGE_PREVIEW) {
          assert.equal(request.revision, 1);
          assert.deepEqual(request.payload, { stableId: 'image-stable', maxEdge: 256 });
          return success(request, {
            stableId: 'image-stable',
            pageId: 'page-1',
            pageIndex: 0,
            pageEpoch: 1,
            revision: 1,
            objectId: 'p0:o2',
            objectIndex: 2,
            width: 1,
            height: 1,
            stride: 4,
            format: 'RGBA',
            coordinateSpace: 'image-local-unit-square',
            pixels: new Uint8Array([255, 0, 0, 128]),
          }, 1);
        }
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const committed = session.applyTransaction(transaction('preview-session', 'preview-tx', 0));
  const preview = session.renderImagePreview({ stableId: 'image-stable', maxEdge: 256 });
  await committed;
  const rendered = await preview;
  assert.equal(rendered.revision, 1);
  assert.equal(rendered.pageEpoch, 1);
  assert.equal(rendered.coordinateSpace, 'image-local-unit-square');
  assert.deepEqual(
    calls.slice(1).map(call => call.request.type),
    [EngineRequestType.APPLY_TRANSACTION, EngineRequestType.RENDER_IMAGE_PREVIEW],
  );
  assert.equal(session.revision, 1, 'read-only preview must not advance revision');
});

test('image preview rejects output sizes above the one-mebibyte contract locally', async () => {
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'preview-limit-session', revision: 0 }, 0);
        }
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  await assert.rejects(
    session.renderImagePreview({ stableId: 'image-stable', maxEdge: 4097 }),
    error => error.code === EngineErrorCode.RESOURCE_LIMIT,
  );
});

test('page inspection forwards bounded progressive cursor options without changing revision', async () => {
  const calls = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        calls.push(request);
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'progressive-session', revision: 4 }, 4);
        }
        if (request.type === EngineRequestType.INSPECT_PAGE) {
          return success(request, { objects: [], inspectionBatch: { nextCursor: 3000 } }, 4);
        }
        return success(request, {}, request.revision);
      },
    },
  });
  await session.open(new Uint8Array([1]), { initialRevision: 4, restoredCheckpoint: true });
  await session.inspectPage({
    pageId: 'page-1',
    pageIndex: 0,
    objectCursor: 2000,
    objectBatchSize: 1000,
  });
  const inspect = calls.find(request => request.type === EngineRequestType.INSPECT_PAGE);
  assert.deepEqual(inspect.payload, {
    pageId: 'page-1', pageIndex: 0, objectCursor: 2000, objectBatchSize: 1000,
  });
  assert.equal(inspect.revision, 4);
  assert.equal(session.revision, 4);
});

test('text-frame reflow preview cooperatively cancels its unique render job', async () => {
  const calls = [];
  let releasePreview;
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        calls.push(request);
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'reflow-cancel', revision: 0, pageEpochs: { 'page-1': 0 } }, 0);
        }
        if (request.type === EngineRequestType.CANCEL_RENDER) {
          return success(request, { cancelled: true, jobId: request.payload.jobId }, 0);
        }
        if (request.type === EngineRequestType.RENDER_TEXT_FRAME_REFLOW_PREVIEW) {
          return new Promise(resolve => { releasePreview = () => resolve(success(request, {
            stableId: 'frame-1', pageIndex: 0, pageEpoch: 0, revision: 0,
            previewKind: 'raster', format: 'RGBA', rotation: 0, scale: 1, rasterScale: 1,
            coordinateSpace: 'page-display-aabb', bounds: { x: 1, y: 2, width: 1, height: 1 },
            width: 1, height: 1, stride: 4,
            foregroundPixels: new Uint8Array(4), backgroundPixels: new Uint8Array(4),
            hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
            proposedFrame: { frameWidth: 40, frameHeight: 20,
              placement: { x: 10, y: 12, width: 40, height: 20 } },
          }, 0)); });
        }
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const controller = new AbortController();
  const requestedAt = Date.now();
  const pending = session.renderTextFrameReflowPreview({
    stableId: 'frame-1', pageIndex: 0, pageEpoch: 0, width: 40, height: 20,
    placement: { x: 10, y: 12, width: 40, height: 20 }, signal: controller.signal,
  });
  await Promise.resolve();
  controller.abort();
  await Promise.resolve();
  const render = calls.find(call => call.type === EngineRequestType.RENDER_TEXT_FRAME_REFLOW_PREVIEW);
  const cancel = calls.find(call => call.type === EngineRequestType.CANCEL_RENDER);
  assert.ok(render?.payload.jobId.startsWith('text-reflow:'));
  assert.equal(cancel?.payload.jobId, render.payload.jobId);
  assert.ok(render.payload.deadlineAt > requestedAt);
  releasePreview();
  await assert.rejects(pending, error => error?.name === 'AbortError');
});

test('worker post-mutation taint response blocks the client on the first failure', async () => {
  let applies = 0;
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === 'openSession') {
          return success(request, { sessionId: 'session-tainted-first', revision: 0 }, 0);
        }
        if (request.type === 'applyTransaction') {
          applies += 1;
          return {
            ...success(request),
            ok: false,
            result: null,
            error: {
              code: EngineErrorCode.SESSION_TAINTED,
              message: 'A PDF mutation failed after native state changed.',
              details: {
                originalCode: 'page-unavailable',
                originalMessage: 'Could not load page 1.',
              },
            },
          };
        }
        throw new Error(`Unexpected ${request.type}`);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  await assert.rejects(
    session.applyTransaction(transaction('session-tainted-first', 'tx-first-failure', 0)),
    error => error.code === EngineErrorCode.SESSION_TAINTED &&
      typeof error.details?.originalCode === 'string' &&
      error.details.originalCode === 'page-unavailable' &&
      error.details?.originalMessage === 'Could not load page 1.',
  );
  assert.equal(session.state, EngineSessionState.TAINTED);
  assert.throws(
    () => session.applyTransaction(transaction('session-tainted-first', 'tx-blocked', 0)),
    error => error.code === EngineErrorCode.SESSION_TAINTED,
  );
  assert.equal(applies, 1, 'the blocked successor must not reach the worker');
});

test('annotation preview preserves identity and revision without creating history', async () => {
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'annotation-preview-session', revision: 0 }, 0);
        }
        assert.equal(request.type, EngineRequestType.RENDER_ANNOTATION_PREVIEW);
        assert.deepEqual(request.payload, {
          stableId: 'annotation-stable', pageIndex: 0, pageEpoch: 3,
          annotationIndex: 1, annotationObjectNumber: 42, maxEdge: 256,
        });
        return success(request, {
          stableId: 'annotation-stable', pageIndex: 0, pageEpoch: 3, revision: 0,
          width: 2, height: 1, stride: 8, format: 'RGBA',
          coordinateSpace: 'annotation-display-aabb', pixels: new Uint8Array(8),
        }, 0);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const rendered = await session.renderAnnotationPreview({
    stableId: 'annotation-stable', pageIndex: 0, pageEpoch: 3,
    annotationIndex: 1, annotationObjectNumber: 42, maxEdge: 256,
  });
  assert.equal(rendered.pageEpoch, 3);
  assert.equal(rendered.coordinateSpace, 'annotation-display-aabb');
  assert.equal(session.revision, 0);
});

test('text-frame drag preview binds both rasters to one revision, epoch, rotation and visibility request', async () => {
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'text-frame-preview-session', revision: 0, pageEpochs: { 'page-1': 2 } }, 0);
        }
        assert.equal(request.type, EngineRequestType.RENDER_TEXT_FRAME_DRAG_PREVIEW);
        assert.deepEqual(request.payload, {
          stableId: 'frame-stable', pageIndex: 0, pageEpoch: 2, rotation: 1, scale: 1.5, maxEdge: 1024, linkOutlines: true,
          hiddenNativeStableIds: ['hidden-path'], hiddenAnnotationObjectNumbers: [42],
        });
        return success(request, {
          stableId: 'frame-stable', pageIndex: 0, pageEpoch: 2, revision: 0, rotation: 1, scale: 1.5,
          hiddenNativeStableIds: ['hidden-path'], hiddenAnnotationObjectNumbers: [42],
          bounds: { x: 10, y: 20, width: 30, height: 40 }, width: 45, height: 60, stride: 180, rasterScale: 1.5,
          previewKind: 'raster', format: 'RGBA', coordinateSpace: 'page-display-aabb',
          foregroundPixels: new Uint8Array(45 * 60 * 4), backgroundPixels: new Uint8Array(45 * 60 * 4),
        }, 0);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const rendered = await session.renderTextFrameDragPreview({
    stableId: 'frame-stable', pageIndex: 0, pageEpoch: 2, rotation: 1, scale: 1.5, maxEdge: 1024, linkOutlines: true,
    hiddenNativeStableIds: ['hidden-path'], hiddenAnnotationObjectNumbers: [42],
  });
  assert.equal(rendered.coordinateSpace, 'page-display-aabb');
  assert.equal(rendered.foregroundPixels.byteLength, rendered.backgroundPixels.byteLength);
  assert.equal(session.revision, 0);
});

test('text-frame drag preview admits only the exact backdrop-dependent outline fallback', async () => {
  const session = new PdfEngineSessionOrchestrator({ transport: { async request(request) {
    if (request.type === EngineRequestType.OPEN_SESSION) return success(request, { sessionId: 'outline-session', revision: 0 }, 0);
    return success(request, {
      stableId: 'frame', pageIndex: 0, pageEpoch: 0, revision: 0, rotation: 2, scale: 2, rasterScale: 1,
      hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [], previewKind: 'outline',
      reason: 'backdrop-dependent-native-paint', bounds: { x: 4, y: 5, width: 20, height: 10 },
      width: 20, height: 10, stride: 80, coordinateSpace: 'page-display-aabb',
    }, 0);
  } } });
  await session.open(new Uint8Array([1]));
  const outline = await session.renderTextFrameDragPreview({ stableId: 'frame', pageIndex: 0, pageEpoch: 0, rotation: 2, scale: 2 });
  assert.equal(outline.previewKind, 'outline');
  assert.equal(outline.reason, 'backdrop-dependent-native-paint');
  assert.equal(outline.foregroundPixels, undefined);
});

test('text-frame drag preview rejects stale identity and invalid bounds locally', async () => {
  const session = new PdfEngineSessionOrchestrator({
    transport: { async request(request) {
      if (request.type === EngineRequestType.OPEN_SESSION) return success(request, { sessionId: 'preview-validation', revision: 0 }, 0);
      return success(request, { stableId: 'wrong', pageIndex: 0, pageEpoch: 0, revision: 0, rotation: 0 }, 0);
    } },
  });
  await session.open(new Uint8Array([1]));
  await assert.rejects(session.renderTextFrameDragPreview({ stableId: '', pageIndex: 0, pageEpoch: 0 }), TypeError);
  await assert.rejects(session.renderTextFrameDragPreview({ stableId: 'frame', pageIndex: 0, pageEpoch: 0, maxEdge: 2049 }));
  await assert.rejects(session.renderTextFrameDragPreview({ stableId: 'frame', pageIndex: 0, pageEpoch: 0 }),
    error => error.code === EngineErrorCode.REVISION_CONFLICT);
});

test('a render asks for its page by ID after a page command, not by the index the shell still holds', async () => {
  // Inbox 2026-11-11 (t8): the Undo of a page command advances the revision before the shell's page list has the new
  // order; a render by the old index drew another page and was cached under this page's ID at the new revision.
  const renders = [];
  const session = new PdfEngineSessionOrchestrator({ transport: { async request(request) {
    if (request.type === EngineRequestType.OPEN_SESSION) {
      return success(request, { sessionId: 'order', revision: 0, pageIds: ['b', 'c'], pageEpochs: { b: 0, c: 0 } }, 0);
    }
    if (request.type === EngineRequestType.APPLY_TRANSACTION) {
      return success(request, { committedRevision: 1, pageIds: ['a', 'b', 'c'], pageEpochs: { a: 0, b: 0, c: 0 },
        dirtyPages: ['a', 'b', 'c'], effectDigest: 'restore' }, 1);
    }
    if (request.type === EngineRequestType.RENDER) {
      renders.push(request.payload.pageIndex);
      return success(request, { pixels: new Uint8Array(4), width: 1, height: 1, stride: 4, revision: request.revision });
    }
    if (request.type === EngineRequestType.CLOSE_SESSION) return success(request, {}, request.revision);
    throw new Error(`Unexpected ${request.type}`);
  } } });
  await session.open(new Uint8Array([1]));
  await session.render({ pageId: 'b', pageIndex: 0, scale: 1, jobId: 'before' });
  await session.applyTransaction(transaction('order', 'undo-delete', 0));
  assert.equal(session.pageIndexOf('b', 0), 1);
  await session.render({ pageId: 'b', pageIndex: 0, scale: 1, jobId: 'after' });
  await session.render({ pageId: 'c', pageIndex: 1, scale: 1, jobId: 'after-c' });
  // A page the worker does not name keeps the index it was asked for.
  await session.render({ pageId: 'unknown', pageIndex: 2, scale: 1, jobId: 'unknown' });
  assert.deepEqual(renders, [0, 1, 2, 2]);
  await session.close();
});

// Review ein F2: only a session of the PDFium text source asks the worker for the names of unnamed (Type 3) fonts, on
// whole, batched and text-only inspections; a hit inspection and the PDF.js source never do.
for (const inspectFontNames of [true, false]) {
  test(`page inspections ask for font names only with inspectFontNames (${inspectFontNames})`, async () => {
    const payloads = [];
    const transport = {
      async request(request) {
        if (request.type === 'openSession') return success(request, { sessionId: 'session-1', revision: 0, pageEpochs: {} }, 0);
        if (request.type === EngineRequestType.INSPECT_PAGE) {
          payloads.push(request.payload);
          return success(request, { pageId: 'page-1', objects: [] });
        }
        if (request.type === 'closeSession') return success(request, {}, request.revision);
        throw new Error(`Unexpected ${request.type}`);
      },
    };
    const session = new PdfEngineSessionOrchestrator({ transport, inspectFontNames });
    await session.open(new Uint8Array([1, 2, 3]));
    await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
    await session.inspectPage({ pageId: 'page-1', pageIndex: 0, objectCursor: 50, objectBatchSize: 50 });
    await session.inspectPage({ pageId: 'page-1', pageIndex: 0, textOnly: true });
    await session.inspectPage({ pageId: 'page-1', pageIndex: 0, hitPoint: { x: 1, y: 2 } });
    assert.deepEqual(payloads.map(payload => payload.fontNames === true),
      inspectFontNames ? [true, true, true, false] : [false, false, false, false]);
    await session.close();
  });
}
