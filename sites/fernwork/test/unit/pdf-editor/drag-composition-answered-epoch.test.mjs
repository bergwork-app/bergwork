import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// A drag that starts before the answer to a text edit arrives (the real dense plan: the answer comes ~1–2 s after the
// commit key, the drag ~0.3 s after it). The answer moves the worker to the commit's page epoch at once, but the
// commit holds its inspection's publication while the pointer holds the edited label (live-source-committer.js), so
// the page inspection keeps the epoch before the commit for the whole drag. The loader asked with that epoch and the
// worker refused every ask as invalid (renderSessionDragComposition); the drag stayed a DOM draft. It asks with the
// epoch of the engine's last answer for the page; the worker composes its own objects at that epoch and revision,
// and the gate decides as before, so the image shows the edited label or nothing. Exercises the actual loader.
const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8').replace(/\r\n/gu, '\n');

function sourceBetween(startMarker, endMarker) {
  const start = shell.indexOf(startMarker);
  const end = shell.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `could not extract ${startMarker}`);
  return shell.slice(start, end);
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness({ zoom = 1, devicePixelRatio = 1, inspectedEpoch = 0, answeredEpoch = 0, revision = 0,
  companion = null } = {}) {
  const replies = [];
  const calls = { render: [], cancel: [], closed: 0, reservationReleased: 0 };
  const window = { __fernworkPdfDebug: true, devicePixelRatio, matchMedia: () => ({ matches: false }) };
  const surface = {
    isConnected: true,
    pdfActiveDragPointers: new Set([79]),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 460 * zoom, bottom: 330 * zoom, width: 460 * zoom }),
  };
  const engine = { sessionId: 'session-1', revision,
    pageEpoch: pageId => (pageId === 'page-1' ? answeredEpoch : 0),
    renderDragComposition: payload => {
      calls.render.push(payload);
      const reply = deferred();
      replies.push(reply);
      return reply.promise;
    },
    cancelRender: jobId => { calls.cancel.push(jobId); return Promise.resolve(); } };
  const runtime = { engine, pageInspections: new Map([['page-1', { pageEpoch: inspectedEpoch }]]),
    compositionBytes: 0, compositionReservedBytes: 0 };
  const ref = { current: null };
  let sequence = 0;
  const cancelDragCompositionEntry = new Function(
    `${sourceBetween('function cancelDragCompositionEntry(', 'function fontProgramTraits(')}
return cancelDragCompositionEntry;`)();
  const dragCompositionMemoryLimit = new Function(
    `${sourceBetween('function dragCompositionMemoryLimit(', 'function dragCompositionRetainedBytes(')}
return dragCompositionMemoryLimit;`)();
  const dragCompositionRetainedBytes = new Function(
    `${sourceBetween('function dragCompositionRetainedBytes(', 'async function rgbaPreviewImageBitmap(')}
return dragCompositionRetainedBytes;`)();
  const loaderSource = sourceBetween(
    // Pendel: the loader lives in prewarmDragCompositionEffect (module level, two spaces in).
    '  surface.pdfDragCompositionLoader = (sourceId, targetKind, edit,',
    '  return () => {\n    dragCompositionRequestRef.current?.cancel();',
  );
  const compile = new Function('surface', 'page', 'pageSize', 'zoom', 'pdfiumRuntime',
    'viewportRef', 'dragCompositionRequestRef', 'compositionCapacityRetry',
    'hiddenVisibilityKey', 'hiddenNativeStableIds', 'hiddenAnnotationObjectNumbers', 'linkOutlines',
    'heldDragCompositions', 'atomicDragTargetId', 'normalizedDelta', 'uid',
    'rgbaPreviewImageBitmap', 'releaseDragCompositionReservation',
    'notifyCompositionCapacityReleased', 'cancelDragCompositionEntry',
    'dragCompositionMemoryLimit', 'dragCompositionRetainedBytes', 'PDF_MAX_RENDER_DEVICE_PIXEL_RATIO',
    'PDF_MAX_RENDER_SCALE', 'liveObjectDescriptor', 'underlineCompanionOfText',
    'window', 'performance', `${loaderSource}\nreturn surface.pdfDragCompositionLoader;`);
  const load = compile(surface, { id: 'page-1', sourceIndex: 0, rotation: 0 },
    { width: 460, height: 330 }, zoom, runtime,
    { current: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }) } },
    ref, { recordRefusal() {}, clear() {} }, '|', [], [], false,
    () => new Map(), () => 'image:source', value => value,
    () => `job-${++sequence}`,
    async (_pixels, width, height) => ({ width, height, close: () => calls.closed++ }),
    (owner, entry, notify) => {
      calls.reservationReleased++;
      const released = Number(entry.reservedBytes) || 0;
      owner.compositionReservedBytes = Math.max(0, owner.compositionReservedBytes - released);
      entry.reservedBytes = 0;
      if (released) notify();
    }, () => {}, cancelDragCompositionEntry, dragCompositionMemoryLimit, dragCompositionRetainedBytes, 2, 128,
    (inspection, stableId) => (inspection && stableId === 'native-label' ? { stableId, typeName: 'text' } : null),
    (text, objects) => (text && Array.isArray(objects) ? companion : null), window, performance);
  const ask = () => load('source', 'text', { x: 72, y: 30, w: 94, h: 61, stableId: 'native-label' },
    { caller: 'gesture', gesture: true });
  return { replies, calls, window, runtime, ref, ask, engine };
}

