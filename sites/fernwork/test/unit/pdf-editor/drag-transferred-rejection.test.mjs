import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { ReleaseHandoff } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/release-handoff.js';
import { canPublishDragDismissal } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-identity.js';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, `${name} is complete`);
  return source.slice(start, end + 2);
}

function harness() {
  const events = [];
  const records = new Map();
  const handoff = new ReleaseHandoff({ afterPaint: callback => callback() });
  const runtime = { releaseHandoff: handoff, engine: { revision: 1 } };
  const context = {
    interactionDraftRuntime: { end: () => ({
      restore: () => events.push('draft-restore'),
      accept: () => events.push('draft-accept'),
    }) },
    dragCrossesPage: () => false,
    dragDestinationSurface: () => null,
    discardFallbackOutlineOnPageChange: () => {},
    createReleaseOutline: () => null,
    heldDragCompositions: () => records,
    endAtomicDragGesture: () => events.push('gesture-end'),
    notifyAtomicPageRepaint: () => {},
    attemptAtomicGenerationSwitch: () => {},
    setAtomicDragGesture: () => events.push('gesture-updated'),
    setNativeDragCompositionPrepared: (drag, prepared) => { drag.compositionDestinationPrepared = prepared; },
    updateDragDestinationOutline: (drag) => {
      drag.compositionFallbackOutline = { destroy: () => events.push('own-outline-destroyed') };
      return true;
    },
    shownPageRevision: () => 0,
    atomicDragTargetId: () => 'text:37',
    uid: () => 'unit',
    performance: { now: () => 0 },
  };
  vm.runInNewContext(`${functionSource('inheritCompositionPins')}\n` +
    `${functionSource('parkHeldDragComposition')}\n` +
    `${functionSource('updateNativeDragComposition')}\n` +
    `${functionSource('cancelNativeDragComposition')}\n` +
    `${functionSource('finishPdfInteractionDraft')}\n` +
    'this.park = parkHeldDragComposition; this.cancel = cancelNativeDragComposition; ' +
    'this.update = updateNativeDragComposition; this.finish = finishPdfInteractionDraft;', context);
  const surface = { isConnected: true };
  let destroyed = 0;
  const overlay = {
    previewKind: 'outline',
    snapshot: () => ({ x: 35 }),
    addStale: () => { events.push('stale-covered'); return true; },
    restore: state => { events.push(['predecessor-restored', state]); return true; },
    park: () => events.push('predecessor-parked'),
    destroy: () => { destroyed += 1; },
  };
  const firstDrag = { compositionTransferred: true, compositionSurface: surface };
  const firstRecord = { key: 'text:text:37', drag: firstDrag, overlay, closed: false,
    origin: { x: 10, y: 20 }, latest: { x: 35, y: 20 } };
  const firstHold = handoff.begin('first', ['page'], () => {
    firstRecord.closed = true;
    if (!firstDrag.compositionTransferred) overlay.destroy();
  });
  firstHold.commit(1);
  const secondDrag = {
    id: 2, pageId: 'page', latest: { pageId: 'page', x: 44, y: 20 },
    compositionKey: firstRecord.key, compositionOrigin: firstRecord.origin,
    compositionOverlay: overlay, compositionSurface: surface,
    compositionDestinationPrepared: true,
    transferredHeldComposition: firstRecord,
    transferredOverlayState: { x: 35 }, releaseRuntime: runtime,
  };
  return { context, runtime, handoff, records, events, overlay, firstDrag,
    firstRecord, firstHold, secondDrag, destroyed: () => destroyed };
}

for (const held of [false, true]) {
  test(`${held ? 'held' : 'no-hold'} rejected successor restores the committed predecessor`, async () => {
    const h = harness();
    const dismissed = [];
    h.context.finish(2, held ? Promise.reject(new Error('typed rejection')) : false,
      h.secondDrag, (reason, restored) => dismissed.push([reason, restored]));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(dismissed.map(([reason]) => reason), ['rejected']);
    assert.equal(dismissed[0][1], h.firstRecord);
    assert.equal(h.firstDrag.compositionTransferred, false);
    assert.equal(h.records.get(h.firstRecord.key), h.firstRecord);
    assert.equal(h.firstRecord.closed, false);
    assert.equal(h.destroyed(), 0, 'the predecessor still owns its visual hold');
    assert.ok(h.events.some(event => Array.isArray(event) && event[0] === 'predecessor-restored'));
    h.handoff.coverage('page', { required: true, covered: true, revision: 1 });
    assert.equal(h.firstRecord.closed, true);
    assert.equal(h.destroyed(), 1, 'the predecessor dismisses only after its own R1 paint');
  });
}

