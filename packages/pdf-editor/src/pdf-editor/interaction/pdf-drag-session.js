// Umbau U5b3: one drag of an object on a page: prepare and arm it (slop, long press), its motion and reprojection,
// the deferred selection cycle, release and cancel (also on unmount or when the work it depends on is cancelled).
// Moved verbatim out of pdf-tools-shell.jsx.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { interactionDraftRuntime } from './draft-runtime.js';
import { dropPrimedAnnotationLift, primeAnnotationLift } from './annotation-lift.js';
import { dependsOnUnconfirmedPdfWork, shouldCancelDependentPdfDrag } from './dependent-drag-policy.js';
import { PDF_CANCEL_DEPENDENT_DRAG_EVENT, selectionItemKey, textObjectStores } from '../model/live-commit-runtime.js';
import { cancelNativeDragComposition } from './native-drag-composition.js';
import { beginCrossPageElementDrag, endCrossPageElementDrag } from './page-drop-target.js';
import { captureDragPageAnchor, dragPageDelta, pointerMovedBeyondSlop } from './drag-page-geometry.js';
import { setAtomicDragGesture } from './atomic-drag-gesture.js';
import { moveSnapRuntime } from './move-snap-runtime.js';

export const PDF_INTERACTION_CANCEL_EVENT = 'oo-pdf-cancel-interaction';

// Every mounted object listens for these two window events. One window listener per object made mounting many
// objects quadratic: the browser checks each new listener against all of the same type (Ctrl+A on a dense map,
// 16 000 objects: 7.9 s in addEventListener alone). So one shared window listener per event type hands the event to
// a set of handlers, in the order they were added; like the browser, a handler added during a dispatch waits for the
// next event, one removed during it is not called, and one that throws does not stop the others.
const sharedWindowHandlers = new Map();
const reportHandlerError = error => {
  if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
  else setTimeout(() => { throw error; });
};
export function addSharedWindowHandler(type, handler) {
  let entry = sharedWindowHandlers.get(type);
  if (!entry) {
    const handlers = new Set();
    const listener = event => {
      for (const each of [...handlers]) {
        if (!handlers.has(each)) continue;
        try { each(event); } catch (error) { reportHandlerError(error); }
      }
    };
    entry = { handlers, listener };
    sharedWindowHandlers.set(type, entry);
    window.addEventListener(type, listener);
  }
  entry.handlers.add(handler);
  return () => {
    const current = sharedWindowHandlers.get(type);
    if (!current?.handlers.delete(handler) || current.handlers.size) return;
    window.removeEventListener(type, current.listener);
    sharedWindowHandlers.delete(type);
  };
}

export function usePdfInteractionCancel(handler) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => addSharedWindowHandler(PDF_INTERACTION_CANCEL_EVENT, () => handlerRef.current?.()), []);
}

export function useActivePdfRectDraft(dragRef, zoom) {
  useLayoutEffect(() => {
    const drag = dragRef.current;
    if (!drag) return;
    const changedZoom = drag.layoutZoom !== zoom;
    drag.layoutZoom = zoom;
    if (changedZoom) interactionDraftRuntime.pageMoved(drag.id);
    if (changedZoom && drag.reproject) {
      drag.geometryDirty = true;
      drag.inLayoutReprojection = true;
      try { drag.reproject(); } finally { drag.inLayoutReprojection = false; }
    } else if (drag.armed && drag.latest) {
      interactionDraftRuntime.updateRect(drag.id, drag.outlineRect ? drag.outlineRect(drag.latest) : drag.latest, zoom);
    }
  });
}

export function useCancelDependentPdfDrag(dragRef, handler) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => addSharedWindowHandler(PDF_CANCEL_DEPENDENT_DRAG_EVENT, event => {
    if (shouldCancelDependentPdfDrag(dragRef.current, event.detail)) handlerRef.current?.();
  }), [dragRef]);
}

// An orphaned drag: its release never came (the window lost focus while the button was held, or a press came with
// another pointer id). It kept its composition on the page (the line's picture at the old spot, also after Undo), and
// its pointer kept the editor busy for good when the next drag had another id. Every prepared drag is listed here until
// it is released or cancelled; the window losing focus, or the next press of the same kind of pointer (or with the
// same id), cancels the ones still open as Escape does: each object drops its drag, its composition and draft.
const openPdfDrags = new Set();

function orphanedBy(drag, event) {
  if (!event) return true;
  if (drag.pressEvent === event) return false;
  const pointerType = event.pointerType || 'mouse';
  return drag.id === event.pointerId || (pointerType !== 'touch' && drag.pointerType === pointerType);
}

