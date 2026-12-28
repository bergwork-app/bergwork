// Umbau U5a4: the coalescer of live source transforms, moved out of pdf-tools-shell.jsx. Steps of one move, resize or
// rotate gesture within LIVE_OBJECT_EDIT_IDLE_MS can form one native commit. A completed native object drop with no
// pending work starts its own commit. The predicted state is published at once.
// `createCoalescedSourceTransform(deps)` returns the former
// `queueCoalescedSourceTransform`; the shell hands in its React state and the helpers that still live there.
import { uid } from '../../../../web-kit/src/utils.js';
import {
  beginOptimisticUiChange, captureSourceUiState, clonePlain, enqueueLiveNativeCommit, firstFinite,
  flushPendingLiveObjectEdits, kernelUiTransition, livePageIdFromSourceId, optimisticKernelUiBaseline,
  pendingLatestEdit, rejectOptimisticUiCommit, releaseOptimisticTargets, retainOptimisticTargets,
  setPendingLatestEdit, sourceEditCollectionName, textObjectStores,
} from './live-commit-runtime.js';
import { LIVE_OBJECT_EDIT_IDLE_MS } from './edit-timing.js';
import { GestureKind } from './source-edit-commands.js';
import { expectedGrownFrame } from './text-frame-geometry.js';

export { LIVE_OBJECT_EDIT_IDLE_MS };
const COALESCED_TRANSFORM_GESTURES = new Set([
  'move',
  'resize',
  'rotate',
]);

// A finished hand gesture (drop, resize at a handle) is a whole step of its own; a burst of arrow keys has no such reason
// (`coalesced-move`).
const isHandGesture = options => /^(?!coalesced-).*-(?:drop|resize)$/u.test(String(options?.gestureReason || ''));

/** May this step join the waiting ones? Steps of one event (two fingers scale and turn) always do. Of later events only
 * a burst of one kind does (held arrow keys): each drop, and each arrow key after a drop, is its own Undo step. */
function joinsWaitingSteps(pending, options) {
  return pending.sameEvent || (pending.latestOptions.gestureKind === options.gestureKind &&
    !isHandGesture(pending.latestOptions) && !isHandGesture(options));
}

const PLACE = ['targetSourceX', 'targetSourceY', 'targetSourceW', 'targetSourceH'];

// Where a gesture starts. An object nobody has edited has no place of its own in the document's edits: its place in the PDF
// counts. Without it the start was taken as the page's corner, and a line dragged while another change was still on its way
// to the file landed there by its whole distance from the corner too far (drag-behind-a-waiting-change-jumps).
export function withStartPlace(previous, edit, pressed = null) {
  const has = (value, keys) => keys.every(key => Number.isFinite(value?.[key]));
  if (has(previous, PLACE) || has(previous, ['x', 'y', 'w', 'h'])) return previous;
  const place = {};
  for (const [key, committed, source] of [['targetSourceX', 'x', 'sourceX'], ['targetSourceY', 'y', 'sourceY'],
    ['targetSourceW', 'w', 'sourceW'], ['targetSourceH', 'h', 'sourceH']]) {
    place[key] = firstFinite(previous?.liveCommitted?.[committed], previous?.[source], edit?.[source], pressed?.[source]);
  }
  if (Object.values(place).every(Number.isFinite)) return { ...previous, ...place };
  return has(pressed, ['x', 'y', 'w', 'h']) ? { ...previous, x: pressed.x, y: pressed.y, w: pressed.w, h: pressed.h } : previous;
}

/**
 * An Undo or Redo landed (`before` → `after`, document states) while these gestures waited. One on the very object the step
 * moved was made on the picture before it: it goes on from there, so the object is in the file where the user dropped it,
 * not off by the step (undo-while-the-same-line-is-dragged). Its first step puts the object back where the user saw it.
 */
export function continueWaitingGestures(waiting, before, after) {
  for (const pending of waiting || []) {
    const collection = sourceEditCollectionName(pending.kind);
    const was = before?.[collection]?.[pending.sourceId], is = after?.[collection]?.[pending.sourceId];
    if (was === is || !(was || is) || (was?.pageId && is?.pageId && was.pageId !== is.pageId)) continue;
    const seen = withStartPlace(was || {}, is), now = withStartPlace(is || {}, was);
    if (![seen, now].every(place => PLACE.every(key => Number.isFinite(place[key]))) ||
        (Math.abs(seen.targetSourceX - now.targetSourceX) < 0.001 && Math.abs(seen.targetSourceY - now.targetSourceY) < 0.001)) continue;
    const place = Object.fromEntries(PLACE.map(key => [key, now[key]]));
    pending.steps.unshift({ gestureKind: GestureKind.MOVE, previous: place,
      next: { ...place, targetSourceX: seen.targetSourceX, targetSourceY: seen.targetSourceY } });
  }
}

