import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  isStalePageReinspection, pageReinspectionDelay, SERIES_PAGE_REINSPECTION_DELAYS_MS,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/post-commit-inspection.js';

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

// Pendel: the drag-idle effect's body is watchPageDragIdleEffect; the effect itself is one line in PdfPageContent.
const capacityListener = `${sourceBetween('function watchPageDragIdleEffect(', 'function registerPageRepaintEffect(')}
${sourceBetween('  useLayoutEffect(() => watchPageDragIdleEffect(', '\n')}`;
const queueWakeSource = sourceBetween(
  'function registerSelectionPrewarmWake(',
  'function notifyCompositionCapacityReleased(',
);
const repaintWakeSource = `${sourceBetween('function registerPageRepaintEffect(', 'function handOffCreatedPaintEffect(')}
${sourceBetween('  useLayoutEffect(() => registerPageRepaintEffect(', '\n')}`;
const prewarmBlocker = sourceBetween(
  'function selectionPrewarmBlocked(',
  // Umbau U5b3: setNativeDragCompositionPrepared, which followed, moved into interaction/native-drag-composition.js.
  'function fontProgramTraits(',
);
const ordinaryPrewarm = sourceBetween(
  '  // Selection preparation runs before the next pointer gesture.',
  '  useEffect(() => {\n    // A refused selection gets one new chance',
);
const loaderSource = sourceBetween(
  // Pendel: the loader lives in prewarmDragCompositionEffect (module level, two spaces in).
  '  surface.pdfDragCompositionLoader = (sourceId, targetKind, edit,',
  '  return () => {\n    dragCompositionRequestRef.current?.cancel();',
);

test('an unmounted page surface cannot enter either prewarm effect', () => {
  const blocked = new Function('heldDragCompositions',
    `${prewarmBlocker}\nreturn selectionPrewarmBlocked;`)(() => new Map());
  assert.equal(blocked(null, {}, 'image:source'), true);
});