export function cancelOrphanedPdfDrags(event = null) {
  const orphans = [...openPdfDrags].filter(drag => orphanedBy(drag, event));
  if (!orphans.length) return 0;
  window.dispatchEvent(new Event(PDF_INTERACTION_CANCEL_EVENT));
  // A drag whose object is gone did not hear the event: free its pointer, so the editor never waits for it.
  for (const drag of orphans) {
    if (!openPdfDrags.has(drag)) continue;
    drag.cancelled = true;
    drag.onCompositionState = null;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    cancelNativeDragComposition(drag);
    releasePreparedPdfDrag(drag);
  }
  return orphans.length;
}

if (typeof window !== 'undefined') {
  window.addEventListener('blur', event => {
    if (event.target === window && openPdfDrags.size) cancelOrphanedPdfDrags();
  });
}

function releasePdfDragPointer(drag) {
  if (drag) openPdfDrags.delete(drag);
  const surface = drag?.geometrySurface;
  const pointers = surface?.pdfActiveDragPointers;
  if (!(pointers instanceof Set) || !pointers.delete(drag.id)) return false;
  if (!pointers.size) surface.dispatchEvent(new Event('fernwork:pdf-drag-idle'));
  return true;
}

export function cancelActivePdfDrag(dragRef, cleanup = null) {
  const drag = dragRef.current;
  if (!drag) return false;
  drag.onCompositionState = null;
  if (drag.longPressTimer) window.clearTimeout(drag.longPressTimer);
  disposePdfDragReprojection(drag);
  if (Number.isFinite(drag.id)) interactionDraftRuntime.end(drag.id, { commit: false });
  drag.cancelled = true;
  // Umbau U2d1: a cancelled text drag (Escape, an unmount) leaves no draft in the store; the next gesture starts
  // from the line as it shows again.
  textObjectStores.clearOwner(drag);
  const restoredHold = cancelNativeDragComposition(drag);
  if (drag.frame) cancelAnimationFrame(drag.frame);
  endCrossPageElementDrag(drag.sheet);
  releasePdfDragPointer(drag);
  dragRef.current = null;
  cleanup?.(restoredHold);
  return true;
}

function disposeUnmountedPdfDrag(dragRef) {
  const drag = dragRef.current;
  if (!drag) return false;
  drag.reflowQueue?.cancel?.();
  drag.reflowAbort?.abort?.();
  // A replaced hit node cannot receive lostpointercapture. Release its
  // atomic gesture and visual lease before the page can adopt new ink.
  return cancelActivePdfDrag(dragRef);
}

export function useCancelPdfDragOnUnmount(dragRef) {
  useEffect(() => () => disposeUnmountedPdfDrag(dragRef), []);
}

const DRAG_SLOP_PX = Object.freeze({ mouse: 3, pen: 3, touch: 8 });

const TOUCH_FULL_PAGE_LONG_PRESS_MS = 350;

export function dragSlopFor(event) {
  return DRAG_SLOP_PX[event?.pointerType] ?? DRAG_SLOP_PX.mouse;
}

export function shouldArmDrag(drag, event) {
  if (!drag || !event) return false;
  // Page movement under a stationary pointer must not turn a tap or native
  // touch scroll into an object drag. Only real pointer motion arms it.
  return pointerMovedBeyondSlop({ clientX: drag.x, clientY: drag.y }, event, drag.slop);
}

