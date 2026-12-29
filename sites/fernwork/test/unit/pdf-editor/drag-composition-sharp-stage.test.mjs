import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// PDF-F56: where the sharp drag preview costs more than the old quick one, the page loader prepares the quick raster
// first (as fast as before) and a sharp stage after it, which replaces the pixels in place. Exercises the actual
// loader; only the engine transport and bitmap decoding are substituted.
const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8').replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '');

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

function harness({ zoom = 4, devicePixelRatio = 2 } = {}) {
  const replies = [];
  const calls = { render: [], cancel: [], closed: 0, reservationReleased: 0 };
  const window = { __fernworkPdfDebug: true, devicePixelRatio, matchMedia: () => ({ matches: false }) };
  const surface = {
    isConnected: true,
    pdfActiveDragPointers: new Set([79]),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 460 * zoom, bottom: 330 * zoom, width: 460 * zoom }),
  };
  const engine = { sessionId: 'session-1', revision: 0,
    renderDragComposition: payload => {
      calls.render.push(payload);
      const reply = deferred();
      replies.push(reply);
      return reply.promise;
    },
    cancelRender: jobId => { calls.cancel.push(jobId); return Promise.resolve(); } };
  const runtime = { engine, pageInspections: new Map([['page-1', { pageEpoch: 0 }]]),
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
    'PDF_MAX_RENDER_SCALE',
    'window', 'performance', `${loaderSource}\nreturn surface.pdfDragCompositionLoader;`);
  const load = compile(surface, { id: 'page-1', sourceIndex: 0, rotation: 0 },
    { width: 460, height: 330 }, zoom, runtime,
    { current: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }) } },
    ref, { recordRefusal() {}, clear() {} }, '||links', [], [], true,
    () => new Map(), () => 'image:source', value => value,
    () => `job-${++sequence}`,
    async (_pixels, width, height) => ({ width, height, close: () => calls.closed++ }),
    (owner, entry, notify) => {
      calls.reservationReleased++;
      const released = Number(entry.reservedBytes) || 0;
      owner.compositionReservedBytes = Math.max(0, owner.compositionReservedBytes - released);
      entry.reservedBytes = 0;
      if (released) notify();
    }, () => {}, cancelDragCompositionEntry, dragCompositionMemoryLimit, dragCompositionRetainedBytes, 2, 128, window, performance);
  const entry = load('source', 'image', { x: 72, y: 30, w: 94, h: 61, stableId: 'native-image' },
    { caller: 'gesture', gesture: true });
  assert.ok(entry);
  return { replies, calls, window, runtime, ref, entry };
}