test('actual composition loader admits gestures but an active prewarm has no lease side effects', async () => {
  const calls = { renders: [], cancels: [] };
  const window = { __fernworkPdfDebug: true, devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }) };
  const surface = {
    pdfActiveDragPointers: new Set([7401]),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 460, bottom: 330, width: 460 }),
  };
  const engine = { sessionId: 'session-1', revision: 0,
    renderDragComposition: payload => {
      calls.renders.push(payload);
      return Promise.resolve({ previewKind: 'outline', reason: 'unproven-annotation-appearance',
        jobId: payload.jobId, revision: 0, pageEpoch: 0, pageIndex: 0 });
    },
    cancelRender: jobId => { calls.cancels.push(jobId); return Promise.resolve(); },
  };
  const runtime = { engine, pageInspections: new Map([['page-1', { pageEpoch: 0 }]]),
    compositionBytes: 0, compositionReservedBytes: 0 };
  const dragCompositionRequestRef = { current: null };
  const page = { id: 'page-1', sourceIndex: 0, rotation: 0 };
  const pageSize = { width: 460, height: 330 };
  const cancelDragCompositionEntry = new Function('heldDragCompositions',
    `${prewarmBlocker}\nreturn cancelDragCompositionEntry;`)(() => new Map());
  let nextJob = 0;
  const compile = new Function('surface', 'page', 'pageSize', 'zoom', 'pdfiumRuntime',
    'viewportRef', 'dragCompositionRequestRef', 'compositionCapacityRetry',
    'hiddenVisibilityKey', 'hiddenNativeStableIds', 'hiddenAnnotationObjectNumbers', 'linkOutlines',
    'heldDragCompositions', 'atomicDragTargetId',
    'normalizedDelta', 'uid', 'rgbaPreviewImageBitmap',
    'releaseDragCompositionReservation', 'notifyCompositionCapacityReleased',
    'cancelDragCompositionEntry',
    'dragCompositionMemoryLimit', 'dragCompositionRetainedBytes', 'PDF_MAX_RENDER_DEVICE_PIXEL_RATIO',
    'PDF_MAX_RENDER_SCALE',
    'window', 'performance', `${loaderSource}\nreturn surface.pdfDragCompositionLoader;`);
  const memoryLimit = sourceBetween('function dragCompositionMemoryLimit(', 'async function rgbaPreviewImageBitmap(');
  const dragCompositionMemoryLimit = new Function(`${memoryLimit}\nreturn dragCompositionMemoryLimit;`)();
  const retained = sourceBetween('function dragCompositionRetainedBytes(', 'async function rgbaPreviewImageBitmap(');
  const dragCompositionRetainedBytes = new Function(`${retained}\nreturn dragCompositionRetainedBytes;`)();
  const load = compile(surface, page, pageSize, 1, runtime,
    { current: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 460, bottom: 330 }) } },
    dragCompositionRequestRef, { recordRefusal() {}, clear() {} }, '|', [], [], false,
    () => new Map(), () => 'image:source', value => value,
    () => `job-${++nextJob}`, () => { throw new Error('outline must not decode pixels'); },
    (owner, entry, notify) => {
      owner.compositionReservedBytes = Math.max(0, owner.compositionReservedBytes - entry.reservedBytes);
      entry.reservedBytes = 0;
      notify();
    }, () => {}, cancelDragCompositionEntry, dragCompositionMemoryLimit, dragCompositionRetainedBytes, 2, 128, window, performance);
  const source = { x: 72, y: 30, w: 94, h: 61, stableId: 'native-image' };

  assert.equal(load('source', 'image', source, { caller: 'selection-prewarm' }), null);
  assert.equal(calls.renders.length, 0);
  assert.equal(runtime.compositionReservedBytes, 0);
  assert.equal(dragCompositionRequestRef.current, null);

  const gesture = load('source', 'image', source, { caller: 'gesture', gesture: true });
  assert.ok(gesture, 'the real pointer gesture must still get a native lease');
  assert.equal(calls.renders.length, 1);
  await gesture.promise;
  assert.equal(runtime.compositionReservedBytes, 0);

  assert.equal(load('source', 'image', { ...source, x: 72.02 },
    { caller: 'selection-prewarm' }), null);
  assert.equal(calls.renders.length, 1);
  assert.equal(calls.cancels.length, 0);
  assert.equal(dragCompositionRequestRef.current, gesture);
  assert.equal(gesture.cancelled, false);

  surface.pdfActiveDragPointers.clear();
  const movedSource = load('source', 'image', { ...source, x: 72.02 },
    { caller: 'selection-prewarm' });
  assert.ok(movedSource);
  assert.notEqual(movedSource.keyBase, gesture.keyBase,
    'a 0.02 pt native source change must not reuse the old composition');
  assert.equal(calls.renders.length, 2);
  assert.deepEqual(calls.cancels, [], 'replacing an already settled outline never cancels a dead worker job');
  await movedSource.promise;
  assert.equal(runtime.compositionReservedBytes, 0);
  assert.deepEqual(window.__fernworkPdfDragAdmissionEvents.map(event =>
    [event.caller, event.pointerActive, event.reason]), [
    ['selection-prewarm', true, 'active-pointer'],
    ['gesture', true, 'render-requested'],
    ['selection-prewarm', true, 'active-pointer'],
    ['selection-prewarm', false, 'render-requested'],
  ]);
});

