// Umbau U5b3: PDFium's composition of a dragged object (start, each move, park and hold at the drop, cancel) and the
// end of an interaction draft. Moved verbatim out of pdf-tools-shell.jsx.
import { canPublishDragDismissal, dragCrossesPage, dragOriginPageId, dragTextSourceId, hasLivePdfCompositionRuntime } from './drag-composition-identity.js';
import { createReleaseOutline, discardFallbackOutlineOnPageChange } from './release-outline.js';
import { atomicDragTargetId, attemptAtomicGenerationSwitch, endAtomicDragGesture, notifyAtomicPageRepaint, setAtomicDragGesture, shownPageRevision } from './atomic-drag-gesture.js';
import { createDragCompositionOverlay } from './drag-composition-overlay.js';
import { interactionDraftRuntime } from './draft-runtime.js';
import { createHeldTextDestinationGuard } from './cold-text-destination-mask.js';
import { uid } from '../../../../web-kit/src/utils.js';

export function heldDragCompositions(surface) {
  if (!surface) return null;
  if (!(surface.pdfHeldDragOverlays instanceof Map)) surface.pdfHeldDragOverlays = new Map();
  return surface.pdfHeldDragOverlays;
}

export function shouldPublishPdfDragDismissal(dragRef, drag, restoredHold) {
  const registered = heldDragCompositions(drag?.compositionSurface)?.get(drag?.compositionKey)?.drag;
  return canPublishDragDismissal(dragRef.current, drag, restoredHold?.drag, registered);
}

function dragDestinationSurface(drag, pageId) {
  if (!pageId || pageId === dragOriginPageId(drag)) return drag?.compositionSurface;
  for (const sheet of document.querySelectorAll('.oo-pdf-sheet[data-page-id]')) {
    if (sheet.dataset.pageId === pageId) return sheet.querySelector('.oo-pdf-page-surface');
  }
  return drag?.compositionSurface;
}

function updateDragDestinationOutline(drag, edit) {
  const pageId = String(edit?.pageId || dragOriginPageId(drag));
  const surface = dragDestinationSurface(drag, pageId);
  const x = Number(edit?.x), y = Number(edit?.y), w = Number(edit?.w), h = Number(edit?.h);
  if (!surface || ![x, y, w, h].every(Number.isFinite)) return false;
  if (!drag.compositionFallbackOutline || drag.compositionFallbackPageId !== pageId) {
    drag.compositionFallbackOutline?.destroy();
    drag.compositionFallbackOutline = createReleaseOutline(surface, surface.pdfPageSize,
      [{ x, y, w, h }]);
    drag.compositionFallbackPageId = pageId;
    drag.compositionFallbackOrigin = { x, y };
  }
  return Boolean(drag.compositionFallbackOutline?.update(
    x - drag.compositionFallbackOrigin.x, y - drag.compositionFallbackOrigin.y));
}

function createColdHoldMemberMask(surface, items) {
  if (!surface || !Array.isArray(items) || !items.length) return null;
  const rules = [];
  for (const item of items) {
    const sourceId = String(item?.sourceId || '');
    if (!sourceId) continue;
    const id = CSS.escape(sourceId);
    if (item.type === 'text') {
      rules.push(`.oo-pdf-text-cover[data-source-id=${id}]`,
        `.oo-pdf-native-text-drag-preview[data-source-id=${id}]`,
        `.oo-pdf-textbox[data-source-id=${id}] :is(.oo-pdf-text-inline,.oo-pdf-text-snapshot)`);
    } else if (item.type === 'imageRegion') {
      rules.push(`.oo-pdf-imagebox[data-source-id=${id}] > :is(img,.oo-pdf-image-preview)`);
    }
  }
  if (!rules.length) return null;
  const style = document.createElement('style');
  style.dataset.pdfColdHoldMask = 'true';
  // Only visual duplicates are hidden. Hit surfaces, selection frames, resize
  // handles and unrelated editors stay interactive while the old PDF raster
  // remains the honest source image under the destination outline.
  style.textContent = `${rules.join(',')} { visibility: hidden !important; }`;
  surface.appendChild(style);
  return { destroy: () => style.remove() };
}

