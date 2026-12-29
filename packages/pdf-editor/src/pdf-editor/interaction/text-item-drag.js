// Umbau U5b2: moving and resizing a text line (TextItem in pdf-tools-shell.jsx), moved out of the shell: the pointer-down
// (a second one opens the editor), the prepared drag with PDFium's composition or the outline, the reflow preview of a
// resized frame, each pointer move (snapping, the draft, the composition, the preview status), the drop that commits
// the move or resize (snapped to the best page), and cancel. TextItem makes the handlers on every render, as it did
// with its own closures: `createTextItemDrag(ctx, steps)` gets the line's values of this render (`ctx`) and the drag
// steps it calls (`steps`, the constant TEXT_DRAG_STEPS in ui/text-item.jsx). No await: the commit is handed over as
// before.
// Umbau U5f: a line moved onto another page (TextEditObject) moves and resizes with the same handlers. Three things it
// does differently are options of `ctx` (TextItem leaves them out): `glyphOutline: false`, its frame is the edit's frame
// at rest, so the drag does not shrink it to the glyph box; `resizeRestPreview`, PDFium's picture of a text block's
// reflow while the pointer rests on a handle (PDF-A15 step 2c) without the reflow loader TextItem has.
// A press on a handle selects with `selectionPayload` (keys and the frame's rectangle, U2c3) like every other press,
// for TextItem too: an entry without a rectangle left the shell without the line and its edit, and Delete after a
// handle press failed with "the page changed" (textitem-resize-selection-without-frame).
import { t as tr } from '../i18n.js';
import { flushSync } from 'react-dom';
import { clonePlain } from '../model/live-commit-runtime.js';
import { GestureKind, pageDimensions, textDisplayAngleRadians } from '../model/source-edit-commands.js';
import { textFrameDragPreviewForTranslation } from '../model/text-frame-drag-preview.js';
import { createTextReflowPreviewQueue } from '../model/text-reflow-preview-queue.js';
import { hasLivePdfCompositionRuntime, textDragPaintOwner } from './drag-composition-identity.js';
import { interactionDraftRuntime } from './draft-runtime.js';
import { moveSnapRuntime } from './move-snap-runtime.js';
import { heldDropPosition } from './page-drop-target.js';
import { textDragPreviewStatus } from './text-drag-preview-status.js';
import { startTransformRestPreview } from './transform-rest-preview.js';