test('ordinary selected-object prewarm waits for the active pointer, then prepares the current selection once on idle', () => {
  const calls = [];
  const surface = new EventTarget();
  surface.pdfActiveDragPointers = new Set([7401]);
  let drafted = false;
  surface.querySelector = () => ({ closest: () => drafted ? {} : null });
  surface.pdfDragCompositionLoader = (...args) => calls.push(args);
  const pageRef = { current: surface };
  const page = { id: 'page-1' };
  const pdfiumRuntime = { selectionPrewarmWakeListeners: new Set() };
  const holds = new Map();
  const compositionCapacityRetry = { capacityReleased: () => false, clear() {} };
  const queueWake = new Function(`${queueWakeSource}\nreturn {
    registerSelectionPrewarmWake, notifySelectionPrewarmQueueChange };`)();
  let capacityTick = 0;
  let idleTick = 0;
  let selected = [{ pageId: page.id, sourceId: 'image-current', type: 'imageRegion',
    item: { x: 72, y: 30, w: 94, h: 61 } }];
  const compile = new Function('useLayoutEffect', 'useEffect', 'pageRef',
    'compositionCapacityRetry', 'setCompositionCapacityTick', 'setPrewarmIdleTick',
    'registerCompositionCapacityListener', 'registerSelectionPrewarmWake',
    'pdfiumRuntime', 'highResTilesEnabled',
    'tilesCoverViewport', 'selectionEntries', 'selected', 'page',
    'predictedSourceEditFromElement', 'zoom', 'pdfiumRevision',
    'hiddenVisibilityKey', 'compositionCapacityTick', 'prewarmIdleTick',
    'heldDragCompositions', 'CSS',
    // Umbau U2c3: the effect fills a text selection's line and edit by key; an image selection passes unchanged.
    'textSelectionEntry', 'doc',
    `${prewarmBlocker}\n${capacityListener}\n${ordinaryPrewarm}`);
  const render = () => {
    const hooks = { layout: null, ordinary: null };
    compile((callback, dependencies) => { hooks.layout = { callback, dependencies }; },
      (callback, dependencies) => { hooks.ordinary = { callback, dependencies }; },
      pageRef, compositionCapacityRetry,
      update => { capacityTick = update(capacityTick); },
      update => { idleTick = update(idleTick); },
      () => () => {}, (runtime, callback) => queueWake.registerSelectionPrewarmWake(runtime, callback),
      pdfiumRuntime, true, true,
      value => value, selected, page, edit => edit, 1, 0, '', capacityTick,
      idleTick, () => holds, { escape: value => value }, entry => entry, { id: 'doc-1' });
    assert.ok(hooks.layout && hooks.ordinary, 'both actual shell effects must be captured');
    return hooks;
  };

  const active = render();
  const cleanup = active.layout.callback();
  pdfiumRuntime.onNativeQueueChanged = () => queueWake.notifySelectionPrewarmQueueChange(pdfiumRuntime);
  let repaint;
  new Function('useLayoutEffect', 'registerAtomicPageRepaint', 'pdfiumRuntime', 'page',
    'stagedOverviewRef', 'setPageRenderRetry', 'setPrewarmIdleTick',
    'setCompositionCapacityTick', `${repaintWakeSource}`)(
    effect => effect(), (runtime, pageId, callback) => { repaint = callback; return () => {}; },
    pdfiumRuntime, page, { current: null }, () => {},
    update => { idleTick = update(idleTick); },
    update => { capacityTick = update(capacityTick); });
  assert.equal(typeof repaint, 'function');
  active.ordinary.callback();
  assert.equal(calls.length, 0,
    'a coverage-triggered ordinary prewarm must not start a worker render during pointer movement');

  selected = [{ pageId: page.id, sourceId: 'image-current-after-selection-change',
    type: 'imageRegion', item: { x: 94, y: 30, w: 94, h: 61 } }];
  const activeWithNewSelection = render();
  activeWithNewSelection.ordinary.callback();
  assert.equal(calls.length, 0,
    'a selection change during the same pointer gesture must not start a render either');

  surface.pdfActiveDragPointers.clear();
  surface.dispatchEvent(new Event('fernwork:pdf-drag-idle'));
  assert.equal(capacityTick, 1, 'the actual idle listener must schedule a prewarm recheck');
  assert.equal(idleTick, 1, 'ordinary prewarming must have its own idle tick');
  const idle = render();
  assert.notDeepEqual(idle.ordinary.dependencies, activeWithNewSelection.ordinary.dependencies,
    'the ordinary prewarm effect must depend on the idle tick');
  idle.ordinary.callback();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'image-current-after-selection-change');

  drafted = true;
  render().ordinary.callback();
  assert.equal(calls.length, 1, 'the DOM-owned draft may not be used as native source geometry');
  drafted = false;
  pdfiumRuntime.pendingCommits = new Set([{}]);
  pdfiumRuntime.onNativeQueueChanged();
  render().ordinary.callback();
  assert.equal(calls.length, 1, 'pending native commits must not start an R0 idle prewarm');
  pdfiumRuntime.pendingCommits.clear();
  pdfiumRuntime.onNativeQueueChanged();
  render().ordinary.callback();
  assert.equal(calls.length, 2, 'draining the actual queue wakes exactly one current prewarm');
  holds.set('image:image-current-after-selection-change', {});
  render().ordinary.callback();
  assert.equal(calls.length, 2, 'a held source must not start another preparation');
  holds.delete('image:image-current-after-selection-change');
  repaint();
  render().ordinary.callback();
  assert.equal(calls.length, 3, 'hold dismissal wakes one prewarm');
  drafted = true;
  render().ordinary.callback();
  drafted = false;
  repaint();
  render().ordinary.callback();
  assert.equal(calls.length, 4, 'draft removal and repaint wake one prewarm');
  cleanup();
});

