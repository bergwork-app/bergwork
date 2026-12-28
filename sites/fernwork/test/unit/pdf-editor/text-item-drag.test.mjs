// Umbau U5b2: TextItem's move and resize run from interaction/text-item-drag.js. With the shell's drag steps stood in,
// this checks the decisions of the handlers: a second pointer-down opens the editor (a locked line only selects), a locked
// line neither moves nor resizes and a row locked for unread text offers to read it again, a drop commits one move and
// a resize one resize (with the gesture's base as previous), unarmed release and cancel commit nothing, and the
// handlers ignore another pointer. Umbau U5f: TextEditObject uses the same handlers with three options (no glyph
// outline, a rest preview of a text block's reflow, a handle press selecting with the frame).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTextItemDrag } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-drag.js';
import { GestureKind } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';
import { registerTransformRestPreviewPage } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/transform-rest-preview.js';

globalThis.window ??= globalThis;
const dispatched = [];
window.dispatchEvent = event => { dispatched.push(event.type); return true; };

const page = { id: 'p1', width: 600, height: 800 };
const line = { x: 10, y: 20, w: 50, h: 12, pageId: 'p1', text: 'Alpha' };
const pointer = (extra = {}) => ({
  pointerId: 1, pointerType: 'mouse', isPrimary: true, detail: 1, button: 0, clientX: 0, clientY: 0, type: 'pointerdown',
  stopPropagation() {}, preventDefault() {}, currentTarget: { closest: () => null }, ...extra,
});

function harness({ locked = false, item = {}, selected = false, options = {}, steps = {} } = {}) {
  const calls = { select: [], startEdit: [], moves: [], prepared: [], hints: [], ended: [], finished: [], released: [] };
  const dragRef = { current: null };
  const shell = Object.fromEntries([
    'armPdfDrag', 'bindPdfDragReprojection', 'cancelNativeDragComposition', 'commitDeferredSelectionCycle',
    'coversMostOfPage', 'currentPdfDragMotion', 'finishPdfInteractionDraft', 'holdDroppedComposition',
    'pdfPointForDisplayPoint', 'predictedTextEditFromStore', 'preparePdfDrag', 'preserveSourceTextPreview',
    'refreshPdfDragAtRelease', 'releasePreparedPdfDrag', 'selectionWasRedirected', 'shouldCancelPdfDrag',
    'shouldPublishPdfDragDismissal', 'showLockedObjectHint', 'snapPageItemToBestPage', 'startNativeDragComposition',
    'glyphBoxFollowingFrame', 'textEditResizePatch', 'textOutlineRect', 'textRestPreviewHideSelector', 'textTargetSourceBaselineForPatch',
    'textTargetSourceRectForPatch', 'trackDropPage', 'updateNativeDragComposition',
  ].map(name => [name, () => { throw new Error(`unexpected ${name}`); }]));
  Object.assign(shell, {
    predictedTextEditFromStore: current => current,
    selectionWasRedirected: () => false,
    showLockedObjectHint: (...args) => calls.hints.push(args),
    preparePdfDrag: (event, values) => { calls.prepared.push(values); return { id: event.pointerId, ...values }; },
    bindPdfDragReprojection: () => {}, startNativeDragComposition: () => {}, coversMostOfPage: () => false,
    textOutlineRect: rect => rect, textRestPreviewHideSelector: () => '',
    refreshPdfDragAtRelease: () => {}, snapPageItemToBestPage: () => null,
    finishPdfInteractionDraft: (...args) => calls.finished.push(args),
    releasePreparedPdfDrag: drag => calls.released.push(drag),
    commitDeferredSelectionCycle: () => {},
    shouldCancelPdfDrag: drag => Boolean(drag),
    cancelNativeDragComposition: () => null,
  }, steps);
  const ctx = {
    current: line, currentText: 'Alpha', drafts: { dragEnded: (drag, committed) => calls.ended.push(committed) }, dragRef,
    edit: null, editing: false, item: { str: 'Alpha', ...item }, itemId: 'p1:text:3', locked, onCapture: null,
    onLoadTextFrameDragPreview: null, onLoadTextFrameReflowPreview: null,
    onMove: (...args) => { calls.moves.push(args); return Promise.resolve(true); },
    onSampleTextAppearance: () => ({}),
    onSelect: (payload) => { calls.select.push(payload); return payload; },
    onStartEdit: (...args) => calls.startEdit.push(args),
    page, pages: [page], positionNativeRasterPreview: () => {}, previewBacked: false,
    restPreviewRef: { current: null }, selected,
    selectionPayload: (pageId = 'p1') => ({ type: 'text', sourceId: 'p1:text:3', pageId }),
    setDragAppearance: () => {}, setDragDraft: () => {}, setDragPreviewStatus: () => {},
    sourceText: 'Alpha', textEditBase: patch => ({ ...line, ...patch }), textStore: null, touchTapRef: { current: null },
    zoom: 1, ...options,
  };
  return { drag: createTextItemDrag(ctx, shell), calls, dragRef };
}

