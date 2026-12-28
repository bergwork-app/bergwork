import test from 'node:test';
import assert from 'node:assert/strict';

import { PdfEngineSessionOrchestrator } from
  '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { EngineErrorCode, EngineRequestType, PDF_ENGINE_PROTOCOL_VERSION } from
  '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

function response(request, { ok = true, result = {}, error = null } = {}) {
  return {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION,
    requestId: request.requestId,
    type: request.type,
    ok,
    sessionId: request.sessionId || 'completion-test-session',
    revision: request.revision ?? 0,
    transactionId: request.transactionId,
    result: ok ? result : null,
    error,
  };
}

test('queue-full refusals do not wake tile retry; admitted non-tile completion does', async () => {
  let inspectionRequests = 0;
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) {
      if (request.type === EngineRequestType.OPEN_SESSION) {
        return response(request, { result: {
          sessionId: 'completion-test-session', revision: 0, pageEpochs: { 'page-1': 0 },
        } });
      }
      if (request.type === EngineRequestType.INSPECT_PAGE) {
        inspectionRequests += 1;
        if (inspectionRequests <= 2) return response(request, {
          ok: false,
          error: { code: EngineErrorCode.RESOURCE_LIMIT, message: 'PDFium queue is full.' },
        });
        return response(request, { result: { pageId: 'page-1', objects: [] } });
      }
      if (request.type === EngineRequestType.CANCEL_RENDER) {
        return response(request, { result: { cancelled: true, jobId: request.payload.jobId } });
      }
      throw new Error(`Unexpected ${request.type}`);
    },
  } });
  await engine.open(new Uint8Array([1]));
  const before = engine.completedWorkSequence;
  const notifications = [];
  const unsubscribe = engine.onWorkCompleted(sequence => notifications.push(sequence));
  const inspect = () => engine.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await assert.rejects(inspect(), error =>
      error?.code === EngineErrorCode.RESOURCE_LIMIT && /queue is full/i.test(error?.message));
    assert.equal(engine.completedWorkSequence, before,
      `queue-full refusal ${attempt} must not claim a worker slot completed`);
    assert.deepEqual(notifications, []);
  }
  await engine.cancelRender('already-refused-tile');
  assert.equal(engine.completedWorkSequence, before,
    'a cancellation control response must not wake a refused tile retry');
  assert.deepEqual(notifications, []);
  await inspect();
  assert.equal(engine.completedWorkSequence, before + 1);
  assert.deepEqual(notifications, [before + 1],
    'one admitted non-tile response is the retry wake event');
  unsubscribe();
});
