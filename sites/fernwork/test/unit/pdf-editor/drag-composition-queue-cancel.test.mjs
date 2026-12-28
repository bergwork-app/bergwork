import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand, createPdfTransaction } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';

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

function edit(sessionId) {
  return createPdfTransaction({
    transactionId: 'nudge-while-preparing', sessionId, baseRevision: 0, createdAt: 1,
    commands: [createPdfCommand({
      commandId: 'nudge-command', type: CommandType.OBJECT_TRANSFORM,
      targetId: 'page-1:object-1', payload: { matrix: [1, 0, 0, 1, 1, 0] },
    })],
  });
}

async function preparingSession() {
  const calls = [];
  let releasePreparation;
  const session = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) {
      calls.push(request);
      if (request.type === EngineRequestType.OPEN_SESSION) {
        return success(request, { sessionId: 'queue-cancel-session', revision: 0,
          pageEpochs: { 'page-1': 0 } }, 0);
      }
      if (request.type === EngineRequestType.RENDER_DRAG_COMPOSITION) {
        return new Promise(resolve => {
          releasePreparation = () => resolve(success(request, {
            previewKind: 'outline', reason: 'cancelled', revision: 0,
            pageIndex: 0, pageEpoch: 0,
          }, 0));
        });
      }
      if (request.type === EngineRequestType.CANCEL_RENDER) {
        releasePreparation?.();
        return success(request, { cancelled: true, jobId: request.payload.jobId }, 0);
      }
      if (request.type === EngineRequestType.APPLY_TRANSACTION) {
        return success(request, { committedRevision: 1, dirtyPages: ['page-1'] }, 1);
      }
      if (request.type === EngineRequestType.RENDER) {
        return success(request, { revision: 0, width: 4, height: 4, pixels: new Uint8Array(64) }, 0);
      }
      throw new Error(`Unexpected ${request.type}`);
    },
  } });
  await session.open(new Uint8Array([1]));
  const pending = session.renderDragComposition({
    jobId: 'drag-prep-1', pageIndex: 0, pageEpoch: 0,
  });
  const cancelled = assert.rejects(pending, error => error?.name === 'AbortError');
  await Promise.resolve();
  assert.equal(calls.at(-1)?.type, EngineRequestType.RENDER_DRAG_COMPOSITION);
  return { session, calls, cancelled };
}

test('a native transaction cancels speculative drag preparation before dispatch', async () => {
  const { session, calls, cancelled } = await preparingSession();
  const committed = await session.applyTransaction(edit(session.sessionId));
  await cancelled;
  assert.equal(committed.committedRevision, 1);
  assert.deepEqual(calls.slice(1).map(call => call.type), [
    EngineRequestType.RENDER_DRAG_COMPOSITION,
    EngineRequestType.CANCEL_RENDER,
    EngineRequestType.APPLY_TRANSACTION,
  ]);
  assert.equal(calls[2].payload.jobId, 'drag-prep-1');
});

test('an admitted page tile cancels speculative drag preparation before render', async () => {
  const { session, calls, cancelled } = await preparingSession();
  await session.render({ pageId: 'page-1', pageIndex: 0, scale: 1,
    tile: { x: 0, y: 0, width: 4, height: 4 }, priority: 0, jobId: 'visible-tile-1' });
  await cancelled;
  assert.deepEqual(calls.slice(1).map(call => call.type), [
    EngineRequestType.RENDER_DRAG_COMPOSITION,
    EngineRequestType.CANCEL_RENDER,
    EngineRequestType.RENDER,
  ]);
});

for (const [name, priority] of [['overscan', 10], ['background', 100]]) {
  test(`${name} page rendering leaves speculative drag preparation alive`, async () => {
    const { session, calls, cancelled } = await preparingSession();
    await session.render({ pageId: 'page-1', pageIndex: 0, scale: 1,
      tile: { x: 0, y: 0, width: 4, height: 4 }, priority,
      jobId: `${name}-tile-1` });
    assert.deepEqual(calls.slice(1).map(call => call.type), [
      EngineRequestType.RENDER_DRAG_COMPOSITION,
      EngineRequestType.RENDER,
    ]);
    await session.render({ pageId: 'page-1', pageIndex: 0, scale: 1,
      tile: { x: 0, y: 0, width: 4, height: 4 }, priority: 0,
      jobId: `visible-after-${name}` });
    await cancelled;
    assert.deepEqual(calls.slice(1).map(call => call.type), [
      EngineRequestType.RENDER_DRAG_COMPOSITION,
      EngineRequestType.RENDER,
      EngineRequestType.CANCEL_RENDER,
      EngineRequestType.RENDER,
    ]);
  });
}