test('a second pointer-down opens the editor; on a locked line it only selects', () => {
  const h = harness();
  h.drag.startDrag(pointer({ detail: 2 }));
  assert.equal(h.calls.select.length, 1);
  assert.deepEqual(h.calls.startEdit.map(([target]) => target), [{ type: 'sourceText', sourceId: 'p1:text:3', pageId: 'p1' }]);
  assert.deepEqual(dispatched.splice(0), ['fernwork:pdf-text-edit-start']);
  assert.equal(h.calls.prepared.length, 0);

  const locked = harness({ locked: true });
  locked.drag.startDrag(pointer({ detail: 2 }));
  assert.equal(locked.calls.select.length, 1);
  assert.equal(locked.calls.startEdit.length, 0);
  assert.deepEqual(dispatched.splice(0), []);
});

test('a locked line neither moves nor resizes; a row locked for unread text offers to read it again', () => {
  const plain = harness({ locked: true });
  plain.drag.startDrag(pointer());
  plain.drag.startResize(pointer(), 'se');
  assert.equal(plain.calls.select.length, 2);
  assert.deepEqual([plain.calls.prepared.length, plain.calls.hints.length, plain.dragRef.current], [0, 0, null]);

  const unread = harness({ locked: true, item: { textLinesRetryPageId: 'p1', identityLockedReason: 'Text not read' } });
  unread.drag.startDrag(pointer());
  assert.deepEqual(unread.calls.hints, [['Text not read', 'p1']]);
  assert.equal(unread.calls.prepared.length, 0);
});

test('a pointer-down prepares one move from the predicted line', () => {
  const h = harness();
  h.drag.startDrag(pointer());
  assert.equal(h.calls.prepared.length, 1);
  const [values] = h.calls.prepared;
  assert.deepEqual([values.startX, values.startY, values.pageId, values.elementSelector], [10, 20, 'p1', '.oo-pdf-textbox']);
  assert.equal(h.dragRef.current.nativeSourceText, true);
  // Without PDFium's composition a line the page canvas draws moves as its frame outline.
  assert.deepEqual(h.dragRef.current.appearance,
    { nativeTextFrameDragPreview: true, previewKind: 'outline', reason: 'dom-frame-only' });
});

test('a drop commits one move, a released resize one resize, with the gesture base as previous', () => {
  const h = harness();
  const base = { ...line };
  h.dragRef.current = { id: 1, armed: true, edit: base, latest: { ...line, x: 40 }, pageId: 'p1' };
  h.drag.finishDrag(pointer({ type: 'pointerup' }));
  assert.equal(h.calls.moves.length, 1);
  const [sourceId, patch, options] = h.calls.moves[0];
  assert.deepEqual([sourceId, patch.x], ['p1:text:3', 40]);
  assert.deepEqual([options.commitGesture, options.gestureReason, options.gestureKind, options.previousForCommit],
    [true, 'text-drop', GestureKind.MOVE, base]);
  assert.deepEqual(h.calls.ended, [true]);
  assert.equal(h.dragRef.current, null);

  const resize = harness();
  resize.dragRef.current = { id: 1, armed: true, handle: 'se', edit: base, latest: { ...line, w: 80 }, pageId: 'p1' };
  resize.drag.finishDrag(pointer({ type: 'pointerup' }));
  assert.deepEqual(resize.calls.moves.map(([, next, opts]) => [next.w, opts.gestureReason, opts.gestureKind]),
    [[80, 'text-resize', GestureKind.RESIZE]]);
});