export function preparePdfDrag(event, values = {}) {
  cancelOrphanedPdfDrags(event);
  const surface = event.currentTarget?.closest?.('.oo-pdf-page-surface') || null;
  const surfaceRect = surface?.getBoundingClientRect?.() || null;
  const pageSize = surface?.pdfPageSize || values.pageSize || null;
  const releaseRuntime = surface?.pdfReleaseRuntime || null;
  const drag = {
    ...values,
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    slop: dragSlopFor(event),
    armed: false,
    latest: null,
    element: event.currentTarget,
    pointerType: event.pointerType || 'mouse',
    releaseRuntime,
    dependsOnUnconfirmed: dependsOnUnconfirmedPdfWork(releaseRuntime),
    geometrySurface: surface,
    geometryRect: surfaceRect,
    geometryDirty: false,
    pageAnchor: captureDragPageAnchor(event, surfaceRect, pageSize),
    layoutZoom: Number(values.zoom) || (surfaceRect && pageSize?.width
      ? surfaceRect.width / pageSize.width : 1),
    lastPointer: {
      clientX: event.clientX, clientY: event.clientY,
      shiftKey: event.shiftKey, altKey: event.altKey,
      ctrlKey: event.ctrlKey, metaKey: event.metaKey,
    },
  };
  if (surface) {
    if (!(surface.pdfActiveDragPointers instanceof Set)) surface.pdfActiveDragPointers = new Set();
    surface.pdfActiveDragPointers.add(event.pointerId);
  }
  // Not a property of the plain object others spread: a drag prepared twice for one press is not its own orphan.
  Object.defineProperty(drag, 'pressEvent', { value: event, configurable: true });
  openPdfDrags.add(drag);
  // A drawn shape: PDFium draws the page without it while the pointer has not moved yet (annotation-lift.js).
  drag.liftNode = event.currentTarget?.closest?.(drag.elementSelector || '.oo-pdf-object') || null;
  primeAnnotationLift(drag.liftNode, !drag.handle);
  if (drag.requiresLongPress) {
    drag.longPressReady = false;
    drag.longPressTimer = window.setTimeout(() => {
      drag.longPressReady = true;
    }, TOUCH_FULL_PAGE_LONG_PRESS_MS);
  }
  // Thin targets can be left before the first slop-sized move. A selected
  // line already owns touch (touch-action: none), but its oriented hit child
  // can lose implicit capture between two moves. Capture on the stable wrapper.
  // Leave native scrolling on full-page targets and the arming gates untouched.
  if (drag.pointerType !== 'touch' || (drag.captureTouch && !drag.requiresLongPress)) {
    try {
      drag.element?.setPointerCapture?.(event.pointerId);
      drag.captured = true;
    } catch {
      drag.captured = false;
    }
  }
  return drag;
}

export function currentPdfDragMotion(drag, event) {
  if (!drag) return { dx: 0, dy: 0, zoom: 1 };
  if (drag.geometryDirty && drag.geometrySurface?.isConnected) {
    drag.geometryRect = drag.geometrySurface.getBoundingClientRect();
    drag.geometryDirty = false;
  }
  const projected = dragPageDelta(drag.pageAnchor, event, drag.geometryRect);
  const zoom = Math.max(0.001, Number(drag.layoutZoom) || 1);
  return projected
    ? { ...projected, zoom }
    : { dx: (event.clientX - drag.x) / zoom,
      dy: (event.clientY - drag.y) / zoom,
      scaleX: zoom, scaleY: zoom, zoom };
}

export function disposePdfDragReprojection(drag) {
  drag?.disposeReprojection?.();
  if (drag) drag.disposeReprojection = null;
}

export function bindPdfDragReprojection(drag, move) {
  if (!drag?.geometrySurface || !drag.pageAnchor) return;
  const surface = drag.geometrySurface;
  const stack = surface.closest('.oo-pdf-page-stack');
  let frame = 0;
  let disposed = false;
  const reproject = (pointer = drag.lastPointer) => {
    if (disposed || !drag.armed || !surface.isConnected || drag.cancelled || drag.completed) return;
    const last = pointer || drag.lastPointer;
    move({ ...last, pointerId: drag.id, pointerType: drag.pointerType,
      currentTarget: drag.element, type: 'pdf-drag-reproject', preventDefault() {} });
  };
  const schedule = () => {
    drag.geometryDirty = true;
    if (frame || disposed) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      reproject();
    });
  };
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  observer?.observe(surface);
  const transformObserver = stack && typeof MutationObserver === 'function'
    ? new MutationObserver(schedule) : null;
  transformObserver?.observe(stack, { attributes: true, attributeFilter: ['style'] });
  // Reordering a keyed line removes and reinserts its DOM node. The browser
  // clears capture on removal, even when the very same node returns. Restore
  // it before the next touch sample, only for a move within the same layer.
  const owner = drag.element;
  const layer = drag.captureTouch && drag.pointerType === 'touch' && drag.captured && !drag.requiresLongPress
    ? owner?.parentNode : null;
  const orderObserver = layer && typeof MutationObserver === 'function'
    ? new MutationObserver(records => {
        if (disposed || drag.cancelled || drag.completed || !owner.isConnected || owner.parentNode !== layer) return;
        if (!records.some(record => Array.from(record.removedNodes).includes(owner))) return;
        try { owner.setPointerCapture(drag.id); } catch { /* The pointer has ended. */ }
      })
    : null;
  orderObserver?.observe(layer, { childList: true });
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  window.addEventListener('wheel', schedule, true);
  drag.reproject = reproject;
  drag.disposeReprojection = () => {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    observer?.disconnect();
    transformObserver?.disconnect();
    orderObserver?.disconnect();
    window.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('wheel', schedule, true);
    drag.reproject = null;
  };
}