export function startNativeDragComposition(drag, targetKind, edit, sourceId) {
  const surface = drag?.element?.closest?.('.oo-pdf-page-surface');
  // Without a native session the semantic DOM draft is the actual preview.
  // A loader function may still be installed on the surface, but returns null.
  if (!hasLivePdfCompositionRuntime(drag, surface)) return;
  const compositionKey = `${targetKind}:${sourceId}`;
  drag.compositionTarget = { targetKind, edit, sourceId };
  // A refused/unavailable loader still needs a stable source identity and
  // surface for the honest destination outline and its release hold.
  drag.compositionKey = compositionKey;
  drag.compositionOrigin = { x: Number(edit.x), y: Number(edit.y) };
  drag.compositionSurface = surface;
  const held = heldDragCompositions(surface)?.get(compositionKey);
  if (held?.key === compositionKey && held.overlay) {
    // A pointerdown may still be a tap. Transfer only once the next gesture
    // crosses drag slop, so a tap cannot strand the older release hold.
    drag.pendingHeldComposition = held;
    return;
  }
  const lease = surface?.pdfDragCompositionLoader?.(sourceId, targetKind, edit,
    { caller: 'gesture', gesture: true });
  if (!lease) {
    // A refusal may be transient: right after a commit the page still shows the older revision, so the gate
    // refuses a composition of the new one until that page has painted. The drag asks again while it moves, at
    // most every 100 ms (a refused ask is cheap).
    drag.compositionRetryAt = Date.now() + 100;
    return;
  }
  drag.compositionRetryAt = 0;
  drag.compositionLease = lease;
  // The sharp stage (PDF-F56) replaces the quick raster: in the overlay when one is shown (also while it is held
  // after the release), otherwise in the preview the overlay will be made from.
  lease.onSharp?.(sharp => {
    if (drag.cancelled || !surface.isConnected) return;
    if (drag.compositionOverlay) {
      if (drag.compositionOverlay.lease === lease) drag.compositionOverlay.upgrade?.(sharp);
    } else if (drag.compositionReady) drag.compositionReady = sharp;
  });
  void lease.promise.then(quick => {
    if (drag.cancelled || drag.completed || !surface.isConnected) return;
    if (!quick && lease.requestInvalid === true && !lease.cancelled) {
      // On a dense page a commit's new page epoch reaches the page's inspection only with its re-inspection, ~1 s
      // after the commit answer (real plan): until then the worker refuses the request as invalid. That is not the
      // drag's outcome; ask again (the loader keys the next request to the current inspection).
      if (drag.compositionLease === lease) drag.compositionLease = null;
      drag.compositionRetryAt = Date.now() + 100;
      return;
    }
    const preview = quick?.previewKind === 'raster' && lease.sharpPreview ? lease.sharpPreview : quick;
    drag.compositionOutcome = lease.cancelled
      ? { previewKind: 'outline', reason: 'Drag composition cancelled.' }
      : preview || { previewKind: 'outline', reason: 'native-composition-unavailable' };
    if (preview?.previewKind === 'raster' && !lease.cancelled) {
      drag.compositionReady = preview;
      if (drag.armed) updateNativeDragComposition(drag, drag.latest || edit);
    }
    drag.onCompositionState?.();
  }).catch(error => {
    if (drag.cancelled || drag.completed || !surface.isConnected) return;
    drag.compositionOutcome = { previewKind: 'outline', reason: error?.message || String(error) };
    drag.onCompositionState?.();
  });
}

function setNativeDragCompositionPrepared(drag, prepared) {
  if (drag.compositionDestinationPrepared === prepared) return prepared;
  drag.compositionDestinationPrepared = prepared;
  drag.onCompositionState?.();
  return prepared;
}

function inheritCompositionPins(drag, held, staleCovered) {
  const inherited = held?.drag?.compositionPinRevisions || null;
  const hasRasterCleanup = held?.overlay?.hasRasterSourceCleanup === true ||
    held?.overlay?.previewKind === 'raster';
  if (!inherited && (staleCovered || !hasRasterCleanup)) return;
  const pins = { ...(inherited || {}) };
  if (!staleCovered && hasRasterCleanup) {
    const runtime = drag.releaseRuntime || drag.compositionSurface?.pdfReleaseRuntime;
    const pages = new Set([...(runtime?.atomicHoldPages?.get(held.holdId) || []),
      held.drag?.pageId, held.drag?.latest?.pageId, drag.pageId, drag.latest?.pageId].filter(Boolean));
    for (const pageId of pages) {
      if (pins[pageId] == null) pins[pageId] = shownPageRevision(runtime, pageId, drag.pageRotation);
    }
  }
  drag.compositionPinRevisions = pins;
}