test('an unarmed release and a cancel commit nothing; another pointer is ignored', () => {
  const h = harness();
  h.dragRef.current = { id: 1, armed: false, edit: line, pageId: 'p1' };
  h.drag.moveDrag(pointer({ pointerId: 2 }));
  h.drag.finishDrag(pointer({ pointerId: 2, type: 'pointerup' }));
  assert.ok(h.dragRef.current, 'a release of another pointer leaves the drag');
  h.drag.finishDrag(pointer({ type: 'pointerup' }));
  assert.deepEqual([h.calls.moves.length, h.dragRef.current], [0, null]);

  const cancelled = harness();
  const drag = { id: 1, armed: false, edit: line, pageId: 'p1' };
  cancelled.dragRef.current = drag;
  cancelled.drag.cancelDrag(pointer({ type: 'pointercancel' }));
  assert.deepEqual([cancelled.calls.moves.length, cancelled.calls.ended, drag.cancelled, cancelled.dragRef.current],
    [0, [false], true, null]);
});

test('U5f: TextEditObject keeps its frame while dragging, previews a text block at rest and selects with the frame', () => {
  globalThis.requestAnimationFrame ??= () => 0;
  const line_ = harness();
  line_.drag.startDrag(pointer());
  assert.equal(typeof line_.dragRef.current.outlineRect, 'function', 'a line shows its glyph box while dragged');
  const moved = harness({ options: { glyphOutline: false } });
  moved.drag.startDrag(pointer());
  assert.equal(moved.dragRef.current.outlineRect, undefined, 'a moved text keeps its frame');

  const rests = [];
  const unregister = registerTransformRestPreviewPage('p1', options => {
    const preview = { updates: [], update(next) { preview.updates.push(next.w); }, release() {}, cancel() {} };
    rests.push({ options, preview });
    return preview;
  });
  try {
    const steps = {
      armPdfDrag: drag => { drag.armed = true; return true; },
      currentPdfDragMotion: () => ({ dx: 30, dy: 0, zoom: 1 }),
      textEditResizePatch: (edit, handle, dx) => ({ w: edit.w + dx }),
      updateNativeDragComposition: () => {}, trackDropPage: () => {}, preserveSourceTextPreview: () => false,
    };
    const framed = (pageId, patch = line) => ({ type: 'text', sourceId: 'p1:text:3', pageId, rect: { x: patch.x, y: patch.y, w: patch.w, h: patch.h } });
    const plain = harness({ steps, options: { selectionPayload: framed } });
    plain.drag.startResize(pointer(), 'se');
    assert.deepEqual([rests.length, plain.dragRef.current.restPreview], [0, false],
      'without a reflow loader TextItem shows no rest preview');
    // textitem-resize-selection-without-frame: a handle press of a page line selects with the frame's rectangle
    // too; without it the shell found no line or edit for the entry and Delete failed ("the page changed").
    assert.deepEqual(plain.calls.select, [framed('p1')], 'a TextItem handle press selects with selectionPayload');

    const block = harness({ steps, options: { resizeRestPreview: true, selectionPayload: framed } });
    block.drag.startResize(pointer(), 'se');
    assert.equal(rests.length, 1);
    assert.deepEqual([rests[0].options.kind, rests[0].options.sourceId, rests[0].options.gestureKind], ['text', 'p1:text:3', GestureKind.RESIZE]);
    assert.deepEqual(block.calls.select, [framed('p1')]);
    block.drag.moveDrag(pointer({ type: 'pointermove', clientX: 30 }));
    assert.deepEqual(rests[0].preview.updates, [80], 'the rest preview follows the resized frame');
  } finally {
    unregister();
  }
});