export function refreshPdfDragAtRelease(drag, event) {
  if (!drag?.armed || !drag.reproject) return;
  // A wheel/scroll compositor transform may have landed after the last rAF
  // callback. Read the final surface geometry once before native commit.
  drag.geometryDirty = true;
  drag.lastPointer = { clientX: event.clientX, clientY: event.clientY,
    shiftKey: event.shiftKey, altKey: event.altKey,
    ctrlKey: event.ctrlKey, metaKey: event.metaKey };
  drag.reproject(drag.lastPointer);
}

// A second click on selected text opens its editor after the double-click
// interval. A further press, key or the dblclick itself supersedes it.
const SELECTION_CYCLE_DOUBLE_CLICK_MS = 450;

let pendingSelectionCycleTimer = 0;

function cancelPendingSelectionCycle() {
  if (!pendingSelectionCycleTimer) return;
  window.clearTimeout(pendingSelectionCycleTimer);
  pendingSelectionCycleTimer = 0;
}

if (typeof document !== 'undefined') {
  for (const type of ['pointerdown', 'keydown', 'dblclick']) {
    document.addEventListener(type, cancelPendingSelectionCycle, true);
  }
  // Programmatic focus can enter a field without a key or pointer event.
  // Opening the page editor afterwards would redirect the field's next input.
  document.addEventListener('focusin', event => {
    if (pendingSelectionCycleTimer && (event.target?.matches?.('input, textarea, select') || event.target?.isContentEditable)) {
      cancelPendingSelectionCycle();
    }
  }, true);
}

export function commitDeferredSelectionCycle(drag, event, onSelect) {
  if (!drag?.cycleSelectedOnTap || !drag.selectionPayload) return false;
  cancelPendingSelectionCycle();
  const payload = drag.selectionPayload;
  pendingSelectionCycleTimer = window.setTimeout(() => {
    pendingSelectionCycleTimer = 0;
    onSelect?.(payload, event, { cycleSelected: true });
  }, SELECTION_CYCLE_DOUBLE_CLICK_MS);
  return true;
}

export function armPdfDrag(drag, event) {
  if (drag && event && event.type !== 'pdf-drag-reproject') {
    drag.lastPointer = { clientX: event.clientX, clientY: event.clientY,
      shiftKey: event.shiftKey, altKey: event.altKey,
      ctrlKey: event.ctrlKey, metaKey: event.metaKey };
  }
  if (drag?.armed) return true;
  if (!drag || (drag.requiresLongPress && !drag.longPressReady)) return false;
  if (!shouldArmDrag(drag, event)) return false;
  drag.armed = true;
  setAtomicDragGesture(drag, Boolean(drag.compositionOverlay));
  if (drag.longPressTimer) window.clearTimeout(drag.longPressTimer);
  interactionDraftRuntime.begin(
    event.pointerId,
    drag.element?.closest?.(drag.elementSelector || '.oo-pdf-object') || drag.element,
    { logicalRect: drag.ann || drag.edit || drag.item?.rect || drag.item || null, move: !drag.handle },
  );
  if (!drag.handle) moveSnapRuntime.begin(event.pointerId, drag.element);
  drag.sheet = beginCrossPageElementDrag(event, drag.crossPage !== false);
  if (!drag.captured) {
    try {
      drag.element?.setPointerCapture?.(event.pointerId);
      drag.captured = true;
    } catch {
      /* Synthetic pointer events used by assistive tooling may not be capturable. */
    }
  }
  return true;
}

export function shouldCancelPdfDrag(drag, event) {
  if (!drag || drag.id !== event.pointerId) return false;
  if (event.type !== 'lostpointercapture') return true;
  const owner = drag.element;
  // Touch targets receive implicit capture. When an armed drag deliberately
  // transfers capture from an oriented/path hit surface to its object wrapper,
  // the child's lostpointercapture bubbles through that wrapper. It is not a
  // cancellation while the wrapper owns this pointer; loss at the owner itself
  // (or a transfer away from it) must still roll the gesture back.
  return event.target === owner || !owner?.hasPointerCapture?.(event.pointerId);
}

export function releasePreparedPdfDrag(drag) {
  disposePdfDragReprojection(drag);
  if (drag?.longPressTimer) window.clearTimeout(drag.longPressTimer);
  if (drag?.armed) endCrossPageElementDrag(drag.sheet);
  dropPrimedAnnotationLift(drag?.liftNode);
  releasePdfDragPointer(drag);
}

export function selectionWasRedirected(fallback, resolved) {
  // null: the press selected nothing (a page-sized object is never a click target, PDF-A17).
  if (resolved === null && fallback) return true;
  const fallbackKey = selectionItemKey(fallback);
  const resolvedKey = selectionItemKey(resolved);
  return Boolean(fallbackKey && resolvedKey && fallbackKey !== resolvedKey);
}
