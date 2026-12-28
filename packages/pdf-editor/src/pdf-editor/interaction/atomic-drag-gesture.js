// Umbau U5b3: the atomic drag gesture of a page (which object a drag holds, the page revision it shows, the switch to
// the next generation after the drop). Moved verbatim out of pdf-tools-shell.jsx.
import { normalizedDelta } from '../model/live-commit-runtime.js';
import { uid } from '../../../../web-kit/src/utils.js';

export function notifyAtomicPageRepaint(runtime, pages) {
  if (!runtime?.atomicPageRepaint) return;
  for (const pageId of new Set(pages || [])) {
    for (const callback of runtime.atomicPageRepaint.get(pageId) || []) callback();
  }
}

export function canonicalAtomicTargetId(kind, sourceId, textFrame = false) {
  const prefix = kind === 'text' || (kind === 'form' && textFrame) ? 'text'
    : kind === 'image' ? 'image' : kind === 'annotation' ? 'annotation' : 'object';
  return `${prefix}:${sourceId}`;
}

export function atomicDragTargetId(drag) {
  const key = String(drag?.compositionKey || '');
  const separator = key.indexOf(':');
  if (separator > 0 && !key.startsWith('multi:')) return canonicalAtomicTargetId(
    key.slice(0, separator), key.slice(separator + 1),
    drag?.item?.textFrame === true || drag?.compositionTarget?.edit?.textFrame === true,
  );
  if (drag?.ann?.id) return `annotation:${drag.ann.id}`;
  if (drag?.edit?.sourceId) return `text:${drag.edit.sourceId}`;
  return key || `gesture:${drag?.id || 'unknown'}`;
}

export function shownPageRevision(runtime, pageId, rotation = 0) {
  const shown = runtime?.lastShownRevision;
  const exact = shown?.get(`${pageId}:rotation-${normalizedDelta(rotation || 0)}`);
  if (Number.isSafeInteger(exact)) return exact;
  let newest = -1;
  for (const [key, revision] of shown || []) {
    if (key.startsWith(`${pageId}:rotation-`) && Number.isSafeInteger(revision)) {
      newest = Math.max(newest, revision);
    }
  }
  return newest >= 0 ? newest : Number(runtime?.engine?.revision ?? 0);
}

function canSkipAtomicEnterRepaint(runtime, pages, drag) {
  // A first move on an already sharp page needs controller ownership, but no
  // React repaint. Any pending, held, pinned, unmounted or ambiguously rotated
  // state keeps the existing repaint path.
  if (pages.length !== 1 || Object.keys(drag?.compositionPinRevisions || {}).length ||
      runtime.atomicHoldHandles?.size || runtime.pendingCommits?.size ||
      runtime.pendingObjectEdits?.size || runtime.gestureCommits?.size) return false;
  const pageId = pages[0];
  if (runtime.atomicGeneration?.hasBarrier(pageId)) return false;
  const rotation = runtime.atomicOverviewViews?.get(pageId)?.rotation;
  if (!Number.isFinite(rotation)) return false;
  const shown = runtime.lastShownRevision?.get(`${pageId}:rotation-${rotation}`);
  const coverageKey = runtime.atomicShownCoverageKeys?.get(pageId);
  return Number.isSafeInteger(shown) && shown === Number(runtime.engine?.revision) &&
    typeof coverageKey === 'string' && coverageKey.length > 0;
}