function raster(jobId, scale, { revision = 0, pageEpoch = 0 } = {}) {
  return { previewKind: 'raster', reason: '', revision, pageIndex: 0, pageEpoch, jobId,
    width: 2, height: 2, spriteWidth: 1, spriteHeight: 1, upperWidth: 1, upperHeight: 1, scale,
    bounds: { x: 0, y: 0, width: 460, height: 330 }, spriteBounds: { x: 72, y: 30, width: 94, height: 61 },
    sourceBounds: { x: 72, y: 30, width: 94, height: 61 }, timing: { rawBytes: 1024 },
    belowPixels: new Uint8Array(16), spritePixels: new Uint8Array(4), upperPixels: new Uint8Array(4) };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('a drag before the inspection caught up with the answered commit asks with the commit\'s page epoch', async () => {
  const h = harness({ inspectedEpoch: 3, answeredEpoch: 4, revision: 7 });
  const entry = h.ask();
  assert.ok(entry, 'admitted');
  assert.equal(h.calls.render.length, 1);
  assert.equal(h.calls.render[0].pageEpoch, 4, 'the epoch the worker answered with, not the inspection\'s 3');
  h.replies[0].resolve(raster(entry.jobId, 1, { revision: 7, pageEpoch: 4 }));
  const preview = await entry.promise;
  assert.equal(preview.previewKind, 'raster');
  assert.ok(preview.belowBitmap, 'the decoded raster is kept, not dropped as stale');
  assert.equal(h.ref.current, entry);
  assert.equal(h.calls.closed, 0);
  // The inspection catches up after the drop: the same request stays the one for this source.
  h.runtime.pageInspections.set('page-1', { pageEpoch: 4 });
  assert.equal(h.ask(), entry, 'reused once the inspection holds the same epoch');
  assert.equal(h.calls.render.length, 1);
});

test('a newer answer while the request runs drops its raster', async () => {
  const h = harness({ inspectedEpoch: 3, answeredEpoch: 4, revision: 7 });
  const entry = h.ask();
  h.engine.revision = 8;
  h.replies[0].resolve(raster(entry.jobId, 1, { revision: 7, pageEpoch: 4 }));
  await entry.promise;
  await settle();
  assert.equal(entry.cancelled, true, 'stale: another commit answered');
  assert.equal(h.calls.closed, 3, 'its bitmaps are closed');
});

test('without a newer answer the inspection\'s epoch is asked for, as before', () => {
  for (const [inspectedEpoch, answeredEpoch] of [[2, 2], [5, 0]]) {
    const h = harness({ inspectedEpoch, answeredEpoch });
    h.ask();
    assert.equal(h.calls.render[0].pageEpoch, inspectedEpoch);
  }
});

test('a text with a separate Word underline names it, so the sprite carries the line (separate-underline-follows-live-drag)', () => {
  const plain = harness();
  plain.ask();
  assert.equal(plain.calls.render[0].companionStableIds, undefined, 'a text without a line asks as before');
  const lined = harness({ companion: { stableId: 'native-line', typeName: 'path' } });
  const entry = lined.ask();
  assert.deepEqual(lined.calls.render[0].companionStableIds, ['native-line']);
  assert.match(entry.keyBase, /native-line/, 'a preparation without the line is not reused for it');
});

test('a page without an inspection asks nothing', () => {
  const h = harness({ answeredEpoch: 4 });
  h.runtime.pageInspections.delete('page-1');
  assert.equal(h.ask(), null);
  assert.equal(h.calls.render.length, 0);
});
