// PDF-P6: after a commit the worker sends a page's unchanged objects as positions in its previous answer; the
// orchestrator rebuilds the list from the previous answer it received. Worker half extracted from pdfium-worker.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';

const workerSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');

function extractDelta() {
  const start = workerSource.indexOf('let nextInspectionToken = 1;');
  const end = workerSource.indexOf('\nfunction readSessionBindingAtLocator', start);
  assert.ok(start >= 0 && end > start, 'Could not locate inspectionAsDelta.');
  return new Function(`${workerSource.slice(start, end)}\nreturn { inspectionAsDelta, sameInspectedDescriptor };`)();
}

const { inspectionAsDelta, sameInspectedDescriptor } = extractDelta();

// A cached description and the shallow copies the worker serves from it (pdfium-worker.js inspectSessionPage).
const cached = index => ({ objectId: `p0:o${index}`, objectIndex: index, typeName: 'path', descriptorId: index + 1,
  bbox: { x: index, y: 0, w: 1, h: 1 }, path: { segments: [[0, 0], [1, 1]] } });
const page = (objects, extra = {}) => ({ pageId: 'page-1', pageIndex: 0, revision: 1, objects,
  inspectionBatch: { progressive: false }, ...extra });

test('unchanged descriptions are sent as positions, changed and new ones in full', () => {
  const session = { id: 's1' };
  const origins = [0, 1, 2, 3].map(cached);
  const first = inspectionAsDelta(session, {}, page(origins.map(origin => ({ ...origin, stableId: `st-${origin.objectIndex}` }))));
  assert.equal(typeof first.inspectionToken, 'string');
  assert.equal(first.deltaOf, undefined, 'no token known: a full answer');
  assert.ok(first.objects.every(object => typeof object === 'object'));

  const moved = { ...origins[2], bbox: { x: 40, y: 0, w: 1, h: 1 }, stableId: 'st-2' };
  const second = inspectionAsDelta(session, { knownInspectionToken: first.inspectionToken }, page([
    { ...origins[0], stableId: 'st-0' }, { ...origins[1], stableId: 'st-1' }, moved,
    { ...origins[3], stableId: 'st-3' }, cached(4),
  ]));
  assert.equal(second.deltaOf, first.inspectionToken);
  assert.deepEqual(second.objects.slice(0, 2), [0, 1]);
  assert.equal(second.objects[2], moved);
  assert.equal(second.objects[3], 3);
  assert.equal(second.objects[4].objectId, 'p0:o4');
  assert.equal(second.reusedObjectCount, 3);

  // A stale token (the main thread missed an answer) gets a full answer.
  const third = inspectionAsDelta(session, { knownInspectionToken: first.inspectionToken }, page([{ ...origins[0] }]));
  assert.equal(third.deltaOf, undefined);
  // A later progressive batch is never a base or a delta; a first batch that holds the whole page is.
  const later = inspectionAsDelta(session, { knownInspectionToken: third.inspectionToken },
    page([{ ...origins[0] }], { inspectionBatch: { progressive: true, startIndex: 1000, complete: true } }));
  assert.equal(later.inspectionToken, undefined);
  const partial = inspectionAsDelta(session, { knownInspectionToken: third.inspectionToken },
    page([{ ...origins[0] }], { inspectionBatch: { progressive: true, startIndex: 0, complete: false } }));
  assert.equal(partial.inspectionToken, undefined);
  const whole = inspectionAsDelta(session, { knownInspectionToken: third.inspectionToken },
    page([{ ...origins[0] }], { inspectionBatch: { progressive: true, startIndex: 0, complete: true } }));
  assert.equal(whole.deltaOf, third.inspectionToken);
});

test('a description is unchanged only with the same fields and the same nested values', () => {
  const origin = cached(7);
  assert.equal(sameInspectedDescriptor({ ...origin }, { ...origin }), true);
  assert.equal(sameInspectedDescriptor({ ...origin }, { ...origin, stableId: 'x' }), false, 'a field more');
  assert.equal(sameInspectedDescriptor({ ...origin, stableId: 'x' }, { ...origin }), false, 'a field less');
  assert.equal(sameInspectedDescriptor({ ...origin }, { ...origin, bbox: { ...origin.bbox } }), false, 'nested values by reference');
  assert.equal(sameInspectedDescriptor({ ...origin }, { ...origin, objectIndex: 8 }), false);
});

function success(request, result = {}, revision = request.revision) {
  return { protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: request.requestId, type: request.type, ok: true,
    sessionId: request.sessionId || result.sessionId || null, revision, transactionId: request.transactionId, result,
    error: null };
}