export function setAtomicDragGesture(drag, usesComposition) {
  if (!drag?.armed) return;
  const runtime = drag.releaseRuntime || drag.compositionSurface?.pdfReleaseRuntime ||
    drag.selectionNode?.closest?.('.oo-pdf-page-surface')?.pdfReleaseRuntime ||
    drag.element?.closest?.('.oo-pdf-page-surface')?.pdfReleaseRuntime;
  if (!runtime?.atomicGeneration) return;
  const pages = [...new Set([drag.pageId, drag.edit?.pageId, drag.ann?.pageId,
    drag.latest?.pageId, ...(drag.affectedPageIds || []),
    ...Object.keys(drag.compositionPinRevisions || {})].filter(Boolean))];
  if (!pages.length) return;
  if (!drag.atomicGestureId) drag.atomicGestureId = `gesture:${uid()}`;
  drag.releaseRuntime = runtime;
  const baseRevision = Number(drag.transferredHeldComposition?.baseRevision ??
    drag.compositionReady?.revision ?? shownPageRevision(runtime, pages[0], drag.pageRotation));
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) return;
  const skipRepaint = canSkipAtomicEnterRepaint(runtime, pages, drag);
  runtime.atomicGeneration.enterGesture({
    id: drag.atomicGestureId, pages, baseRevision,
    targetId: atomicDragTargetId(drag),
    kind: drag.handle || drag.mode && drag.mode !== 'move' ? 'other' : 'move',
    usesComposition: Boolean(usesComposition),
    pinRevisions: drag.compositionPinRevisions || undefined,
  });
  drag.atomicUsesComposition = Boolean(usesComposition);
  if (!skipRepaint) notifyAtomicPageRepaint(runtime, pages);
}

export function endAtomicDragGesture(drag) {
  if (!drag?.atomicGestureId) return;
  const runtime = drag.releaseRuntime;
  runtime?.atomicGeneration?.exitGesture(drag.atomicGestureId);
  drag.atomicGestureId = null;
  attemptAtomicGenerationSwitch(runtime);
  notifyAtomicPageRepaint(runtime, [drag.pageId, drag.edit?.pageId, drag.latest?.pageId,
    ...(drag.affectedPageIds || [])]);
}

export function atomicGenerationFault(runtime, pages, code, error = null) {
  const pageIds = [...new Set((pages || []).filter(Boolean))];
  const diagnostic = { code, pages: pageIds, revision: Number(runtime?.engine?.revision ?? -1),
    detail: error?.message || String(error || ''), at: performance.now() };
  runtime.atomicFaults = [...(runtime.atomicFaults || []).slice(-15), diagnostic];
  if (typeof window !== 'undefined') window.__fernworkPdfAtomicFault = diagnostic;
  console.error('[pdf] atomic generation fallback', diagnostic);
  for (const pageId of pageIds) {
    runtime.atomicGeneration?.terminalPage(pageId, code);
    runtime.releaseHandoff?.terminal(pageId, code);
    runtime.atomicShownCoverageKeys?.delete(pageId);
    // terminalPage forgets the controller's visibility state as well as its
    // failed hold. Keep the mounted page's last physical participation so the
    // next committed generation can switch without a scroll/remount event.
    if (runtime.atomicPageParticipation?.has(pageId)) {
      runtime.atomicGeneration?.setPageParticipating(pageId,
        runtime.atomicPageParticipation.get(pageId));
    }
  }
  notifyAtomicPageRepaint(runtime, pageIds);
  return false;
}

export function settleAtomicCommitRevision(runtime, result, atomicCommit) {
  const revision = Number(result.committedRevision);
  if (!Number.isSafeInteger(revision) || revision < 0) return;
  const pages = [...new Set(result.dirtyPages || atomicCommit?.pages || [])];
  if (!pages.length) return;
  const id = atomicCommit?.id || `external:${revision}`;
  if (runtime.atomicGeneration?.commitSettled({
    id, revision, pages,
    targetIds: atomicCommit?.targetIds || [],
    kind: atomicCommit?.kind || 'other',
  }) === false) {
    // A conflicting response can leave this identity in #pending. The
    // transaction itself has finished, so do not let that stale foreign
    // pending entry veto every later gesture on a recovered page.
    runtime.atomicGeneration?.commitRejected(id);
    atomicGenerationFault(runtime, pages, 'commit-identity-conflict');
  }
}

