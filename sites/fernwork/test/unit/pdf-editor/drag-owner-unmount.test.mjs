import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/page-drop-target.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = source.indexOf('\n}\n', start);
  assert.ok(end > start, `${name} has a complete body`);
  return source.slice(start, end + 2);
}

function lifecycleHarness() {
  const events = [];
  const heldRecords = new Map();
  // Umbau U2d1: the drafts a cancelled drag held in the text-object stores (owner: the drag).
  const clearedDrafts = [];
  let unmount = null;
  const create = new Function('interactionDraftRuntime', 'endCrossPageElementDrag',
    'endAtomicDragGesture', 'heldDragCompositions', 'cancelAnimationFrame', 'window', 'useEffect',
    'textObjectStores', 'openPdfDrags',
    `${functionSource('disposePdfDragReprojection')}\n${functionSource('releasePdfDragPointer')}\n` +
    `${functionSource('cancelActivePdfDrag')}\n${functionSource('disposeUnmountedPdfDrag')}\n` +
    `${functionSource('useCancelPdfDragOnUnmount')}\n${functionSource('cancelNativeDragComposition')}\n` +
    'return { useCancelPdfDragOnUnmount, disposeUnmountedPdfDrag };');
  const lifecycle = create(
    { end: (id, options) => events.push(['draft', id, options.commit]) },
    sheet => events.push(['cross-page', sheet]),
    drag => events.push(['atomic-exit', drag.id]),
    () => heldRecords,
    frame => events.push(['frame', frame]),
    { clearTimeout: timer => events.push(['long-press', timer]) },
    factory => { unmount = factory(); },
    { clearOwner: drag => { clearedDrafts.push(drag.id); return 0; } },
    new Set(),
  );
  return { ...lifecycle, events, heldRecords, clearedDrafts, unmount: () => unmount?.() };
}

test('every drag-owning object installs the shared unmount cancellation', () => {
  const owners = [
    'TextItem', 'TextEditObject', 'ImageRegion', 'ImageEditObject',
    'NativePdfObject', 'AnnotationObject', 'MultiSelectionBox',
  ];
  for (const owner of owners) {
    const start = source.indexOf(`function ${owner}(`);
    assert.ok(start >= 0, `${owner} exists`);
    assert.match(source.slice(start, start + 1600),
      /const dragRef = useRef\(null\);\s*useCancelPdfDragOnUnmount\(dragRef\);/u,
      `${owner} cancels an armed gesture when its hit node unmounts`);
  }
});

test('unmount ends a live draft, atomic gesture and visual lease exactly once', () => {
  const harness = lifecycleHarness();
  const drag = {
    id: 7, sheet: 'page-one', frame: 8, longPressTimer: 9,
    compositionLease: { cancel: () => harness.events.push(['lease']) },
    compositionOverlay: { destroy: () => harness.events.push(['overlay']) },
    compositionFallbackOutline: { destroy: () => harness.events.push(['outline']) },
  };
  const dragRef = { current: drag };
  harness.useCancelPdfDragOnUnmount(dragRef);
  harness.unmount();
  harness.unmount();
  assert.equal(dragRef.current, null);
  assert.equal(drag.cancelled, true);
  assert.deepEqual(harness.events, [
    ['long-press', 9], ['draft', 7, false], ['atomic-exit', 7],
    ['lease'], ['overlay'], ['outline'], ['frame', 8], ['cross-page', 'page-one'],
  ]);
  assert.deepEqual(harness.clearedDrafts, [7]);
});

test('unmounting a successor returns the prior held composition without destroying it', () => {
  const harness = lifecycleHarness();
  const previous = { key: 'image:one', closed: false, drag: { compositionTransferred: true },
    overlay: { restore: () => { harness.events.push(['restore']); return true; } } };
  const drag = {
    id: 3, compositionSurface: { isConnected: true },
    transferredHeldComposition: previous, transferredOverlayState: { dx: 12 },
    compositionOverlay: { destroy: () => harness.events.push(['wrong-overlay-destroy']) },
    compositionLease: { cancel: () => harness.events.push(['wrong-lease-cancel']) },
  };
  const dragRef = { current: drag };
  harness.useCancelPdfDragOnUnmount(dragRef);
  harness.unmount();
  assert.equal(harness.heldRecords.get(previous.key), previous);
  assert.equal(previous.drag.compositionTransferred, false);
  assert.equal(dragRef.current, null);
  assert.deepEqual(harness.events, [
    ['draft', 3, false], ['atomic-exit', 3], ['restore'], ['cross-page', undefined],
  ]);
});

test('cancel releases the active pointer once and wakes a deferred capacity retry', () => {
  const harness = lifecycleHarness();
  const pointers = new Set([17]);
  const surface = { pdfActiveDragPointers: pointers,
    dispatchEvent: event => harness.events.push(['idle', event.type]) };
  const dragRef = { current: { id: 17, geometrySurface: surface } };
  harness.disposeUnmountedPdfDrag(dragRef);
  harness.disposeUnmountedPdfDrag(dragRef);
  assert.equal(pointers.size, 0);
  assert.equal(harness.events.filter(entry => entry[0] === 'idle').length, 1);
  assert.deepEqual(harness.events.at(-1), ['idle', 'fernwork:pdf-drag-idle']);
});
