import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Exercise the actual page loader's entry lifecycle. The only substitution is
// the engine transport Promise, so cancellation must pass through the same
// entry.cancel()/finally path used after a real PDFium reply.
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

function sourceFunction(name) {
  const start = shell.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing ${name}`);
  const open = shell.indexOf('{', start);
  let depth = 0;
  for (let offset = open; offset < shell.length; offset++) {
    if (shell[offset] === '{') depth++;
    else if (shell[offset] === '}' && --depth === 0) return shell.slice(start, offset + 1);
  }
  throw new Error(`unterminated ${name}`);
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness() {
  const pending = deferred();
  const calls = { render: [], cancel: [], closed: 0, reservationReleased: 0 };
  const window = { __fernworkPdfDebug: true, devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }) };
  const surface = {
    isConnected: true,
    pdfActiveDragPointers: new Set([79]),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 460, bottom: 330, width: 460 }),
  };
  const engine = { sessionId: 'session-1', revision: 0,
    renderDragComposition: payload => { calls.render.push(payload); return pending.promise; },
    cancelRender: jobId => { calls.cancel.push(jobId); return Promise.resolve(); } };
  const runtime = { engine, pageInspections: new Map([['page-1', { pageEpoch: 0 }]]),
    compositionBytes: 0, compositionReservedBytes: 0 };
  const ref = { current: null };
  let sequence = 0;
  const cancelDragCompositionEntry = new Function(
    `${sourceFunction('cancelDragCompositionEntry')}\nreturn cancelDragCompositionEntry;`)();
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
  const dragCompositionMemoryLimit = new Function(
    `${sourceFunction('dragCompositionMemoryLimit')}\nreturn dragCompositionMemoryLimit;`)();
  const dragCompositionRetainedBytes = new Function(
    `${sourceFunction('dragCompositionRetainedBytes')}\nreturn dragCompositionRetainedBytes;`)();
  const load = compile(surface, { id: 'page-1', sourceIndex: 0, rotation: 0 },
    { width: 460, height: 330 }, 1, runtime,
    { current: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 460, bottom: 330 }) } },
    ref, { recordRefusal() {}, clear() {} }, '|', [], [], false,
    () => new Map(), () => 'image:source', value => value,
    () => `job-${++sequence}`,
    async () => ({ close: () => calls.closed++ }),
    (owner, entry, notify) => {
      calls.reservationReleased++;
      owner.compositionReservedBytes = Math.max(0, owner.compositionReservedBytes - entry.reservedBytes);
      entry.reservedBytes = 0;
      notify();
    }, () => {}, cancelDragCompositionEntry, dragCompositionMemoryLimit, dragCompositionRetainedBytes, 2, 128, window, performance);
  const entry = load('source', 'image', { x: 72, y: 30, w: 94, h: 61,
    stableId: 'native-image' }, { caller: 'gesture', gesture: true });
  assert.ok(entry, 'the real loader must admit the pointer request');
  assert.equal(calls.render.length, 1);
  return { pending, calls, window, surface, engine, runtime, ref, entry };
}

function result(h, previewKind) {
  return { previewKind, reason: previewKind === 'outline' ? 'unproven-upper-paint' : '',
    revision: 0, pageIndex: 0, pageEpoch: 0, jobId: h.entry.jobId,
    width: 1, height: 1, scale: 1, timing: { rawBytes: 12 },
    belowPixels: new Uint8Array([255, 255, 255, 255]),
    spritePixels: new Uint8Array([255, 0, 0, 255]),
    upperPixels: new Uint8Array([0, 0, 0, 0]) };
}

for (const kind of ['raster', 'outline', 'rejection']) {
  test(`settled ${kind} preview cleans locally without a late worker cancel`, async () => {
    const h = harness();
    if (kind === 'rejection') h.pending.reject(Object.assign(new Error('preview failed'),
      { code: 'preview-rejected' }));
    else h.pending.resolve(result(h, kind));
    await h.entry.promise;
    assert.equal(h.calls.reservationReleased, 1, 'the original render Promise settled');
    assert.equal(h.entry.settled, true);
    assert.equal(h.ref.current, h.entry);
    h.entry.cancel();
    assert.equal(h.entry.cancelled, true);
    assert.equal(h.ref.current, null);
    assert.deepEqual(h.calls.cancel, [], 'settled work has no worker job left to cancel');
    h.entry.cancel();
    assert.deepEqual(h.calls.cancel, [], 'repeated local cleanup stays idempotent');
    if (kind === 'raster') {
      assert.equal(h.calls.closed, 3, 'decoded preview bitmaps are released locally');
      assert.equal(h.runtime.compositionBytes, 0);
    }
  });
}

test('pending native preview sends exactly one worker cancellation and settles its reservation', async () => {
  const h = harness();
  h.entry.cancel();
  assert.deepEqual(h.calls.cancel, [h.entry.jobId]);
  assert.equal(h.entry.cancelled, true);
  assert.equal(h.ref.current, null);
  h.entry.cancel();
  assert.deepEqual(h.calls.cancel, [h.entry.jobId]);
  h.pending.reject(new Error('cancelled by worker'));
  await h.entry.promise;
  assert.equal(h.calls.reservationReleased, 1);
  assert.equal(h.entry.settled, true);
  assert.deepEqual(h.calls.cancel, [h.entry.jobId],
    'the worker reply/finally must not post a second cancellation');
});