export function setAtomicPageParticipation(runtime, pageId, participating) {
  if (!runtime?.atomicGeneration || !pageId) return;
  const value = Boolean(participating);
  const previous = runtime.atomicPageParticipation?.get(pageId);
  runtime.atomicPageParticipation?.set(pageId, value);
  runtime.atomicGeneration.setPageParticipating(pageId, value);
  if (previous !== value) {
    if (!value && !runtime.atomicWithheldPages?.has(pageId) &&
        runtime.atomicOverviewViews?.has(pageId) &&
        [...(runtime.atomicHoldPages?.values() || [])].some(pages => pages.includes(pageId))) {
      runtime.atomicUrgentOverviewPages?.add(pageId);
      notifyAtomicPageRepaint(runtime, [pageId]);
    }
    attemptAtomicGenerationSwitch(runtime);
  }
}

export function withholdAtomicPage(runtime, pageId, surface, reason) {
  runtime?.atomicWithheldPages?.add(pageId);
  if (surface) {
    surface.classList.add('is-atomic-withheld');
    surface.dataset.atomicWithheldReason = reason;
  }
  runtime?.atomicUrgentOverviewPages?.delete(pageId);
  setAtomicPageParticipation(runtime, pageId, false);
  attemptAtomicGenerationSwitch(runtime);
}

export function revealAtomicPage(runtime, pageId, surface) {
  runtime?.atomicWithheldPages?.delete(pageId);
  if (surface) {
    surface.classList.remove('is-atomic-withheld');
    delete surface.dataset.atomicWithheldReason;
  }
  const viewport = surface?.closest?.('.oo-pdf-viewport')?.getBoundingClientRect();
  const pageRect = surface?.getBoundingClientRect();
  if (viewport && pageRect) setAtomicPageParticipation(runtime, pageId,
    pageRect.right > viewport.left && pageRect.left < viewport.right &&
    pageRect.bottom > viewport.top && pageRect.top < viewport.bottom);
}