function parkHeldDragComposition(drag, held, nextEdit) {
  drag.transferredOverlayState = held.overlay.snapshot?.() || null;
  const staleCovered = held.overlay.addStale?.(Number(held.latest?.x) - held.origin.x,
    Number(held.latest?.y) - held.origin.y) === true;
  held.overlay.park?.();
  held.drag.compositionTransferred = true;
  held.parkedSuccessor = drag;
  drag.compositionOverlay = held.overlay;
  drag.compositionLease = held.drag.compositionLease;
  drag.compositionOrigin = held.origin;
  drag.transferredHeldComposition = held;
  drag.compositionTransferDenied = true;
  drag.compositionStaleCoverageFailed = !staleCovered;
  inheritCompositionPins(drag, held, staleCovered);
  drag.compositionOutcome = { previewKind: 'outline',
    reason: staleCovered ? 'foreign-generation' : 'stale-coverage-unproved' };
  if (heldDragCompositions(drag.compositionSurface)?.get(drag.compositionKey) === held) {
    heldDragCompositions(drag.compositionSurface).delete(drag.compositionKey);
  }
  drag.pendingHeldComposition = null;
  setAtomicDragGesture(drag, false);
  setNativeDragCompositionPrepared(drag, false);
  updateDragDestinationOutline(drag, nextEdit);
  return false;
}

