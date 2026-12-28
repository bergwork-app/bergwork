import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { hasLivePdfCompositionRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-identity.js';

// A drag right after a text edit: at pointer down the page still shows the revision before the commit, so the
// composition gate refuses the gesture's request. The drag asks again while it moves (at most every 100 ms) and
// shows the composition of the current revision once the gate admits it; before, it stayed a DOM draft.
const source = readFileSync(new URL(
  '../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8')
  .replace(/^export /gmu, '').replace(/\r\n/gu, '\n');
const start = source.indexOf('function startNativeDragComposition(');
const end = source.indexOf('\nfunction setNativeDragCompositionPrepared(', start);
const updateStart = source.indexOf('function updateNativeDragComposition(', end);
const updateEnd = source.indexOf('\n// The drop may have moved the box back', updateStart);
assert.ok(start > 0 && end > start && updateStart > end && updateEnd > updateStart);

function harness(admit) {
  let now = 1000;
  const calls = [];
  const lease = { promise: new Promise(() => {}), onSharp() {} };
  const surface = { isConnected: true, pdfReleaseRuntime: { engine: {} }, pdfDragCompositionLoader(sourceId, kind) {
    calls.push([sourceId, kind, now]);
    return admit(now) ? lease : null;
  } };
  const drag = { element: { closest: () => surface } };
  const context = {
    Date: { now: () => now },
    hasLivePdfCompositionRuntime,
    heldDragCompositions: () => new Map(),
    dragCrossesPage: () => false,
    setNativeDragCompositionPrepared(current, prepared) { current.compositionDestinationPrepared = prepared; return prepared; },
    updateDragDestinationOutline: () => true,
  };
  vm.runInNewContext(`${source.slice(start, end)}\n${source.slice(updateStart, updateEnd)}
this.start = startNativeDragComposition; this.update = updateNativeDragComposition;`, context);
  return { calls, lease, drag, context, advance: ms => { now += ms; } };
}

test('a refused gesture composition is requested again while the drag moves, until the gate admits it', () => {
  const { calls, lease, drag, context, advance } = harness(now => now >= 1250);
  context.start(drag, 'text', { pageId: 'page', x: 10, y: 20, w: 50, h: 12 }, 'text:7');
  assert.equal(calls.length, 1);
  assert.equal(drag.compositionLease, undefined);
  drag.armed = true;
  context.update(drag, { pageId: 'page', x: 12, y: 22 });
  assert.equal(calls.length, 1, 'not again within 100 ms');
  advance(120);
  context.update(drag, { pageId: 'page', x: 14, y: 24 });
  assert.equal(calls.length, 2, 'asked again after 100 ms, still refused');
  advance(150);
  context.update(drag, { pageId: 'page', x: 16, y: 26 });
  assert.equal(calls.length, 3);
  assert.equal(drag.compositionLease, lease, 'the admitted request is the gesture lease');
  assert.deepEqual({ ...drag.compositionOrigin }, { x: 10, y: 20 }, 'origin stays the source at pointer down');
  advance(500);
  context.update(drag, { pageId: 'page', x: 18, y: 28 });
  assert.equal(calls.length, 3, 'no request once a lease exists');
});

test('a finished or cancelled drag does not ask again', () => {
  for (const flag of ['completed', 'cancelled']) {
    const { calls, drag, context, advance } = harness(() => false);
    context.start(drag, 'text', { pageId: 'page', x: 10, y: 20, w: 50, h: 12 }, 'text:7');
    drag.armed = true;
    drag[flag] = true;
    advance(500);
    context.update(drag, { pageId: 'page', x: 14, y: 24 });
    assert.equal(calls.length, 1, flag);
  }
});

test('an admitted gesture composition is never requested twice', () => {
  const { calls, drag, context, advance } = harness(() => true);
  context.start(drag, 'text', { pageId: 'page', x: 10, y: 20, w: 50, h: 12 }, 'text:7');
  drag.armed = true;
  advance(500);
  context.update(drag, { pageId: 'page', x: 14, y: 24 });
  assert.equal(calls.length, 1);
});

test('a request the worker refused as invalid (inspection older than the commit) is asked again', async () => {
  let now = 1000;
  const calls = [];
  const invalid = { promise: Promise.resolve(null), requestInvalid: true, onSharp() {} };
  const good = { promise: new Promise(() => {}), onSharp() {} };
  const surface = { isConnected: true, pdfReleaseRuntime: { engine: {} }, pdfDragCompositionLoader() {
    calls.push(now);
    return calls.length === 1 ? invalid : good;
  } };
  const drag = { element: { closest: () => surface } };
  const context = {
    Date: { now: () => now }, hasLivePdfCompositionRuntime,
    heldDragCompositions: () => new Map(), dragCrossesPage: () => false,
    setNativeDragCompositionPrepared(current, prepared) { current.compositionDestinationPrepared = prepared; return prepared; },
    updateDragDestinationOutline: () => true,
  };
  vm.runInNewContext(`${source.slice(start, end)}\n${source.slice(updateStart, updateEnd)}
this.start = startNativeDragComposition; this.update = updateNativeDragComposition;`, context);
  context.start(drag, 'text', { pageId: 'page', x: 10, y: 20, w: 50, h: 12 }, 'text:7');
  assert.equal(drag.compositionLease, invalid);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drag.compositionLease, null, 'the invalid lease is dropped');
  assert.equal(drag.compositionOutcome, undefined, 'an invalid request is not the drag outcome');
  drag.armed = true;
  now += 120;
  context.update(drag, { pageId: 'page', x: 14, y: 24 });
  assert.equal(calls.length, 2);
  assert.equal(drag.compositionLease, good);
});