// The controller is pure. Page views stage their candidate raster separately;
// this function flips all linked pages and dismisses their holds in one JS
// task, so the browser cannot present a mixed-revision frame in between.
export function attemptAtomicGenerationSwitch(runtime) {
  const gate = runtime?.atomicGeneration;
  if (!gate) return;
  for (const [id, entry] of runtime.atomicHoldDiagnostics || []) {
    const ageMs = performance.now() - entry.startedAt;
    if (ageMs < 3000 || entry.logged) continue;
    entry.logged = true;
    const diagnostic = { id, pages: entry.pages, ageMs: Math.round(ageMs),
      committedRevision: entry.committedRevision,
      engineRevision: Number(runtime.engine?.revision ?? -1) };
    if (typeof window !== 'undefined') window.__fernworkPdfAtomicHoldWait = diagnostic;
    console.warn('[pdf] drag release is waiting for page generation', diagnostic);
  }
  let plans;
  try { plans = gate.planSwitches(); }
  catch (error) {
    atomicGenerationFault(runtime, [...(runtime.atomicPageViews?.keys() || [])], 'plan-error', error);
    return;
  }
  for (const plan of plans) {
    const views = plan.pages.map(page => runtime.atomicPageViews?.get(page.pageId));
    const visiblePageIds = new Set(plan.pages.map(page => page.pageId));
    const offscreen = [...new Set(plan.dismissHoldIds.flatMap(id =>
      runtime.atomicHoldPages?.get(id) || []))]
      .filter(pageId => !visiblePageIds.has(pageId) && runtime.atomicOverviewViews?.has(pageId))
      .map(pageId => {
        const view = runtime.atomicOverviewViews.get(pageId);
        return { pageId, view, proposed: { pageId, revision: plan.pages[0]?.revision,
          coverageKey: `overview:${view.expectedRenderKey}` } };
      });
    let ready;
    try {
      ready = views.every((view, index) => view?.canFlip?.(plan.pages[index])) &&
        offscreen.every(({ pageId, view, proposed }) =>
          runtime.atomicWithheldPages?.has(pageId) || view.canFlip?.(proposed));
    }
    catch (error) {
      atomicGenerationFault(runtime, plan.pages.map(page => page.pageId), 'preflight-error', error);
      return;
    }
    if (!ready) continue;
    let applied;
    try { applied = gate.applySwitch(plan); }
    catch (error) {
      atomicGenerationFault(runtime, plan.pages.map(page => page.pageId), 'switch-error', error);
      return;
    }
    if (!applied) continue;
    for (let index = 0; index < applied.pages.length; index += 1) {
      try {
        if (views[index].flip(applied.pages[index]) === false) {
          atomicGenerationFault(runtime, applied.pages.map(page => page.pageId), 'flip-failed');
          return;
        }
      } catch (error) {
        atomicGenerationFault(runtime, applied.pages.map(page => page.pageId), 'flip-error', error);
        return;
      }
    }
    for (const { pageId, view, proposed } of offscreen) {
      if (runtime.atomicWithheldPages?.has(pageId)) continue;
      try {
        if (view.flip(proposed) === false ||
            gate.generationShown(proposed) === false) {
          atomicGenerationFault(runtime, [...visiblePageIds, pageId], 'offscreen-overview-flip-failed');
          return;
        }
      } catch (error) {
        atomicGenerationFault(runtime, [...visiblePageIds, pageId], 'offscreen-overview-flip-error', error);
        return;
      }
    }
    for (const id of applied.dismissHoldIds) {
      runtime.atomicHoldHandles?.get(id)?.end('painted');
      runtime.atomicHoldHandles?.delete(id);
    }
  }
  // When every linked page is offscreen, a current overview is the complete
  // visible handoff requirement. Mounted pages preflight their exact native
  // overview; truly unmounted pages have no old canvas to expose.
  let offscreenPlans;
  try { offscreenPlans = gate.planOffscreenHolds?.(Number(runtime.engine?.revision)) || []; }
  catch (error) {
    atomicGenerationFault(runtime, [...(runtime.atomicOverviewViews?.keys() || [])],
      'offscreen-plan-error', error);
    return;
  }
  for (const plan of offscreenPlans) {
    const mounted = plan.pages.filter(pageId => runtime.atomicOverviewViews?.has(pageId))
      .map(pageId => {
        const view = runtime.atomicOverviewViews.get(pageId);
        return { pageId, view, proposed: { pageId, revision: plan.revision,
          coverageKey: `overview:${view.expectedRenderKey}` } };
      });
    let ready;
    try { ready = mounted.every(({ pageId, view, proposed }) =>
      runtime.atomicWithheldPages?.has(pageId) || view.canFlip?.(proposed)); }
    catch (error) {
      atomicGenerationFault(runtime, plan.pages, 'offscreen-preflight-error', error);
      return;
    }
    if (!ready) continue;
    let applied;
    try { applied = gate.dismissOffscreenHolds(plan); }
    catch (error) {
      atomicGenerationFault(runtime, plan.pages, 'offscreen-dismiss-error', error);
      return;
    }
    if (!applied) continue;
    for (const { pageId, view, proposed } of mounted) {
      if (runtime.atomicWithheldPages?.has(pageId)) continue;
      try {
        if (view.flip(proposed) === false || gate.generationShown(proposed) === false) {
          atomicGenerationFault(runtime, plan.pages, 'offscreen-flip-failed');
          return;
        }
      } catch (error) {
        atomicGenerationFault(runtime, plan.pages, 'offscreen-flip-error', error);
        return;
      }
    }
    for (const id of applied.dismissHoldIds) {
      runtime.atomicHoldHandles?.get(id)?.end('painted');
      runtime.atomicHoldHandles?.delete(id);
    }
  }
}