export function updateNativeDragComposition(drag, nextEdit) {
  if (!drag?.armed || !nextEdit) return false;
  if (!drag.compositionTarget && !drag.compositionSurface) return false;
  if (drag.compositionTransferDenied) {
    setNativeDragCompositionPrepared(drag, false);
    updateDragDestinationOutline(drag, nextEdit);
    return false;
  }
  if (!drag.compositionOverlay && drag.pendingHeldComposition) {
    const held = drag.pendingHeldComposition;
    if (heldDragCompositions(drag.compositionSurface)?.get(drag.compositionKey) === held) {
      const gate = drag.compositionSurface?.pdfReleaseRuntime?.atomicGeneration;
      const heldState = held.overlay.snapshot?.() || null;
      const compatible = !dragCrossesPage(drag, nextEdit) &&
        held.overlay.previewKind === 'raster' && heldState?.parked !== true &&
        (!gate || gate.canShowComposition({
        pages: [drag.pageId || drag.edit?.pageId].filter(Boolean),
        baseRevision: held.baseRevision,
        targetId: atomicDragTargetId(drag), kind: 'move',
      }));
      if (!compatible) {
        return parkHeldDragComposition(drag, held, nextEdit);
      }
      drag.transferredOverlayState = heldState;
      const staleCovered = held.overlay.addStale(Number(held.latest?.x) - held.origin.x,
        Number(held.latest?.y) - held.origin.y);
      // A restricted full transfer cannot leave the predecessor sprite at
      // its older target. Use the same parked outline and revision pin as an
      // incompatible takeover when the fixed crop cannot cover that target.
      if (!staleCovered) return parkHeldDragComposition(drag, held, nextEdit);
      held.drag.compositionTransferred = true;
      drag.compositionOverlay = held.overlay;
      drag.compositionTransferOutlineOnly = false;
      drag.compositionOutcome = held.drag.compositionOutcome || drag.compositionOutcome;
      drag.compositionLease = held.drag.compositionLease;
      drag.compositionOrigin = held.origin;
      drag.transferredHeldComposition = held;
      inheritCompositionPins(drag, held, staleCovered);
      heldDragCompositions(drag.compositionSurface).delete(drag.compositionKey);
      setAtomicDragGesture(drag, drag.compositionOverlay?.previewKind === 'raster');
    } else if (!drag.compositionLease && drag.compositionTarget) {
      const { targetKind, edit, sourceId } = drag.compositionTarget;
      startNativeDragComposition(drag, targetKind, edit, sourceId);
    }
    drag.pendingHeldComposition = null;
  } else if (!drag.compositionOverlay && !drag.compositionLease && drag.compositionTarget &&
      drag.compositionRetryAt && Date.now() >= drag.compositionRetryAt && !drag.completed && !drag.cancelled) {
    // The gesture's own request was refused at pointer down (a drag right after a text edit: the page had not
    // painted the commit yet). Ask again for a composition of the current revision; the gate still decides.
    const { targetKind, edit, sourceId } = drag.compositionTarget;
    startNativeDragComposition(drag, targetKind, edit, sourceId);
  }
  if (dragCrossesPage(drag, nextEdit)) {
    // B/S/U is prepared for one page. A previously proved source cleanup
    // stays visible; its destination sprite cannot cross the page boundary.
    drag.compositionOverlay?.update(Number(drag.compositionSurface?.pdfPageSize?.width || 1000) * 2, 0);
    drag.compositionCrossPageCold = !drag.compositionOverlay;
    setNativeDragCompositionPrepared(drag, false);
    updateDragDestinationOutline(drag, nextEdit);
    return false;
  }
  drag.compositionCrossPageCold = false;
  if (!drag.compositionOverlay && drag.compositionReady) {
    const gate = drag.compositionSurface?.pdfReleaseRuntime?.atomicGeneration;
    if (gate && !gate.canShowComposition({
      pages: [drag.pageId || drag.edit?.pageId].filter(Boolean),
      baseRevision: Number(drag.compositionReady.revision),
      targetId: atomicDragTargetId(drag), kind: 'move',
    })) {
      drag.compositionTransferDenied = true;
      setNativeDragCompositionPrepared(drag, false);
      updateDragDestinationOutline(drag, nextEdit);
      return false;
    }
    const overlay = createDragCompositionOverlay(
      drag.compositionSurface, drag.compositionSurface?.pdfPageSize, drag.compositionReady);
    if (overlay) {
      drag.compositionLease?.retain();
      let destroyed = false;
      drag.compositionOverlay = Object.freeze({
        element: overlay.element,
        previewKind: 'raster',
        hasRasterSourceCleanup: true,
        update: overlay.update, addStale: overlay.addStale, showOn: overlay.showOn, hideElsewhere: overlay.hideElsewhere,
        snapshot: overlay.snapshot, restore: overlay.restore, park: overlay.park,
        layout: overlay.layout, upgrade: overlay.upgrade, lease: drag.compositionLease,
        destroy() {
          if (destroyed) return;
          destroyed = true;
          overlay.destroy();
          drag.compositionLease?.release();
        },
      });
      setAtomicDragGesture(drag, true);
    }
  }
  if (!drag.compositionOverlay || !drag.compositionOrigin) {
    setNativeDragCompositionPrepared(drag, false);
    updateDragDestinationOutline(drag, nextEdit);
    return false;
  }
  let prepared = drag.compositionOverlay.update(
    Number(nextEdit.x) - drag.compositionOrigin.x,
    Number(nextEdit.y) - drag.compositionOrigin.y,
    drag.destinationOffPage === true,
  );
  // The target sheet can show the same prepared text or image sprite. A cold composition
  // still uses the destination outline until both pages have painted the committed revision.
  const movableSprite = drag.nativeSourceText === true || drag.compositionTarget?.targetKind === 'image';
  const elsewhere = drag.destinationOffPage === true && movableSprite ? drag.dropTarget : null;
  const target = elsewhere && dragDestinationSurface(drag, elsewhere.pageId);
  const shownElsewhere = Boolean(target && target !== drag.compositionSurface &&
    drag.compositionOverlay.showOn?.(target, target.pdfPageSize,
      Number(elsewhere.x) - drag.compositionOrigin.x, Number(elsewhere.y) - drag.compositionOrigin.y));
  if (shownElsewhere) prepared = true;
  else drag.compositionOverlay.hideElsewhere?.();
  drag.compositionShownElsewhere = shownElsewhere;
  if (prepared) {
    drag.compositionFallbackOutline?.destroy();
    drag.compositionFallbackOutline = null;
  } else updateDragDestinationOutline(drag, nextEdit);
  return setNativeDragCompositionPrepared(drag, prepared);
}

// The drop may have moved the box back to the grab area: hold the real result.
export function holdDroppedComposition(drag, patch) {
  if (dragCrossesPage(drag, patch)) return;
  drag.destinationOffPage = false;
  updateNativeDragComposition(drag, patch);
}