export function createTextItemDrag({
  current, currentText, drafts, dragRef, edit, editing, item, itemId, locked, onCapture, onLoadTextFrameDragPreview,
  onLoadTextFrameReflowPreview, onMove, onSampleTextAppearance, onSelect, onStartEdit, page, pages,
  positionNativeRasterPreview, previewBacked, restPreviewRef, selected, selectionPayload, setDragAppearance, setDragDraft,
  setDragPreviewStatus, sourceText, textEditBase, textStore, touchTapRef, zoom,
  glyphOutline = true, resizeRestPreview = false,
}, {
  armPdfDrag, bindPdfDragReprojection, cancelNativeDragComposition, commitDeferredSelectionCycle, coversMostOfPage,
  currentPdfDragMotion, finishPdfInteractionDraft, holdDroppedComposition, pdfPointForDisplayPoint, predictedTextEditFromStore,
  preparePdfDrag, preserveSourceTextPreview, refreshPdfDragAtRelease, releasePreparedPdfDrag, selectionWasRedirected,
  shouldCancelPdfDrag, shouldPublishPdfDragDismissal, showLockedObjectHint, snapPageItemToBestPage, startNativeDragComposition,
  glyphBoxFollowingFrame, textEditResizePatch, textOutlineRect, textRestPreviewHideSelector, textTargetSourceBaselineForPatch,
  textTargetSourceRectForPatch, trackDropPage, updateNativeDragComposition,
}) {
  const startDrag = (event) => {
    if (editing) return;
    if (event.pointerType === 'touch' && !event.isPrimary) return;
    if (event.detail > 1) {
      // Start editing on the second pointer-down itself. Waiting only for the
      // later dblclick event is fragile when selecting the first click changes
      // the rotated object's stacking/DOM hit target between both clicks.
      event.preventDefault();
      event.stopPropagation();
      onSelect(selectionPayload(current.pageId || page.id));
      if (locked) return;
      // Rich frames edit on the page like any text (a change of the plain text keeps the character styles,
      // see richTextDocumentForSourceCommit). A double click that only opened Properties looked like a dead object.
      window.dispatchEvent(new CustomEvent('fernwork:pdf-text-edit-start', { detail: { documentId: page?.documentId || '', sourceId: itemId, seed: current } }));
      onStartEdit({ type: 'sourceText', sourceId: itemId, pageId: page.id }, current);
      return;
    }
    event.stopPropagation();
    const predicted = predictedTextEditFromStore(current, textStore, itemId, page);
    const payload = selectionPayload(predicted.pageId || page.id, predicted);
    const resolved = selected && !event.shiftKey && !event.ctrlKey && !event.metaKey
      ? payload
      : onSelect(payload, event);
    if (selectionWasRedirected(payload, resolved)) return;
    if (locked) {
      if (item?.textLinesRetryPageId) showLockedObjectHint(item.identityLockedReason, item.textLinesRetryPageId);
      return;
    }
    if (event.pointerType === 'touch' && !selected) return;
    const surface = event.currentTarget?.closest?.('.oo-pdf-page-surface');
    const nativeCompositionAvailable = hasLivePdfCompositionRuntime(null, surface);
    const frameOnly = !nativeCompositionAvailable &&
      textDragPaintOwner({ edit, liveCommitted: current.liveCommitted, previewBacked }) === 'canvas';
    const appearance = nativeCompositionAvailable
      ? { nativeTextFrameDragPreview: true,
          previewKind: 'outline', reason: 'native-composition-pending' }
      // Suppress only canvas-owned text. An uncommitted edit owns its glyphs in
      // the DOM; its inline text and source cover must remain while dragging.
      : frameOnly ? { nativeTextFrameDragPreview: true,
          previewKind: 'outline', reason: 'dom-frame-only' } : null;
    setDragPreviewStatus('');
    // Keep the clicked text child mounted through pointerup. Publishing the
    // drag-only outline before the gesture arms removes that child between
    // pointerdown and pointerup, so the browser never emits a double-click.
    const snapshot = '';
    const requiresExactPreview = nativeCompositionAvailable && current.textFrame === true &&
      typeof onLoadTextFrameDragPreview === 'function' &&
      !surface?.pdfDragCompositionLoader;
    const drag = preparePdfDrag(event, {
      zoom,
      pageSize: pageDimensions(page),
      startX: predicted.x,
      startY: predicted.y,
      pageId: predicted.pageId || page.id,
      item: predicted,
      appearance,
      snapshot,
      captureTouch: selected,
      cycleSelectedOnTap: selected && event.pointerType !== 'touch' &&
        !event.shiftKey && !event.ctrlKey && !event.metaKey,
      selectionPayload: payload,
      elementSelector: '.oo-pdf-textbox',
      requiresLongPress: event.pointerType === 'touch' && coversMostOfPage(current, page),
    });
    // Source TextItem paint is in the native page raster. A cross-page cold
    // hold must mask its optimistic destination DOM ink until that raster flips.
    drag.nativeSourceText = true;
    // Umbau U4a1: a moved line frame keeps showing its glyph box (the frame moves with it).
    if (glyphOutline) {
      const glyphBox = current.lineGlyphBox, glyphAngle = textDisplayAngleRadians(current);
      drag.outlineRect = rect => textOutlineRect(rect, glyphBox, glyphAngle);
    }
    dragRef.current = drag;
    bindPdfDragReprojection(drag, moveDrag);
    drag.onCompositionState = () => {
      if (dragRef.current === drag && drag.armed && !drag.cancelled && !drag.completed) publishTextDragPreview(drag);
    };
    startNativeDragComposition(drag, current.textFrame === true ? 'form' : 'text', predicted, itemId);
    if (requiresExactPreview) {
      // Exact isolation is advisory for the preview. Pointer input starts on
      // the compositor immediately with an outline and upgrades in place if
      // the cached/native raster arrives before release.
      drag.appearance = {
        nativeTextFrameDragPreview: true,
        previewKind: 'outline',
        reason: 'preview-pending',
      };
      drag.previewPromise = Promise.resolve(onLoadTextFrameDragPreview(item)).then(nativeAppearance => {
        if (dragRef.current !== drag || drag.cancelled) return;
        if (!nativeAppearance) throw new Error('The exact native text preview is unavailable.');
        drag.appearance = nativeAppearance;
        drag.nativeAppearance = nativeAppearance;
        drag.snapshot = nativeAppearance.previewKind === 'raster' ? nativeAppearance.glyphDataUrl : '';
        if (drag.armed) setDragAppearance(nativeAppearance);
      }).catch(() => {
        if (dragRef.current !== drag || drag.cancelled) return;
        setDragPreviewStatus(tr("Exact text preview is unavailable; moving the frame outline instead."));
      });
    }
  };

  const startResize = (event, handle) => {
    event.stopPropagation();
    event.preventDefault();
    const predicted = predictedTextEditFromStore(current, textStore, itemId, page);
    onSelect(selectionPayload(predicted.pageId || page.id, predicted));
    if (locked) return;
    const nativeReflow = current.textFrame === true && typeof onLoadTextFrameReflowPreview === 'function';
    // An original PDF source Text is promoted to a verified frame only by the
    // commit. Its sampled bitmap is not a reflow candidate and global
    // responsive image CSS may squeeze it inside a narrowing box, so keep the
    // live native page paint and show only the changing frame until release.
    // TextItem itself is the canonical PDF source-text path (`itemId` is the
    // source identity used by the commit/binding resolver). It intentionally
    // does not require a projected Stable ID: plain PDF.js text runs acquire
    // that binding during promotion, and an earlier color/move edit may still
    // be an ordinary non-frame source item. TextEditObject (a line moved onto
    // another page) passes no reflow loader and cannot enter this branch.
    const nativePromotionOutline = current.textFrame !== true &&
      typeof onLoadTextFrameReflowPreview === 'function';
    const appearance = nativeReflow || nativePromotionOutline
      ? { nativeTextFrameDragPreview: true, nativeTextFrameReflowPreview: true, previewKind: 'outline', reason: 'reflow-pending' }
      : onSampleTextAppearance?.(item) || {};
    const snapshot = nativeReflow || nativePromotionOutline ? '' : appearance.glyphDataUrl || current.dataUrl || onCapture?.(item);
    if (event.pointerType === 'touch' && !event.isPrimary) return;
    const drag = preparePdfDrag(event, {
      zoom,
      pageSize: pageDimensions(page),
      handle,
      edit: predicted,
      appearance,
      snapshot,
      elementSelector: '.oo-pdf-textbox',
      crossPage: false,
    });
    // u4a1-review-leftovers (Florian: a jump is a blocker): a line that shows its glyph box keeps showing it while a grip
    // resizes the frame and after: the box keeps its distance to each frame edge (glyphBoxFollowingFrame), the draft
    // and the commit carry it (lineGlyphBox with followsFrame), so pressing and letting go do not move the frame.
    const glyphAngle = textDisplayAngleRadians(current);
    const shownGlyphBox = glyphOutline && textOutlineRect(predicted, current.lineGlyphBox, glyphAngle) !== predicted
      ? glyphBoxFollowingFrame(current.lineGlyphBox, predicted) : null;
    if (shownGlyphBox) {
      drag.glyphBox = shownGlyphBox;
      drag.outlineRect = rect => textOutlineRect(rect, shownGlyphBox, glyphAngle);
    }
    dragRef.current = drag;
    bindPdfDragReprojection(drag, moveDrag);
    drag.nativeReflow = nativeReflow;
    drag.nativePromotionOutline = nativePromotionOutline;
    drag.reflowAbort = nativeReflow ? new AbortController() : null;
    drag.restPreview = nativeReflow || resizeRestPreview === true;
    restPreviewRef.current?.cancel();
    restPreviewRef.current = drag.restPreview ? startTransformRestPreview(page.id, { kind: 'text', sourceId: itemId,
      hideSelector: textRestPreviewHideSelector(page.id, itemId), gestureKind: GestureKind.RESIZE, base: predicted,
      frame: { previous: clonePlain(current, {}) } }) : null;
    setDragPreviewStatus('');
    if (nativeReflow) drag.reflowQueue = createTextReflowPreviewQueue({
      request: nextEdit => onLoadTextFrameReflowPreview(item, nextEdit, drag.reflowAbort.signal),
      accept: result => {
        if (dragRef.current !== drag || drag.cancelled) return;
        drag.appearance = result || { ...appearance, reason: 'reflow-unavailable' };
        setDragAppearance(drag.appearance);
        setDragPreviewStatus(drag.appearance.previewKind === 'outline'
          ? tr("Exact reflow is shown after release; the frame remains resizable.") : '');
      },
      reject: () => {
        if (dragRef.current !== drag || drag.cancelled) return;
        drag.appearance = { ...appearance, reason: 'reflow-unavailable' };
        setDragAppearance(drag.appearance);
        setDragPreviewStatus(tr("Exact reflow is shown after release; the frame remains resizable."));
      },
    });
  };

  const publishTextDragPreview = (drag) => {
    if (!drag.armed) return;
    const appearance = drag.appearance;
    const legacyStatus = appearance?.previewKind === 'outline' &&
        appearance.reason !== 'dom-frame-only' && !drag.nativeReflow
      ? drag.nativePromotionOutline
        ? 'Exact native reflow is shown after release; the original text remains unchanged while resizing.'
        : appearance.reason === 'upper-paint-overlap'
          ? 'Overlapping PDF layers are shown as an outline while moving.'
          : appearance.reason === 'destination-outside-proven-page'
            ? 'Text crossing pages is shown as an outline while moving.'
            : 'Complex PDF appearance is shown as an outline while moving.'
      : '';
    const status = textDragPreviewStatus(drag, legacyStatus);
    const previousStatus = drag.previewStatus || '';
    const changed = !drag.previewShown || drag.publishedAppearance !== appearance || previousStatus !== status;
    drag.previewShown = true;
    drag.previewStatus = status;
    // The native overlay is made visible in this same JS task. Remove an old
    // outline announcement before the browser can paint exact raster ink.
    if (previousStatus && !status && drag.compositionOverlay?.previewKind === 'raster' &&
        drag.compositionDestinationPrepared) {
      if (drag.inLayoutReprojection) setDragPreviewStatus('');
      else flushSync(() => setDragPreviewStatus(''));
    }
    if (!changed || drag.appearanceFrame) return;
    drag.appearanceFrame = requestAnimationFrame(() => {
      drag.appearanceFrame = requestAnimationFrame(() => {
        drag.appearanceFrame = 0;
        if (dragRef.current !== drag || drag.cancelled || drag.completed) return;
        drag.publishedAppearance = drag.appearance;
        setDragAppearance(drag.appearance || {});
        setDragPreviewStatus(drag.previewStatus || '');
      });
    });
  };
  const updateTextDrag = (drag, event) => {
    if (!armPdfDrag(drag, event)) return;
    const { dx: rawDx, dy: rawDy, zoom: layoutZoom } = currentPdfDragMotion(drag, event);
    const { dx, dy } = drag.handle ? { dx: rawDx, dy: rawDy } : moveSnapRuntime.resolve(event.pointerId, rawDx, rawDy, event, layoutZoom);
    const rawPatch = drag.handle
      ? textEditResizePatch(drag.edit, drag.handle, dx, dy, item, pageDimensions(page))
      // The box the drop snaps is the line's (textEditBase keeps `current`'s size); the drag's own edit has none.
      : heldDropPosition(drag, { x: drag.startX + dx, y: drag.startY + dy,
        w: Number(current.w ?? item.w), h: Number(current.h ?? item.h) }, layoutZoom);
    if (!rawPatch) return;
    const patch = rawPatch.resizeAnchorDisplay
      ? { ...rawPatch, resizeAnchorPdf: pdfPointForDisplayPoint(page, rawPatch.resizeAnchorDisplay) }
      : rawPatch;
    const nextAppearance = !drag.handle && drag.nativeAppearance
      ? textFrameDragPreviewForTranslation(drag.nativeAppearance, dx, dy) : drag.appearance;
    if (!drag.previewShown || nextAppearance?.previewKind !== drag.appearance?.previewKind ||
        nextAppearance?.reason !== drag.appearance?.reason) drag.appearance = nextAppearance;
    const outlineOnly = drag.appearance?.previewKind === 'outline';
    const unchangedText = !drag.nativeReflow && !outlineOnly && preserveSourceTextPreview(current, patch, currentText, sourceText, true);
    const nextEdit = textEditBase({
      dataUrl: drag.nativeReflow || outlineOnly ? '' : unchangedText ? (drag.snapshot || drag.appearance?.glyphDataUrl || current.dataUrl || '') : current.dataUrl,
      ...patch,
      ...(drag.handle && (current.block?.autoWidth === true || current.richTextAutoWidth === true)
        ? { richTextAutoWidth:false, block:{ ...(current.block || {}), autoWidth:false } }
        : {}),
      ...(drag.handle && drag.glyphBox ? { lineGlyphBox: drag.glyphBox } : {}),
    }, {
      appearance: drag.nativeReflow ? {} : drag.appearance,
      preserveSourceAppearance: unchangedText,
    });
    setDragDraft(drag, nextEdit);
    interactionDraftRuntime.updateRect(event.pointerId, drag.outlineRect ? drag.outlineRect(nextEdit) : nextEdit, layoutZoom);
    if (!drag.handle) trackDropPage(drag, nextEdit, layoutZoom);
    updateNativeDragComposition(drag, nextEdit);
    publishTextDragPreview(drag);
    positionNativeRasterPreview(nextEdit, layoutZoom);
    drag.reflowQueue?.schedule(nextEdit);
    if (drag.handle && drag.restPreview) restPreviewRef.current?.update(nextEdit);
    event.preventDefault();
  };
  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    updateTextDrag(drag, event);
  };
  const completeTextDrag = (drag, event) => {
    if (drag.completed || dragRef.current !== drag) return;
    drag.completed = true;
    drag.onCompositionState = null;
    drag.reflowQueue?.cancel();
    drag.reflowAbort?.abort();
    if (!drag.armed) {
      restPreviewRef.current?.cancel();
      restPreviewRef.current = null;
      commitDeferredSelectionCycle(drag, event, onSelect);
      if (event.pointerType === 'touch') {
        const previousTap = touchTapRef.current;
        const now = performance.now();
        if (
          previousTap &&
          now - previousTap.at < 300 &&
          Math.hypot(event.clientX - previousTap.x, event.clientY - previousTap.y) < 12
        ) {
          touchTapRef.current = null;
          // Opening the field can scroll the page. The browser would then send
          // its compatibility mouse press to the old screen point and blur
          // the new field. touchend still targets the original hit child,
          // even when editing replaces it between pointerup and touchend.
          drag.pressEvent?.target?.addEventListener('touchend', end => end.preventDefault(), {
            once: true, passive: false,
          });
          onStartEdit({ type: 'sourceText', sourceId: itemId, pageId: page.id }, current);
        } else {
          touchTapRef.current = { at: now, x: event.clientX, y: event.clientY };
        }
      }
      releasePreparedPdfDrag(drag);
      dragRef.current = null;
      setDragAppearance(null);
      setDragPreviewStatus('');
      return;
    }
    let pendingCommit = null;
    if (!drag.handle && drag.latest) {
      const latest = drag.latest;
      const snap = snapPageItemToBestPage(latest, zoom, latest.pageId || drag.pageId || page.id, drag.lastPointer);
      if (snap) {
        const targetPage = pages.find(candidate => candidate.id === snap.pageId) || page;
        const nextSourceRect = textTargetSourceRectForPatch(targetPage, latest, { x: snap.x, y: snap.y });
        const nextSourceBaseline = textTargetSourceBaselineForPatch(targetPage, latest, { x: snap.x, y: snap.y });
        const patch = {
          ...latest,
          pageId: snap.pageId,
          x: snap.x,
          y: snap.y,
          targetSourceX: nextSourceRect.x,
          targetSourceY: nextSourceRect.y,
          targetSourceW: nextSourceRect.w,
          targetSourceH: nextSourceRect.h,
          targetSourceBaselineX: nextSourceBaseline.x,
          targetSourceBaselineY: nextSourceBaseline.y,
        };
        setDragDraft(drag, patch);
        holdDroppedComposition(drag, patch);
        drag.affectedPageIds = [drag.pageId || page.id, patch.pageId];
        if (patch.pageId !== drag.pageId) {
          // PDF-A12: the new page shows the moved glyphs while the drop is held; only an outline is announced.
          drag.previewStatus = drag.compositionShownElsewhere ? ''
            : 'Text crossing pages is shown as an outline while moving.';
          // The release hold owns this status across the TextItem's page
          // re-parenting; the source component's local status must not race it.
          setDragPreviewStatus('');
        }
        pendingCommit = onMove(itemId, patch, { commitGesture: true, gestureReason: 'text-drop', gestureKind: GestureKind.MOVE, previousForCommit: drag.edit, pressedEdit: drag.item });
        if (snap.pageId !== drag.pageId) onSelect(selectionPayload(snap.pageId, patch));
      } else if (drag.latest) {
        pendingCommit = onMove(itemId, drag.latest, { commitGesture: true, gestureReason: 'text-drop', gestureKind: GestureKind.MOVE, previousForCommit: drag.edit, pressedEdit: drag.item });
      }
    } else if (drag.latest) {
      pendingCommit = onMove(itemId, drag.latest, { commitGesture: true, gestureReason: 'text-resize', gestureKind: GestureKind.RESIZE, previousForCommit: drag.edit });
    }
    if (drag.handle && drag.latest) restPreviewRef.current?.release(pendingCommit);
    else restPreviewRef.current?.cancel();
    restPreviewRef.current = null;
    // Umbau U2d1: a drop handed to the document keeps its draft until the document shows it; otherwise it goes.
    drafts.dragEnded(drag, Boolean(pendingCommit));
    if (!drag.compositionOverlay) drag.compositionLease?.cancel();
    finishPdfInteractionDraft(event.pointerId, pendingCommit, drag, (_reason, restoredHold) => {
      if (!shouldPublishPdfDragDismissal(dragRef, drag, restoredHold)) return;
      setDragAppearance(restoredHold?.drag?.appearance || null);
      setDragPreviewStatus(restoredHold?.drag?.previewStatus || '');
    });
    releasePreparedPdfDrag(drag);
    dragRef.current = null;
  };
  const finishDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    refreshPdfDragAtRelease(drag, event);
    completeTextDrag(drag, event);
  };
  const cancelDrag = (event) => {
    const drag = dragRef.current;
    if (event.type === 'lostpointercapture' && drag?.pointerReleased) return;
    if (!shouldCancelPdfDrag(drag, event)) return;
    restPreviewRef.current?.cancel();
    restPreviewRef.current = null;
    if (drag.armed) interactionDraftRuntime.end(event.pointerId, { commit: false });
    drafts.dragEnded(drag, false);
    const restoredHold = cancelNativeDragComposition(drag);
    releasePreparedPdfDrag(drag);
    drag.cancelled = true;
    drag.onCompositionState = null;
    drag.reflowQueue?.cancel();
    drag.reflowAbort?.abort();
    dragRef.current = null;
    setDragAppearance(restoredHold?.drag?.appearance || null);
    setDragPreviewStatus(restoredHold?.drag?.previewStatus || '');
  };
  return { startDrag, startResize, moveDrag, finishDrag, cancelDrag };
}