test('the orchestrator rebuilds a delta from its previous answer and keeps unchanged objects', async () => {
  const worker = { id: 'w1' };
  const origins = [0, 1, 2].map(cached);
  let next = origins.map(origin => ({ ...origin }));
  const requests = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) return success(request, { sessionId: 'delta-session', revision: 1 }, 1);
        if (request.type === EngineRequestType.INSPECT_PAGE) {
          requests.push(request.payload);
          return success(request, inspectionAsDelta(worker, request.payload, page(next.map(object => ({ ...object })))), 1);
        }
        return success(request, {}, request.revision);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const first = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  assert.equal(requests[0].knownInspectionToken, undefined);
  assert.equal(first.objects.length, 3);
  assert.equal(first.inspectionToken, undefined, 'the token stays in the orchestrator');

  next = [origins[0], { ...origins[1], bbox: { x: 9, y: 9, w: 1, h: 1 } }, origins[2]];
  const second = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  assert.equal(typeof requests[1].knownInspectionToken, 'string');
  assert.equal(second.objects[0], first.objects[0], 'an unchanged object keeps its identity');
  assert.equal(second.objects[2], first.objects[2]);
  assert.notEqual(second.objects[1], first.objects[1]);
  assert.equal(second.objects[1].bbox.x, 9);

  // A later batch carries no token; a batch from the first object does.
  await session.inspectPage({ pageId: 'page-1', pageIndex: 0, objectCursor: 1000, objectBatchSize: 2 });
  assert.equal(requests[2].knownInspectionToken, undefined);
  await session.inspectPage({ pageId: 'page-1', pageIndex: 0, objectCursor: 0, objectBatchSize: 2 });
  assert.equal(typeof requests[3].knownInspectionToken, 'string');
});

test('a request by page index only names the page\'s last answer, so the chain from the published list holds (U5e)', async () => {
  const { changedStableIdsBetween, objectsLineage, setObjectDeltaEnabled } = await import(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js');
  setObjectDeltaEnabled(true);
  const worker = { id: 'w2' };
  const origins = [0, 1, 2].map(index => ({ ...cached(index), stableId: `st-${index}` }));
  let next = origins.map(origin => ({ ...origin }));
  const requests = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'probe-session', revision: 1, pageIds: ['page-1'] }, 1);
        }
        if (request.type === EngineRequestType.INSPECT_PAGE) {
          requests.push(request.payload);
          return success(request, inspectionAsDelta(worker, request.payload, page(next.map(object => ({ ...object })))), 1);
        }
        return success(request, {}, request.revision);
      },
    },
  });
  await session.open(new Uint8Array([1]));
  const published = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  // A probe by index (the everyday specs read glyph boxes this way) is a delta of that answer, not a whole page.
  const probe = await session.inspectPage({ pageIndex: 0 });
  assert.equal(typeof requests[1].knownInspectionToken, 'string');
  assert.equal(probe.objects[0], published.objects[0]);
  next = [origins[0], { ...origins[1], bbox: { x: 9, y: 9, w: 1, h: 1 } }, origins[2]];
  const after = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  assert.deepEqual([...changedStableIdsBetween(objectsLineage(published.objects), after.objects)], ['st-1'],
    'the commit\'s answer joins the published list over the probe');
  // An index the orchestrator does not know still asks for the whole page.
  await session.inspectPage({ pageIndex: 5 });
  assert.equal(requests.at(-1).knownInspectionToken, undefined);
  setObjectDeltaEnabled(null);
});

// Umbau U5e E2 (review of E1): the page order changes between a request by index and its answer; the switch off.
function twoPageSession(worker, pagesById, order) {
  const requests = [];
  const session = new PdfEngineSessionOrchestrator({
    transport: {
      async request(request) {
        if (request.type === EngineRequestType.OPEN_SESSION) {
          return success(request, { sessionId: 'order-session', revision: 1, pageIds: ['page-1', 'page-2'] }, 1);
        }
        if (request.type === EngineRequestType.INSPECT_PAGE) {
          requests.push(request.payload);
          // The worker resolves an index against its own (current) page order.
          const pageId = request.payload.pageId ?? order[request.payload.pageIndex];
          const objects = pagesById[pageId].map(object => ({ ...object }));
          return success(request, inspectionAsDelta(worker, request.payload,
            page(objects, { pageId, pageIndex: order.indexOf(pageId) })), 1);
        }
        return success(request, {}, request.revision);
      },
    },
  });
  return { session, requests };
}