export function cancelNativeDragComposition(drag) {
  if (!drag) return null;
  endAtomicDragGesture(drag);
  let held = drag.transferredHeldComposition;
  let restorationState = drag.transferredOverlayState;
  // A newer gesture may have inherited this overlay while an intermediate
  // release was rejected. Restore the nearest still-open predecessor, never
  // a closed/rejected hold from the middle of that chain.
  while (held?.closed) {
    restorationState = held.drag?.transferredOverlayState;
    held = held.drag?.transferredHeldComposition || null;
  }
  const ownerSurface = held?.drag?.compositionSurface || drag.compositionSurface;
  const heldRecords = heldDragCompositions(ownerSurface);
  if (heldRecords?.get(drag.compositionKey)?.drag === drag) {
    heldRecords.delete(drag.compositionKey);
  }
  if (held && ownerSurface?.isConnected) {
    held.drag.compositionTransferred = false;
    held.parkedSuccessor = null;
    drag.compositionOwnOutline?.destroy();
    drag.compositionOwnOutline = null;
    drag.compositionFallbackOutline?.destroy();
    drag.compositionFallbackOutline = null;
    if (!held.overlay.restore?.(restorationState)) {
      held.overlay.update(Number(held.latest?.x) - held.origin.x,
        Number(held.latest?.y) - held.origin.y);
    }
    // The open predecessor owns its physical overlay even if an unexpected
    // independent record has the same key. Park its destination in that
    // defensive case, leaving source cleanup until its own hold dismisses.
    if (heldRecords.has(held.key)) {
      held.overlay.park?.();
      const runtime = ownerSurface.pdfReleaseRuntime;
      if (runtime) runtime.dragOwnershipDiagnostics = [
        ...(runtime.dragOwnershipDiagnostics || []).slice(-15),
        { code: 'independent-same-key-hold', key: held.key, at: performance.now() },
      ];
    } else heldRecords.set(held.key, held);
    drag.compositionOverlay = null;
    drag.compositionLease = null;
    drag.transferredHeldComposition = null;
    return held;
  }
  drag.compositionLease?.cancel();
  drag.compositionOverlay?.destroy();
  drag.compositionOwnOutline?.destroy();
  drag.compositionOwnOutline = null;
  drag.compositionFallbackOutline?.destroy();
  drag.compositionFallbackOutline = null;
  drag.transferredHeldComposition = null;
  return null;
}

