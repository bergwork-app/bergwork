import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EngineErrorCode,
  EngineRequestType,
  createEngineRequest,
  createEngineResponse,
  parseEngineRequest,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

test('openSession is the only request that does not require a session id', () => {
  const request = createEngineRequest({
    requestId: 'request-1',
    type: EngineRequestType.OPEN_SESSION,
    payload: { bytes: new Uint8Array(0) },
  });
  assert.equal(request.sessionId, null);
  assert.throws(
    () =>
      createEngineRequest({
        requestId: 'request-2',
        type: EngineRequestType.RENDER,
      }),
    /requires sessionId/,
  );
});

test('transaction requests require a transaction id', () => {
  assert.throws(
    () =>
      createEngineRequest({
        requestId: 'request-1',
        type: EngineRequestType.APPLY_TRANSACTION,
        sessionId: 'session-1',
        revision: 0,
      }),
    /requires transactionId/,
  );
});

test('untrusted protocol messages reject unsupported versions', () => {
  assert.throws(
    () =>
      parseEngineRequest({
        protocolVersion: 99,
        requestId: 'request-1',
        type: EngineRequestType.OPEN_SESSION,
        payload: {},
      }),
    /Unsupported PDF engine protocol version/,
  );
});

test('failed responses require a typed known error', () => {
  const request = createEngineRequest({
    requestId: 'request-1',
    type: EngineRequestType.CLOSE_SESSION,
    sessionId: 'session-1',
  });
  const response = createEngineResponse({
    request,
    ok: false,
    error: {
      code: EngineErrorCode.SESSION_NOT_FOUND,
      message: 'Session does not exist.',
    },
  });
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, EngineErrorCode.SESSION_NOT_FOUND);
});


test('native image preview is a revisioned session request', () => {
  const request = createEngineRequest({
    requestId: 'preview-1',
    type: EngineRequestType.RENDER_IMAGE_PREVIEW,
    sessionId: 'session-1',
    revision: 4,
    payload: { stableId: 'pdf-object-image', maxEdge: 512 },
  });
  assert.equal(request.type, 'renderImagePreview');
  assert.equal(request.revision, 4);
  assert.equal(request.payload.stableId, 'pdf-object-image');
});

test('native annotation preview is a revisioned session request', () => {
  const request = createEngineRequest({
    requestId: 'annotation-preview-1',
    type: EngineRequestType.RENDER_ANNOTATION_PREVIEW,
    sessionId: 'session-1',
    revision: 7,
    payload: { stableId: 'pdf-comment:page-1:0', pageIndex: 0, pageEpoch: 2, maxEdge: 512 },
  });
  assert.equal(request.type, 'renderAnnotationPreview');
  assert.equal(request.revision, 7);
  assert.equal(request.payload.pageEpoch, 2);
});

test('native text-frame drag preview is a revisioned session request', () => {
  const request = createEngineRequest({
    requestId: 'text-frame-preview-1',
    type: EngineRequestType.RENDER_TEXT_FRAME_DRAG_PREVIEW,
    sessionId: 'session-1', revision: 8,
    payload: { stableId: 'frame-1', pageIndex: 0, pageEpoch: 4, rotation: 3, scale: 2 },
  });
  assert.equal(request.type, 'renderTextFrameDragPreview');
  assert.equal(request.revision, 8);
  assert.equal(request.payload.rotation, 3);
});

test('native text-frame reflow preview is a revisioned session request', () => {
  const request=createEngineRequest({requestId:'reflow-1',type:EngineRequestType.RENDER_TEXT_FRAME_REFLOW_PREVIEW,
    sessionId:'session-1',revision:9,payload:{stableId:'frame-1',pageIndex:0,pageEpoch:4,width:80,height:22,
      placement:{x:10,y:20,width:80,height:22},rotation:1,scale:2,maxEdge:512}});
  assert.equal(request.type,'renderTextFrameReflowPreview');
  assert.equal(request.revision,9);
  assert.deepEqual(request.payload.placement,{x:10,y:20,width:80,height:22});
});