const reinspectionSource = (() => {
  const runtimeSource = readFileSync(new URL(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8')
    .replace(/\r\n/gu, '\n');
  const start = runtimeSource.indexOf('export function scheduleLivePageReinspection(');
  const end = runtimeSource.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, 'could not extract scheduleLivePageReinspection');
  return runtimeSource.slice(start, end + 2).replace(/^export /u, '');
})();

test('a post-commit page inspection enters the worker before the selected object\'s drag preparation', async () => {
  // Measured on a dense plan: the preparation's quick stage is not preempted by inspectPage and held the readback
  // of the edited page ~1.25 s behind it. The preparation now starts only once that readback has settled.
  const order = [];
  const surface = new EventTarget();
  surface.pdfActiveDragPointers = new Set();
  surface.querySelector = () => ({ closest: () => null });
  surface.pdfDragCompositionLoader = sourceId => order.push(`prewarm:${sourceId}`);
  const page = { id: 'page-1', sourceIndex: 0 };
  const queueWake = new Function(`${queueWakeSource}\nreturn {
    registerSelectionPrewarmWake, notifySelectionPrewarmQueueChange };`)();
  let finishInspection;
  const pdfiumRuntime = {
    selectionPrewarmWakeListeners: new Set(),
    pendingCommits: new Set(),
    engine: { revision: 3 },
    pageReinspectionTimers: new Map(),
    ensurePageInspection: () => {
      order.push('inspect:page-1');
      return new Promise(resolve => { finishInspection = resolve; });
    },
  };
  pdfiumRuntime.onNativeQueueChanged = () => queueWake.notifySelectionPrewarmQueueChange(pdfiumRuntime);
  pdfiumRuntime.onDeferredPageInspectionSettled = () => queueWake.notifySelectionPrewarmQueueChange(
    pdfiumRuntime, { inspectionSettled: true });
  const timers = [];
  const window = {
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
    clearTimeout: () => {},
  };
  const scheduleLivePageReinspection = new Function('window', 'performance', 'canStartDeferredPageInspection',
    'isStalePageReinspection', 'pageReinspectionDelay', 'SERIES_PAGE_REINSPECTION_DELAYS_MS',
    `${reinspectionSource}\nreturn scheduleLivePageReinspection;`)(window, performance, () => true,
    isStalePageReinspection, pageReinspectionDelay, SERIES_PAGE_REINSPECTION_DELAYS_MS);
  let capacityTick = 0;
  let idleTick = 0;
  const selected = [{ pageId: page.id, sourceId: 'label', type: 'imageRegion',
    item: { x: 72, y: 30, w: 94, h: 61 } }];
  const compile = new Function('useLayoutEffect', 'useEffect', 'pageRef',
    'compositionCapacityRetry', 'setCompositionCapacityTick', 'setPrewarmIdleTick',
    'registerCompositionCapacityListener', 'registerSelectionPrewarmWake',
    'pdfiumRuntime', 'highResTilesEnabled',
    'tilesCoverViewport', 'selectionEntries', 'selected', 'page',
    'predictedSourceEditFromElement', 'zoom', 'pdfiumRevision',
    'hiddenVisibilityKey', 'compositionCapacityTick', 'prewarmIdleTick',
    'heldDragCompositions', 'CSS', 'textSelectionEntry', 'doc',
    `${prewarmBlocker}\n${capacityListener}\n${ordinaryPrewarm}`);
  const render = () => {
    const hooks = { layout: null, ordinary: null };
    compile((callback, dependencies) => { hooks.layout = { callback, dependencies }; },
      (callback, dependencies) => { hooks.ordinary = { callback, dependencies }; },
      { current: surface }, { capacityReleased: () => false, clear() {} },
      update => { capacityTick = update(capacityTick); },
      update => { idleTick = update(idleTick); },
      () => () => {}, (runtime, callback) => queueWake.registerSelectionPrewarmWake(runtime, callback),
      pdfiumRuntime, true, true,
      value => value, selected, page, edit => edit, 1, 0, '', capacityTick,
      idleTick, () => new Map(), { escape: value => value }, entry => entry, { id: 'doc-1' });
    return hooks;
  };
  const cleanup = render().layout.callback();

  // The commit is in flight; its success handler schedules the page's readback before it leaves the queue.
  const commit = {};
  pdfiumRuntime.pendingCommits.add(commit);
  pdfiumRuntime.onNativeQueueChanged();
  const inspection = scheduleLivePageReinspection(pdfiumRuntime, page);
  pdfiumRuntime.pendingCommits.delete(commit);
  pdfiumRuntime.onNativeQueueChanged();
  assert.equal(idleTick, 0, 'the drained commit queue must not wake the preparation ahead of the readback');
  render().ordinary.callback();
  assert.deepEqual(order, [], 'the still-selected object must not enter the worker before the readback');

  assert.equal(timers.length, 1);
  timers[0].callback();
  assert.deepEqual(order, ['inspect:page-1']);
  render().ordinary.callback();
  assert.deepEqual(order, ['inspect:page-1'], 'a running readback still blocks the preparation');

  finishInspection({ objects: [] });
  await inspection;
  assert.equal(idleTick, 1, 'the settled readback wakes the preparation once');
  render().ordinary.callback();
  assert.deepEqual(order, ['inspect:page-1', 'prewarm:label']);

  // A readback that is not owned by a commit (e.g. after an unconfirmed UI transition) wakes it as well.
  const second = scheduleLivePageReinspection(pdfiumRuntime, page);
  render().ordinary.callback();
  assert.equal(order.length, 2, 'a pending readback blocks it again');
  timers.at(-1).callback();
  finishInspection({ objects: [] });
  await second;
  assert.equal(idleTick, 2);
  render().ordinary.callback();
  assert.deepEqual(order.slice(2), ['inspect:page-1', 'prewarm:label']);

  // Only the page's own readback blocks it: another page's may wait for that page's tiles.
  const other = scheduleLivePageReinspection(pdfiumRuntime, { id: 'page-2', sourceIndex: 1 });
  render().ordinary.callback();
  assert.deepEqual(order.slice(4), ['prewarm:label'], 'a readback of another page must not block this one');
  timers.at(-1).callback();
  finishInspection({ objects: [] });
  await other;
  cleanup();
});