function raster(jobId, scale) {
  return { previewKind: 'raster', reason: '', revision: 0, pageIndex: 0, pageEpoch: 0, jobId,
    width: 2, height: 2, spriteWidth: 1, spriteHeight: 1, upperWidth: 1, upperHeight: 1, scale,
    bounds: { x: 0, y: 0, width: 460, height: 330 }, spriteBounds: { x: 72, y: 30, width: 94, height: 61 },
    sourceBounds: { x: 72, y: 30, width: 94, height: 61 }, timing: { rawBytes: 1024 },
    belowPixels: new Uint8Array(16), spritePixels: new Uint8Array(4), upperPixels: new Uint8Array(4) };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
// raster(): 1024 raw bytes, plus the overlay's crop-sized below and sprite canvases (2 x 2) and the 1 x 1 upper one.
const RETAINED = 1024 + 16 + 16 + 4;

test('the quick raster comes first at the old scale, then a sharp stage replaces it in place', async () => {
  const h = harness();
  assert.equal(h.calls.render.length, 1);
  assert.equal(h.calls.render[0].scale, 4, 'quick: min(4, zoom x min(DPR, 1.5))');
  assert.equal(h.calls.render[0].stage, undefined);
  h.replies[0].resolve(raster(h.entry.jobId, 4));
  const quick = await h.entry.promise;
  assert.equal(quick.previewKind, 'raster');
  assert.equal(quick.scale, 4);
  assert.equal(h.calls.render.length, 2, 'the sharp stage starts once the quick one is decoded');
  assert.equal(h.calls.render[1].scale, 8, 'sharp: zoom x DPR');
  assert.deepEqual(h.calls.render.map(request => request.linkOutlines), [true, true]);
  assert.equal(h.calls.render[1].stage, 'sharp');
  assert.equal(h.calls.render[1].jobId, `${h.entry.jobId}-sharp`);
  assert.ok(h.calls.render[1].maxRawBytes > 2 * 1024 * 1024, 'the quick reservation was returned first');
  assert.ok(h.calls.render[1].maxRawBytes >= h.calls.render[0].maxRawBytes,
    'the quick stage\'s memory counts as free for the stage that replaces it');
  assert.equal(h.window.__fernworkPdfDragPreview.sharpPending, true);
  const upgrades = [];
  h.entry.onSharp(preview => upgrades.push(preview));
  h.replies[1].resolve(raster(`${h.entry.jobId}-sharp`, 8));
  await settle(); await settle(); await settle();
  assert.equal(upgrades.length, 1);
  assert.equal(upgrades[0].scale, 8);
  assert.equal(upgrades[0].jobId, h.entry.jobId, 'the sharp preview keeps the preparation identity');
  assert.equal(h.entry.sharpPreview, upgrades[0]);
  assert.equal(h.window.__fernworkPdfDragPreview.stage, 'sharp');
  assert.equal(h.window.__fernworkPdfDragPreview.sharpPending, false);
  assert.equal(h.runtime.compositionReservedBytes, 0);
  assert.equal(h.calls.closed, 3, 'the quick bitmaps are released once the sharp ones are shown');
  assert.equal(h.runtime.compositionBytes, RETAINED, 'only the sharp stage stays counted');
  const late = [];
  h.entry.onSharp(preview => late.push(preview));
  assert.equal(late.length, 1, 'a later drag gets the sharp preview at once');
  h.entry.cancel();
  assert.equal(h.calls.closed, 6, 'both stages\' bitmaps close with the entry');
  assert.equal(h.runtime.compositionBytes, 0);
});

test('cancelling during the sharp stage cancels its worker job and drops its result', async () => {
  const h = harness();
  h.replies[0].resolve(raster(h.entry.jobId, 4));
  await h.entry.promise;
  const upgrades = [];
  h.entry.onSharp(preview => upgrades.push(preview));
  h.entry.cancel();
  assert.deepEqual(h.calls.cancel, [`${h.entry.jobId}-sharp`]);
  h.replies[1].resolve(raster(`${h.entry.jobId}-sharp`, 8));
  await settle(); await settle(); await settle();
  assert.equal(upgrades.length, 0);
  assert.equal(h.runtime.compositionBytes, 0);
  assert.equal(h.runtime.compositionReservedBytes, 0);
});

test('one stage where the sharp scale is no dearer than the quick one (100 %, DPR 1)', async () => {
  const h = harness({ zoom: 1, devicePixelRatio: 1 });
  assert.equal(h.calls.render[0].scale, 1);
  h.replies[0].resolve(raster(h.entry.jobId, 1));
  await h.entry.promise;
  await settle();
  assert.equal(h.calls.render.length, 1);
  assert.equal(h.window.__fernworkPdfDragPreview.stage, 'sharp');
});

test('a sharp stage the budget leaves no sharper is dropped and the quick raster stays', async () => {
  const h = harness();
  h.replies[0].resolve(raster(h.entry.jobId, 4));
  await h.entry.promise;
  const upgrades = [];
  h.entry.onSharp(preview => upgrades.push(preview));
  h.replies[1].resolve(raster(`${h.entry.jobId}-sharp`, 3.2));
  await settle(); await settle(); await settle();
  assert.equal(upgrades.length, 0);
  assert.equal(h.entry.sharpPreview, null);
  assert.equal(h.calls.closed, 3, 'the useless sharp bitmaps close at once');
  assert.equal(h.runtime.compositionBytes, RETAINED, 'the quick stage stays counted');
  assert.equal(h.window.__fernworkPdfDragPreview.sharpPending, false);
});