export function finishPdfInteractionDraft(pointerId, pendingCommit, drag = null, onDismiss = null) {
  const draft = interactionDraftRuntime.end(pointerId, { commit: true });
  const runtime = drag?.releaseRuntime;
  const crossPage = dragCrossesPage(drag);
  // PDF-A12: the new page already shows the moved pixels where the drop put them; they stay until it paints them.
  const shownElsewhere = crossPage && drag?.compositionShownElsewhere === true &&
    drag.compositionOverlay?.previewKind === 'raster';
  if (drag?.compositionOverlay && crossPage) {
    drag.compositionOverlay.update(Number(drag.compositionSurface?.pdfPageSize?.width || 1000) * 2, 0);
    drag.compositionDestinationPrepared = shownElsewhere;
  }
  if (drag?.compositionOverlay && drag.compositionDestinationPrepared === false) {
    updateDragDestinationOutline(drag, drag.latest);
  }
  if (drag?.compositionOverlay && drag.compositionFallbackOutline) {
    const overlay = drag.compositionOverlay;
    const outline = drag.compositionFallbackOutline;
    drag.compositionOwnOutline = outline;
    drag.compositionFallbackOutline = null;
    drag.compositionOverlay = Object.freeze({
      previewKind: 'outline',
      hasRasterSourceCleanup: overlay.hasRasterSourceCleanup,
      update: overlay.update,
      addStale: overlay.addStale,
      snapshot: () => ({ inherited: overlay.snapshot?.(), own: outline.snapshot?.() }),
      restore(state) {
        const inherited = overlay.restore?.(state?.inherited);
        const own = outline.restore?.(state?.own);
        return inherited !== false && own !== false;
      },
      park() { overlay.park?.(); outline.park?.(); },
      layout: overlay.layout,
      destroy() {
        outline.destroy();
        // A parked inherited overlay may already have been retired when its
        // predecessor painted.
        if (drag.destroyedOverlays?.has(overlay)) return;
        (drag.destroyedOverlays ||= new Set()).add(overlay);
        overlay.destroy();
      },
    });
  }
  if (drag && !drag.compositionOverlay && pendingCommit && typeof pendingCommit.then === 'function') {
    const surface = dragDestinationSurface(drag, drag.latest?.pageId) || drag.compositionSurface ||
      drag.element?.closest?.('.oo-pdf-page-surface') ||
      drag.selectionNode?.closest?.('.oo-pdf-page-surface');
    const latest = drag.latest;
    const rects = drag.items?.length && drag.bounds
      ? [{ ...drag.bounds, x: drag.bounds.x + Number(latest?.dx || 0),
        y: drag.bounds.y + Number(latest?.dy || 0) }]
      : latest ? [{ x: Number(latest.x), y: Number(latest.y),
        w: Number(latest.w), h: Number(latest.h) }] : [];
    // A cross-page drop is snapped only at pointerup. The outline used while
    // moving still belongs to the source surface and must not be relabelled
    // as a destination-page hold.
    discardFallbackOutlineOnPageChange(drag, latest?.pageId);
    const outline = drag.compositionFallbackOutline ||
      createReleaseOutline(surface, surface?.pdfPageSize, rects);
    if (outline) {
      drag.compositionFallbackOutline = null;
      drag.compositionFallbackPageId = latest?.pageId || drag.compositionFallbackPageId;
      drag.compositionSurface = surface;
      drag.compositionOverlay = outline;
      drag.compositionOrigin = drag.compositionFallbackOrigin ||
        { x: Number(latest?.x || 0), y: Number(latest?.y || 0) };
      drag.compositionKey = drag.compositionKey ||
        `fallback:${drag.ann?.id || drag.edit?.sourceId || pointerId}`;
      if (drag.items?.length > 1) {
        const mask = createColdHoldMemberMask(drag.selectionNode?.closest?.('.oo-pdf-page-surface') ||
          drag.compositionSurface, drag.items);
        if (mask) {
          drag.compositionOverlay = Object.freeze({
            destroy() { mask.destroy(); outline.destroy(); },
          });
        }
      }
    }
  }
  if (drag?.nativeSourceText && crossPage && drag.compositionOverlay) {
    const guard = createHeldTextDestinationGuard(drag.compositionSurface,
      drag.latest.pageId, dragTextSourceId(drag),
      shownElsewhere ? '' : 'Text crossing pages is shown as an outline while moving.');
    if (guard) {
      const overlay = drag.compositionOverlay;
      drag.compositionOverlay = Object.freeze({
        ...overlay,
        destroy() { guard.destroy(); overlay.destroy(); },
      });
    }
  }
  const pageIds = [...new Set([
    ...(drag?.affectedPageIds || []), drag?.pageId, drag?.edit?.pageId,
    drag?.ann?.pageId, drag?.latest?.pageId,
    ...Object.keys(drag?.compositionPinRevisions || {}),
  ].filter(Boolean))];
  const holdId = `${drag?.compositionKey || 'gesture'}:${pointerId}:${uid()}`;
  const targetId = atomicDragTargetId(drag);
  const shownBase = shownPageRevision(runtime, pageIds[0], drag?.pageRotation);
  const baseRevision = Number(drag?.transferredHeldComposition?.baseRevision ??
    drag?.compositionReady?.revision ?? shownBase);
  const holdKind = drag?.handle || drag?.mode && drag.mode !== 'move' ||
    drag?.latest?.groupTransform ? 'other' : 'move';
  let heldRecord = null;
  const hold = runtime?.releaseHandoff && pendingCommit && typeof pendingCommit.then === 'function' && pageIds.length
    ? runtime.releaseHandoff.begin(holdId, pageIds, reason => {
      if (heldRecord) heldRecord.closed = true;
      runtime.atomicGeneration?.endHold(holdId);
      runtime.atomicHoldHandles?.delete(holdId);
      runtime.atomicHoldPages?.delete(holdId);
      runtime.atomicHoldDiagnostics?.delete(holdId);
      notifyAtomicPageRepaint(runtime, pageIds);
      const parkedSuccessor = heldRecord?.parkedSuccessor;
      if (drag?.compositionTransferred && reason === 'painted' &&
          parkedSuccessor?.transferredHeldComposition === heldRecord) {
        // A parked overlay only hides this gesture's source and destination
        // until its own commit is painted. Its bitmaps predate that revision,
        // so keeping it would paint stale pixels over newer page content. The
        // successor continues as the cold outline gesture it already shows.
        if (parkedSuccessor.compositionOverlay === heldRecord.overlay) {
          parkedSuccessor.compositionOverlay = null;
          parkedSuccessor.compositionLease = null;
        }
        if (!parkedSuccessor.destroyedOverlays?.has(heldRecord.overlay)) {
          (parkedSuccessor.destroyedOverlays ||= new Set()).add(heldRecord.overlay);
          heldRecord.overlay.destroy();
          drag.compositionLease?.cancel();
        }
      }
      if (!drag?.compositionTransferred) {
        const rejectedTransfer = reason === 'rejected' && Boolean(drag?.transferredHeldComposition);
        const restoredHold = rejectedTransfer ? cancelNativeDragComposition(drag) : null;
        if (!rejectedTransfer) {
          if (drag?.compositionOverlay && !drag.destroyedOverlays?.has(drag.compositionOverlay)) {
            (drag.destroyedOverlays ||= new Set()).add(drag.compositionOverlay);
            drag.compositionOverlay.destroy();
          }
          drag?.compositionLease?.cancel();
          const records = heldDragCompositions(drag?.compositionSurface);
          if (records?.get(drag.compositionKey)?.drag === drag) {
            records.delete(drag.compositionKey);
          }
        }
        onDismiss?.(reason, restoredHold);
      }
    }, { autoPaint: !runtime.atomicGeneration }) : null;
  if (hold && Number.isSafeInteger(baseRevision) && baseRevision >= 0) {
    if (drag?.compositionPinRevisions) {
      // A cross-page destination joins the release hold only after pointerup.
      // Pin it before the active gesture exits, leaving no publish gap.
      for (const pageId of pageIds) {
        if (drag.compositionPinRevisions[pageId] == null) {
          drag.compositionPinRevisions[pageId] = shownPageRevision(runtime, pageId, drag.pageRotation);
        }
      }
    }
    runtime.atomicGeneration?.registerHold({
      id: holdId, pages: pageIds, baseRevision, targetId, kind: holdKind,
      pinRevisions: drag?.compositionPinRevisions || undefined,
    });
    runtime.atomicHoldHandles?.set(holdId, hold);
    runtime.atomicHoldPages?.set(holdId, pageIds);
    runtime.atomicHoldDiagnostics?.set(holdId,
      { pages: pageIds, startedAt: performance.now(), committedRevision: null, logged: false });
    notifyAtomicPageRepaint(runtime, pageIds);
  }
  endAtomicDragGesture(drag);
  if (hold && drag?.compositionOverlay && drag.compositionSurface) {
    heldRecord = {
      key: drag.compositionKey, overlay: drag.compositionOverlay,
      drag, origin: drag.compositionOrigin, latest: drag.latest, closed: false,
      holdId, baseRevision,
    };
    heldDragCompositions(drag.compositionSurface).set(drag.compositionKey, heldRecord);
  }
  const rollback = () => {
    draft?.restore?.();
    if (hold) hold.reject();
    else {
      const restoredHold = cancelNativeDragComposition(drag);
      onDismiss?.('rejected', restoredHold);
    }
    attemptAtomicGenerationSwitch(runtime);
  };
  const accept = () => {
    draft?.accept?.();
    if (hold) {
      const revision = Number(runtime.engine?.revision);
      runtime.atomicGeneration?.updateHoldRevision(holdId, revision);
      const holdDiagnostic = runtime.atomicHoldDiagnostics?.get(holdId);
      if (holdDiagnostic) holdDiagnostic.committedRevision = revision;
      hold.commit(revision);
      for (const pageId of pageIds) {
        if (runtime.atomicPageParticipation?.get(pageId) === false &&
            runtime.atomicOverviewViews?.has(pageId)) {
          runtime.atomicUrgentOverviewPages?.add(pageId);
          notifyAtomicPageRepaint(runtime, [pageId]);
        }
      }
      attemptAtomicGenerationSwitch(runtime);
    }
    else {
      const restoredHold = cancelNativeDragComposition(drag);
      onDismiss?.('painted', restoredHold);
    }
  };
  if (pendingCommit === false) {
    rollback();
  } else if (pendingCommit && typeof pendingCommit.then === 'function') {
    // Kernel-backed gestures publish persistent geometry only after the
    // transaction succeeds. Keep the imperative preview in place until then,
    // and restore the exact pre-gesture styles on a typed rejection/error.
    Promise.resolve(pendingCommit).then(
      result => { if (result === false) rollback(); else accept(); },
      rollback,
    );
  } else {
    queueMicrotask(accept);
  }
  return draft;
}