test('a closed intermediate hold is skipped without overwriting a newer owner', () => {
  const h = harness();
  const closedMiddle = { key: h.firstRecord.key, closed: true,
    drag: { transferredHeldComposition: h.firstRecord,
      transferredOverlayState: { original: true } }, overlay: h.overlay };
  const latest = { ...h.secondDrag, id: 3,
    transferredHeldComposition: closedMiddle,
    transferredOverlayState: { intermediate: true } };
  h.records.set(latest.compositionKey, { drag: latest });
  assert.equal(h.context.cancel(latest), h.firstRecord);
  assert.equal(h.records.get(h.firstRecord.key), h.firstRecord);
  assert.deepEqual(h.events.find(event => Array.isArray(event) && event[0] === 'predecessor-restored')?.[1],
    { original: true });
  assert.equal(h.destroyed(), 0);
});

test('B rejection never steals the overlay from a newer C that transferred it', async () => {
  const h = harness();
  let rejectCommit;
  const commit = new Promise((_resolve, reject) => { rejectCommit = reject; });
  const dismissed = [];
  h.context.finish(2, commit, h.secondDrag,
    (reason, restored) => dismissed.push([reason, restored]));
  const middle = h.records.get(h.secondDrag.compositionKey);
  assert.ok(middle);
  h.secondDrag.compositionTransferred = true;
  const newer = { id: 3 };
  h.records.set(h.secondDrag.compositionKey, { drag: newer });
  rejectCommit(new Error('B typed rejection'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(middle.closed, true);
  assert.equal(h.records.get(h.secondDrag.compositionKey).drag, newer);
  assert.equal(h.destroyed(), 0);
  assert.deepEqual(dismissed, []);
  assert.equal(h.firstRecord.closed, false);
});

test('B rejection restores open A resources without replacing independent C registration', async () => {
  const h = harness();
  let rejectCommit;
  const commit = new Promise((_resolve, reject) => { rejectCommit = reject; });
  const dismissed = [];
  h.context.finish(2, commit, h.secondDrag,
    (reason, restored) => dismissed.push([reason, restored]));
  const newer = { key: h.firstRecord.key, drag: { id: 3 }, closed: false };
  h.records.set(h.firstRecord.key, newer);
  rejectCommit(new Error('B typed rejection'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(dismissed.map(([reason]) => reason), ['rejected']);
  assert.equal(dismissed[0][1], h.firstRecord);
  assert.equal(h.records.get(h.firstRecord.key), newer, 'C remains the registered owner');
  assert.equal(h.firstDrag.compositionTransferred, false);
  assert.equal(h.firstRecord.closed, false);
  assert.equal(h.secondDrag.compositionOverlay, null);
  assert.equal(h.destroyed(), 0, 'A retains its physical overlay and destination guard');
  assert.equal(h.events.filter(event => Array.isArray(event) &&
    event[0] === 'predecessor-restored').length, 1);
  assert.ok(h.events.includes('predecessor-parked'),
    'the defensive owner collision cannot expose A beside C');
  h.handoff.coverage('page', { required: true, covered: true, revision: 1 });
  assert.equal(h.firstRecord.closed, true);
  assert.equal(h.destroyed(), 1, 'A dismisses its own overlay exactly once');
  assert.equal(h.records.get(h.firstRecord.key), newer, 'A dismissal cannot erase C');
});

test('dismissal publication respects active and registered newer drag owners', () => {
  const a = { id: 'A' }, b = { id: 'B' }, c = { id: 'C' };
  assert.equal(canPublishDragDismissal(c, b, a, c), false, 'active C owns presentation');
  assert.equal(canPublishDragDismissal(null, b, a, c), false, 'released C remains authoritative');
  assert.equal(canPublishDragDismissal(null, a, null, c), false, 'A cannot clear C on later paint');
  assert.equal(canPublishDragDismissal(null, b, a, a), true, 'B may restore registered A');
  assert.equal(canPublishDragDismissal(null, c, null, c), true, 'C may settle its own appearance');
});

test('parked takeover hides inherited destination and armed cancel restores predecessor', () => {
  const h = harness();
  h.records.set(h.firstRecord.key, h.firstRecord);
  const successor = { armed: true, pageId: 'page', latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.firstDrag.compositionSurface };
  h.context.park(successor, h.firstRecord, successor.latest);
  assert.equal(h.records.has(h.firstRecord.key), false);
  assert.equal(successor.transferredHeldComposition, h.firstRecord);
  assert.equal(successor.compositionTransferDenied, true);
  assert.equal(successor.compositionStaleCoverageFailed, false);
  assert.ok(h.events.includes('stale-covered'));
  assert.ok(h.events.includes('predecessor-parked'));
  assert.equal(h.firstDrag.compositionTransferred, true);
  assert.equal(h.context.cancel(successor), h.firstRecord);
  assert.equal(h.firstDrag.compositionTransferred, false);
  assert.equal(h.records.get(h.firstRecord.key), h.firstRecord);
  assert.equal(h.destroyed(), 0);
  assert.ok(h.events.includes('own-outline-destroyed'));
});

for (const path of ['foreign-denied', 'crop-restricted', 'first-move-cross-page',
  'raw-parked-raster']) {
  test(`actual native update parks a pending same-key hold on ${path}`, () => {
    const h = harness();
    h.firstRecord.overlay.previewKind = 'raster';
    h.firstRecord.overlay.hasRasterSourceCleanup = true;
    h.firstDrag.compositionSurface.pdfReleaseRuntime = h.runtime;
    h.records.set(h.firstRecord.key, h.firstRecord);
    h.runtime.atomicGeneration = { canShowComposition: () => path !== 'foreign-denied' };
    if (path === 'crop-restricted') h.firstRecord.overlay.addStale = () => false;
    if (path === 'raw-parked-raster') h.firstRecord.overlay.snapshot = () => ({ parked: true });
    if (path === 'first-move-cross-page') {
      h.context.dragCrossesPage = () => true;
    }
    const drag = { armed: true, pageId: 'page',
      latest: { pageId: path === 'first-move-cross-page' ? 'other' : 'page', x: 60, y: 20 },
      compositionKey: h.firstRecord.key, compositionSurface: h.firstDrag.compositionSurface,
      compositionTarget: { sourceId: 'text:37', targetKind: 'text' },
      pendingHeldComposition: h.firstRecord, releaseRuntime: h.runtime };
    assert.equal(h.context.update(drag, drag.latest), false);
    assert.equal(drag.transferredHeldComposition, h.firstRecord);
    assert.equal(drag.compositionTransferDenied, true);
    assert.equal(h.firstDrag.compositionTransferred, true);
    assert.equal(h.records.has(h.firstRecord.key), false);
    assert.ok(h.events.includes('predecessor-parked'));
    assert.ok(drag.compositionFallbackOutline, 'successor owns one honest target outline');
    assert.equal(Boolean(drag.compositionPinRevisions), path === 'crop-restricted');
  });
}

test('an uncovered inherited raster pins gesture and release hold before gesture exit', async () => {
  const h = harness();
  h.firstRecord.overlay.hasRasterSourceCleanup = true;
  h.firstRecord.overlay.addStale = () => false;
  h.firstDrag.compositionSurface.pdfReleaseRuntime = h.runtime;
  h.runtime.atomicHoldPages = new Map([['first', ['source']]]);
  h.firstRecord.holdId = 'first';
  h.records.set(h.firstRecord.key, h.firstRecord);
  const order = [];
  h.runtime.atomicGeneration = {
    registerHold: payload => order.push(['register', payload.pinRevisions]),
    updateHoldRevision: () => {},
    endHold: () => {},
  };
  h.runtime.atomicHoldHandles = new Map();
  h.runtime.atomicHoldPages = new Map([['first', ['source']]]);
  h.runtime.atomicHoldDiagnostics = new Map();
  h.context.endAtomicDragGesture = () => order.push(['exit']);
  const drag = { id: 3, armed: true, pageId: 'source',
    latest: { pageId: 'destination', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.firstDrag.compositionSurface,
    releaseRuntime: h.runtime };
  h.context.park(drag, h.firstRecord, drag.latest);
  assert.equal(drag.compositionStaleCoverageFailed, true);
  assert.deepEqual({ ...drag.compositionPinRevisions }, { source: 0, destination: 0 });
  h.context.finish(3, Promise.resolve(true), drag);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(order[0][0], 'register');
  assert.deepEqual({ ...order[0][1] }, { source: 0, destination: 0 });
  assert.equal(order[1][0], 'exit', 'pinned hold is registered before gesture exits');
});

test('the active gesture forwards inherited per-page pins to atomic admission', () => {
  const admissions = [];
  const runtime = { atomicGeneration: { enterGesture: payload => admissions.push(payload) } };
  const context = { uid: () => 'pin', shownPageRevision: () => 0,
    atomicDragTargetId: () => 'text:37', notifyAtomicPageRepaint: () => {} };
  vm.runInNewContext(`${functionSource('canSkipAtomicEnterRepaint')}\n` +
    `${functionSource('setAtomicDragGesture')}\nthis.enter = setAtomicDragGesture;`, context);
  const drag = { armed: true, pageId: 'source', latest: { pageId: 'destination' },
    releaseRuntime: runtime, compositionPinRevisions: { source: 0, destination: 0 } };
  context.enter(drag, false);
  assert.equal(admissions.length, 1);
  assert.equal(admissions[0].usesComposition, false);
  assert.deepEqual([...admissions[0].pages].sort(), ['destination', 'source']);
  assert.deepEqual({ ...admissions[0].pinRevisions }, { source: 0, destination: 0 });
});

test('a later parked owner inherits pins, while outline-only ancestry creates none', () => {
  const h = harness();
  h.records.set(h.firstRecord.key, h.firstRecord);
  const first = { armed: true, pageId: 'page', latest: { pageId: 'page', x: 50, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.firstDrag.compositionSurface };
  h.context.park(first, h.firstRecord, first.latest);
  assert.equal(first.compositionPinRevisions, undefined, 'pure outline has no raster publication risk');
  assert.equal(h.context.cancel(first), h.firstRecord);
  h.firstRecord.drag.compositionPinRevisions = { page: 0 };
  const next = { armed: true, pageId: 'page', latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.firstDrag.compositionSurface };
  h.context.park(next, h.firstRecord, next.latest);
  assert.deepEqual({ ...next.compositionPinRevisions }, { page: 0 });
  h.context.cancel(next);
  assert.deepEqual({ ...h.firstRecord.drag.compositionPinRevisions }, { page: 0 },
    'successor cancellation cannot mutate the predecessor pin');
});

for (const rejectionOrder of ['newest-first', 'middle-first']) {
  test(`parked A/B/C chain restores A after both rejections (${rejectionOrder})`, async () => {
    const h = harness();
    let rejectMiddle;
    const middleCommit = new Promise((_resolve, reject) => { rejectMiddle = reject; });
    h.context.finish(2, middleCommit, h.secondDrag);
    const middle = h.records.get(h.firstRecord.key);
    assert.ok(middle);
    const newest = { armed: true, pageId: 'page', latest: { pageId: 'page', x: 60, y: 20 },
      compositionKey: h.firstRecord.key, compositionSurface: h.secondDrag.compositionSurface };
    h.context.park(newest, middle, newest.latest);
    if (rejectionOrder === 'middle-first') {
      rejectMiddle(new Error('B rejected'));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(middle.closed, true);
      assert.equal(h.firstDrag.compositionTransferred, true);
    }
    const restored = h.context.cancel(newest);
    assert.equal(restored, rejectionOrder === 'middle-first' ? h.firstRecord : middle);
    if (rejectionOrder === 'newest-first') {
      rejectMiddle(new Error('B rejected'));
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(h.records.get(h.firstRecord.key), h.firstRecord);
    assert.equal(h.destroyed(), 0);
    h.handoff.coverage('page', { required: true, covered: true, revision: 1 });
    assert.equal(h.destroyed(), 1);
  });
}

test('accepted parked owner destroys its inherited raster and own outline once at final paint', async () => {
  const h = harness();
  let resolveMiddle;
  const middleCommit = new Promise(resolve => { resolveMiddle = resolve; });
  h.context.finish(2, middleCommit, h.secondDrag);
  const middle = h.records.get(h.firstRecord.key);
  const newest = { id: 3, armed: true, pageId: 'page',
    latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.secondDrag.compositionSurface,
    releaseRuntime: h.runtime };
  h.context.park(newest, middle, newest.latest);
  h.runtime.engine.revision = 2;
  resolveMiddle(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.destroyed(), 0, 'B may commit but cannot destroy C-owned resources');
  h.runtime.engine.revision = 3;
  h.context.finish(3, Promise.resolve(true), newest);
  await new Promise(resolve => setImmediate(resolve));
  h.handoff.coverage('page', { required: true, covered: true, revision: 3 });
  assert.equal(h.destroyed(), 1);
  assert.equal(h.events.filter(event => event === 'own-outline-destroyed').length, 1);
  assert.equal(h.firstRecord.closed, true);
  assert.equal(middle.closed, true);
});

test('a painted parked predecessor retires its stale overlay while the successor is still active', async () => {
  const h = harness();
  let resolveMiddle;
  const middleCommit = new Promise(resolve => { resolveMiddle = resolve; });
  h.context.finish(2, middleCommit, h.secondDrag);
  const middle = h.records.get(h.firstRecord.key);
  const newest = { id: 3, armed: true, pageId: 'page',
    latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.secondDrag.compositionSurface,
    releaseRuntime: h.runtime };
  h.context.park(newest, middle, newest.latest);
  assert.equal(newest.compositionOverlay, middle.overlay);
  h.runtime.engine.revision = 2;
  resolveMiddle(true);
  await new Promise(resolve => setImmediate(resolve));
  h.handoff.coverage('page', { required: true, covered: true, revision: 2 });
  assert.equal(middle.closed, true);
  assert.equal(h.destroyed(), 1, 'the parked bitmaps predate the painted revision');
  assert.equal(newest.compositionOverlay, null, 'the successor continues as a cold outline');
  assert.ok(newest.compositionFallbackOutline, 'the successor keeps its own outline');
  h.runtime.engine.revision = 3;
  h.context.finish(3, Promise.resolve(true), newest);
  await new Promise(resolve => setImmediate(resolve));
  h.handoff.coverage('page', { required: true, covered: true, revision: 3 });
  assert.equal(h.destroyed(), 1);
  assert.equal(h.events.filter(event => event === 'own-outline-destroyed').length, 1);
});

test('a cancelled parked successor cannot retire an overlay a later compatible successor owns', async () => {
  const h = harness();
  let resolveMiddle;
  const middleCommit = new Promise(resolve => { resolveMiddle = resolve; });
  h.context.finish(2, middleCommit, h.secondDrag);
  const middle = h.records.get(h.firstRecord.key);
  const parked = { id: 3, armed: true, pageId: 'page',
    latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.secondDrag.compositionSurface,
    releaseRuntime: h.runtime };
  h.context.park(parked, middle, parked.latest);
  assert.equal(h.context.cancel(parked), middle);
  assert.equal(middle.parkedSuccessor, null);
  // A compatible successor takes the live raster (as updateNativeDragComposition does).
  const compatible = { id: 4, compositionOverlay: middle.overlay, transferredHeldComposition: middle };
  middle.drag.compositionTransferred = true;
  h.records.delete(middle.key);
  h.runtime.engine.revision = 2;
  resolveMiddle(true);
  await new Promise(resolve => setImmediate(resolve));
  h.handoff.coverage('page', { required: true, covered: true, revision: 2 });
  assert.equal(middle.closed, true);
  assert.equal(h.destroyed(), 0, 'the compatible successor still shows this overlay');
  assert.equal(compatible.compositionOverlay, middle.overlay);
});

test('parked successor rejection restores an accepted middle hold until its own paint', async () => {
  const h = harness();
  h.runtime.engine.revision = 2;
  h.context.finish(2, Promise.resolve(true), h.secondDrag);
  await new Promise(resolve => setImmediate(resolve));
  const middle = h.records.get(h.firstRecord.key);
  const newest = { armed: true, pageId: 'page', latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.secondDrag.compositionSurface };
  h.context.park(newest, middle, newest.latest);
  assert.equal(h.context.cancel(newest), middle);
  assert.equal(h.secondDrag.compositionTransferred, false);
  assert.equal(h.records.get(h.firstRecord.key), middle);
  assert.equal(h.destroyed(), 0);
  h.handoff.coverage('page', { required: true, covered: true, revision: 2 });
  assert.equal(h.destroyed(), 1);
});

test('a closed original hold is skipped and the last parked owner destroys once', () => {
  const h = harness();
  h.records.set(h.firstRecord.key, h.firstRecord);
  const last = { armed: true, pageId: 'page', latest: { pageId: 'page', x: 60, y: 20 },
    compositionKey: h.firstRecord.key, compositionSurface: h.firstDrag.compositionSurface };
  h.context.park(last, h.firstRecord, last.latest);
  h.firstHold.reject();
  assert.equal(h.firstRecord.closed, true);
  assert.equal(h.destroyed(), 0, 'transferred A cannot destroy last owner’s overlay');
  assert.equal(h.context.cancel(last), null);
  assert.equal(h.destroyed(), 1);
});