test('a page reordered between a request by index and its answer gives a whole answer, never a wrong delta (U5e E2)', async () => {
  const { changedStableIdsBetween, objectsLineage, setObjectDeltaEnabled } = await import(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js');
  setObjectDeltaEnabled(true);
  const one = [0, 1, 2].map(index => ({ ...cached(index), stableId: `a-${index}` }));
  const two = [0, 1, 2].map(index => ({ ...cached(index), objectId: `p1:o${index}`, stableId: `b-${index}` }));
  const pagesById = { 'page-1': one, 'page-2': two };
  const order = ['page-1', 'page-2'];
  const { session, requests } = twoPageSession({ id: 'w3' }, pagesById, order);
  await session.open(new Uint8Array([1]));
  const published1 = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  const published2 = await session.inspectPage({ pageId: 'page-2', pageIndex: 1 });
  // The worker moved page 2 to the front; the orchestrator has not heard yet.
  order.reverse();
  const probe = await session.inspectPage({ pageIndex: 0 });
  assert.equal(requests.at(-1).knownInspectionToken !== undefined, true, 'the stale order names page 1\'s answer');
  assert.equal(probe.pageId, 'page-2');
  assert.equal(probe.objects.length, 3);
  assert.ok(probe.objects.every(object => object.stableId.startsWith('b-')), 'page 2 whole, not page 1 patched');
  assert.equal(changedStableIdsBetween(objectsLineage(published1.objects), probe.objects), null);
  const { objectDeltaStats } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js');
  assert.equal(objectDeltaStats().inspections.fallback['worker-other-page'], 1, 'counted for the page it answered');
  // Page 1's chain is untouched: its next answer is still a delta of the published list.
  pagesById['page-1'] = [one[0], { ...one[1], bbox: { x: 9, y: 9, w: 1, h: 1 } }, one[2]];
  const after1 = await session.inspectPage({ pageId: 'page-1', pageIndex: 1 });
  assert.deepEqual([...changedStableIdsBetween(objectsLineage(published1.objects), after1.objects)], ['a-1']);
  // Page 2 answers on from the probe; from the published list it is a rebuild (null), never a wrong id set.
  pagesById['page-2'] = [two[0], two[1], { ...two[2], bbox: { x: 7, y: 7, w: 1, h: 1 } }];
  const after2 = await session.inspectPage({ pageId: 'page-2', pageIndex: 0 });
  assert.deepEqual([...changedStableIdsBetween(objectsLineage(probe.objects), after2.objects)], ['b-2']);
  assert.equal(changedStableIdsBetween(objectsLineage(published2.objects), after2.objects), null);
  setObjectDeltaEnabled(null);
});

test('PDF_OBJECT_DELTA off: a request by page index names no previous answer (as before U5e)', async () => {
  const { setObjectDeltaEnabled } = await import(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js');
  const { session, requests } = twoPageSession({ id: 'w4' }, {
    'page-1': [{ ...cached(0), stableId: 'a-0' }], 'page-2': [{ ...cached(1), stableId: 'b-0' }],
  }, ['page-1', 'page-2']);
  await session.open(new Uint8Array([1]));
  await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  setObjectDeltaEnabled(false);
  await session.inspectPage({ pageIndex: 0 });
  assert.equal(requests.at(-1).knownInspectionToken, undefined);
  await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  assert.equal(typeof requests.at(-1).knownInspectionToken, 'string', 'a request by id still names it (PDF-P6)');
  setObjectDeltaEnabled(null);
});

test('descriptions the worker sends anew with the same content keep the previous objects (new page epoch, U5e E2)', async () => {
  const { changedStableIdsBetween, objectsLineage, setObjectDeltaEnabled } = await import(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js');
  setObjectDeltaEnabled(true);
  const describe = (index, extra = {}) => ({ ...cached(index), stableId: `st-${index}`, descriptorId: 100 + index, ...extra });
  let next = [0, 1, 2, 3].map(index => describe(index));
  const { session } = twoPageSession({ id: 'w5' }, { get 'page-1'() { return next; }, 'page-2': [] }, ['page-1', 'page-2']);
  await session.open(new Uint8Array([1]));
  const first = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  // The worker describes every object again (new nested values, new cache ids); only st-2 really changed.
  next = [0, 1, 2, 3].map(index => describe(index, { descriptorId: 200 + index,
    ...(index === 2 ? { bbox: { x: 50, y: 0, w: 1, h: 1 } } : {}) }));
  const second = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  assert.equal(second.objects[0], first.objects[0]);
  assert.equal(second.objects[1], first.objects[1]);
  assert.equal(second.objects[3], first.objects[3]);
  assert.notEqual(second.objects[2], first.objects[2]);
  assert.equal(second.objects[2].bbox.x, 50);
  assert.deepEqual([...changedStableIdsBetween(objectsLineage(first.objects), second.objects)], ['st-2']);
  // Switched off: every description sent anew stays new.
  setObjectDeltaEnabled(false);
  next = next.map(object => ({ ...object, descriptorId: object.descriptorId + 100, bbox: { ...object.bbox } }));
  const third = await session.inspectPage({ pageId: 'page-1', pageIndex: 0 });
  assert.notEqual(third.objects[0], second.objects[0]);
  setObjectDeltaEnabled(null);
});