export function canCoalesceLiveSourceTransform(kind, previous, nextEdit, options = {}) {
  if (!['text', 'image', 'object'].includes(kind)) return false;
  if (options.commitGesture !== true || options.uiOnly === true) return false;
  if (!COALESCED_TRANSFORM_GESTURES.has(options.gestureKind)) return false;
  // The first resize is a semantic promotion with exact font provenance, not
  // a matrix-only edit. Its predicted patch is already marked as a TextFrame,
  // so follow-up gestures can accumulate behind this one promotion.
  if (kind === 'text' && options.gestureKind === 'resize' && previous?.textFrame !== true) return false;
  if (nextEdit?.deleted || previous?.deleted) return false;
  const previousPageId = previous?.pageId || nextEdit?.pageId || '';
  return !previousPageId || !nextEdit?.pageId || previousPageId === nextEdit.pageId;
}

export function createCoalescedSourceTransform({
  livePdfRuntimeRef, workspaceSnapshotRef, activeDoc, commitLiveSourceEdit, updateDoc, setDocs,
  canonicalAtomicTargetId, reportLivePdfEditFailure, applySourceUiEdit, textMarkupRunForEdit, textMarkupIdsOnRun,
  textMarkupFollowPlan, withTextMarkupPlan,
}) {
  return function queueCoalescedSourceTransform(kind, sourceId, edit, options = {}) {
    const runtime = livePdfRuntimeRef.current;
    const currentDoc = () => workspaceSnapshotRef.current.docs.find(item => item.id === activeDoc?.id) || activeDoc;
    let doc = currentDoc();
    if (!runtime?.kernel || !doc || runtime.documentId !== doc.id) return null;
    const collectionName = sourceEditCollectionName(kind);
    const key = `${kind}:${sourceId}`;
    if (!(runtime.pendingObjectEdits instanceof Map)) runtime.pendingObjectEdits = new Map();
    let pending = runtime.pendingObjectEdits.get(key) || null;
    if (pending && !joinsWaitingSteps(pending, options)) {
      // The waiting step goes to the queue as it is; this one builds on its result.
      pending.flush({ force: true });
      pending = null;
      doc = currentDoc();
    }
    const visiblePrevious = pendingLatestEdit(pending) || doc[collectionName]?.[sourceId] || options.previousForCommit || {};
    if (!canCoalesceLiveSourceTransform(kind, visiblePrevious, edit, options)) {
      flushPendingLiveObjectEdits(runtime);
      return null;
    }

    // The page component can still hold the geometry snapshot from the prior
    // render. Overlay its deliberate gesture origin on the current workspace
    // edit, but retain the workspace's acknowledged native descriptor so a
    // second transaction composes from the matrix just committed.
    const stepPrevious = clonePlain(withStartPlace(options.previousForCommit
      ? {
          ...visiblePrevious,
          ...options.previousForCommit,
          ...(visiblePrevious.liveCommitted
            ? { liveCommitted: visiblePrevious.liveCommitted }
            : {}),
        }
      : visiblePrevious, edit, options.pressedEdit), {});
    const stepNext = { ...stepPrevious, ...edit };
    let latestEdit = {
      ...visiblePrevious,
      ...edit,
      sourceId,
      pageId: edit.pageId || visiblePrevious.pageId || livePageIdFromSourceId(sourceId, kind),
    };
    if (options.gestureKind === GestureKind.MOVE && options.previousForCommit) {
      const delta = {
        x: Number(stepNext.x) - Number(stepPrevious.x),
        y: Number(stepNext.y) - Number(stepPrevious.y),
        targetSourceX: Number(stepNext.targetSourceX) - Number(stepPrevious.targetSourceX),
        targetSourceY: Number(stepNext.targetSourceY) - Number(stepPrevious.targetSourceY),
      };
      if ([delta.x, delta.y, delta.targetSourceX, delta.targetSourceY].every(Number.isFinite)) {
        // An edit that only changed the style (a thicker outline) has no place of its own: the drag's start counts.
        // Without it the sum was NaN, the journal refused it and the move was lost.
        const from = key => Number(firstFinite(visiblePrevious[key], stepPrevious[key]));
        latestEdit = {
          ...latestEdit,
          x: from('x') + delta.x,
          y: from('y') + delta.y,
          targetSourceX: from('targetSourceX') + delta.targetSourceX,
          targetSourceY: from('targetSourceY') + delta.targetSourceY,
        };
      }
    }
    if (pending && options.gestureKind === GestureKind.ROTATE) {
      latestEdit.pendingRotationDegrees = Number(visiblePrevious.pendingRotationDegrees || 0) +
        Number(stepNext.pendingRotationDegrees || 0);
    }

    // PDF-D1: a frame made narrower is shown as high as it will get. What the grip asked for is kept aside for the commit.
    const grown = kind === 'text' && options.gestureKind === GestureKind.RESIZE
      ? expectedGrownFrame(doc.pages?.find(page => page.id === latestEdit.pageId), pending?.previous || stepPrevious, latestEdit) : null;
    const askedSize = grown && Object.fromEntries(Object.keys(grown).map(name => [name, latestEdit[name]]));
    if (grown) latestEdit = { ...latestEdit, ...grown };

    if (!pending) {
      // The marks on a text run when the gesture starts follow every step of
      // it; the plan is always taken from the pre-gesture baseline.
      const markupIds = kind === 'text'
        ? textMarkupIdsOnRun(doc, textMarkupRunForEdit(sourceId, stepPrevious, latestEdit, options.gestureKind, doc))
        : [];
      const rollbackContext = beginOptimisticUiChange(runtime, doc, [
        { kind, id: sourceId },
        ...markupIds.map(id => ({ kind: 'annotation', id })),
      ]);
      retainOptimisticTargets(runtime, rollbackContext);
      // With no earlier draft, every target was just captured from doc. Restoring
      // those same values would copy the page order and force the workspace
      // to compare the whole record again before the pending journal write.
      const uiBaseline = rollbackContext.draftTransitions.length
        ? optimisticKernelUiBaseline(runtime, doc, rollbackContext)
        : doc;
      let resolvePromise;
      const promise = new Promise(resolve => { resolvePromise = resolve; });
      pending = {
        key,
        kind,
        sourceId,
        doc,
        previous: clonePlain(stepPrevious, {}),
        // Umbau U2d1: a text keeps its newest edit as its draft in the text-object store (owner: this entry).
        draftStore: kind === 'text' ? textObjectStores.forDoc(doc.id) : null,
        latestEdit: kind === 'text' ? undefined : latestEdit,
        latestOptions: options,
        askedSize,
        steps: [],
        rollbackContext,
        uiBaseline,
        markupIds: new Set(markupIds),
        markupToken: uid(),
        promise,
        resolve: resolvePromise,
        timer: 0,
        frame: 0,
        flushing: false,
        sameEvent: true,
        rebaseOnFreshInspection: Boolean(runtime.nativeCommitTail),
        sameObjectPredecessor: Number(runtime.pendingUiCommitCounts?.get(key) || 0) > 1,
        predecessorFailed: false,
        flush: null,
        publishPredicted: null,
        atomicCommit: {
          id: `source-move:${uid()}`,
          pages: [...new Set([stepPrevious.pageId, latestEdit.pageId].filter(Boolean))],
          targetIds: [canonicalAtomicTargetId(kind, sourceId)],
          kind: options.gestureKind === GestureKind.MOVE ? 'move' : 'other',
        },
      };
      if (pending.draftStore) setPendingLatestEdit(pending, latestEdit);
      if (pending.atomicCommit.pages.length) runtime.atomicGeneration?.commitPending(pending.atomicCommit);
      runtime.nativeCommitTail?.then(
        result => { pending.predecessorFailed = result === false; },
        () => { pending.predecessorFailed = true; },
      );
      pending.markupPlan = () => (pending.markupIds.size
        ? textMarkupFollowPlan(pending.uiBaseline, [textMarkupRunForEdit(
            sourceId, pending.previous, pendingLatestEdit(pending), pending.latestOptions.gestureKind, pending.uiBaseline,
          )], { token: pending.markupToken, onlyIds: pending.markupIds })
        : null);
      pending.publishPredicted = () => {
        if (pending.frame) window.cancelAnimationFrame(pending.frame);
        pending.frame = 0;
        const latestEdit = pendingLatestEdit(pending);
        return updateDoc(pending.doc.id, currentDoc => withTextMarkupPlan(applySourceUiEdit(
          currentDoc,
          kind,
          sourceId,
          latestEdit,
        ), pending.markupPlan()), {
          kernelBacked: true,
          optimisticId: pending.rollbackContext.optimisticId,
        });
      };
      pending.flush = ({ force = false } = {}) => {
        if (pending.flushing) return pending.promise;
        const predecessor = runtime.nativeCommitTail;
        if (predecessor) pending.rebaseOnFreshInspection = true;
        if (!force && predecessor) {
          if (pending.timer) window.clearTimeout(pending.timer);
          pending.timer = 0;
          predecessor.finally(() => {
            if (pending.flushing || runtime.pendingObjectEdits.get(key) !== pending) return;
            pending.timer = window.setTimeout(pending.flush, LIVE_OBJECT_EDIT_IDLE_MS);
          });
          return pending.promise;
        }
        pending.flushing = true;
        if (pending.timer) window.clearTimeout(pending.timer);
        // A pointer drop denotes an absolute page destination. If an earlier
        // same-object optimistic move failed while this gesture waited,
        // express that destination from the original source origin. Keyboard
        // nudges remain relative and keep their existing coalescing behavior.
        if (pending.sameObjectPredecessor && pending.predecessorFailed &&
            pending.steps.length === 1 &&
            pending.latestOptions.gestureKind === GestureKind.MOVE &&
            /-drop$/u.test(String(pending.latestOptions.gestureReason || ''))) {
          const step = pending.steps[0];
          const confirmed = runtime.confirmedUiStates?.get(key);
          const origin = confirmed?.exists && confirmed.value ? confirmed.value : null;
          step.previous = {
            ...step.previous,
            targetSourceX: firstFinite(origin?.targetSourceX, origin?.sourceX, step.previous.sourceX,
              step.previous.liveCommitted?.x, step.previous.targetSourceX),
            targetSourceY: firstFinite(origin?.targetSourceY, origin?.sourceY, step.previous.sourceY,
              step.previous.liveCommitted?.y, step.previous.targetSourceY),
            targetSourceW: firstFinite(origin?.targetSourceW, origin?.sourceW, step.previous.sourceW,
              step.previous.liveCommitted?.w, step.previous.targetSourceW),
            targetSourceH: firstFinite(origin?.targetSourceH, origin?.sourceH, step.previous.sourceH,
              step.previous.liveCommitted?.h, step.previous.targetSourceH),
          };
        }
        pending.publishPredicted();
        if (runtime.pendingObjectEdits.get(key) === pending) runtime.pendingObjectEdits.delete(key);
        const latestEdit = pendingLatestEdit(pending);
        // Umbau U2d1: the move is in the document now; its draft stays until the document shows it.
        pending.draftStore?.settleDraft(sourceId, pending);
        const projectedDoc = withTextMarkupPlan(applySourceUiEdit(
          pending.uiBaseline,
          kind,
          sourceId,
          latestEdit,
        ), pending.markupPlan());
        const projectedState = captureSourceUiState(projectedDoc, kind, sourceId);
        const uiTransition = kernelUiTransition(runtime, pending.uiBaseline, projectedDoc);
        const coalescedOptions = {
          ...pending.latestOptions,
          queuedCommitContext: { runtime, doc: pending.doc },
          rollbackContext: pending.rollbackContext,
          projectedState,
          uiTransition,
          coalescedTransformSteps: pending.steps,
          rebaseCoalescedTransform: pending.rebaseOnFreshInspection,
        };
        const run = enqueueLiveNativeCommit(runtime, refreshBeforePrepare =>
          commitLiveSourceEdit(kind, sourceId, pending.previous, pending.askedSize ? { ...latestEdit, ...pending.askedSize } : latestEdit, {
            ...coalescedOptions,
            refreshBeforePrepare,
          }), pending.uiBaseline, { atomicCommit: pending.atomicCommit })
          .catch(error => {
            rejectOptimisticUiCommit(runtime, setDocs, pending.doc.id, pending.rollbackContext, error);
            reportLivePdfEditFailure(runtime, error, `Live ${kind} edit failed.`);
            return false;
          })
          .finally(() => {
            releaseOptimisticTargets(runtime, pending.rollbackContext);
            runtime.waitingGestures.delete(pending);
          });
        run.then(pending.resolve, () => pending.resolve(false));
        runtime.onNativeQueueChanged?.();
        return pending.promise;
      };
      runtime.pendingObjectEdits.set(key, pending);
      (runtime.waitingGestures ||= new Set()).add(pending);
      const opened = pending;
      queueMicrotask(() => { opened.sameEvent = false; });
    } else {
      setPendingLatestEdit(pending, latestEdit);
      pending.latestOptions = options;
      pending.askedSize = askedSize;
    }
    pending.steps.push({
      gestureKind: options.gestureKind,
      previous: stepPrevious,
      next: stepNext,
    });
    // Collect synchronous inputs from this dispatch, then start the commit
    // before the next pointer gesture. Waiting for the idle timer here would
    // merge separate drops into one Undo step.
    if (kind === 'object' && options.gestureKind === GestureKind.MOVE &&
        options.gestureReason === 'native-object-drop' && pending.steps.length === 1 && !runtime.nativeCommitTail) {
      queueMicrotask(() => {
        if (runtime.pendingObjectEdits.get(key) === pending) pending.flush();
      });
      return pending.promise;
    }
    // React adopts the final compositor frame at release, while the native
    // transaction remains deferred. This also gives keyboard nudges, which do
    // not own a pointer draft, immediate predicted motion.
    pending.publishPredicted();
    if (pending.timer) window.clearTimeout(pending.timer);
    pending.timer = window.setTimeout(pending.flush, LIVE_OBJECT_EDIT_IDLE_MS);
    runtime.onNativeQueueChanged?.();
    return pending.promise;
  };
}
