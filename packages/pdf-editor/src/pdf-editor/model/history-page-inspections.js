export async function inspectHistoryDirtyPages({
  pages,
  dirtyPageIds,
  inspectPage,
  publishRuntimeInspection,
  reportFailure,
}) {
  const dirty = new Set(dirtyPageIds || []);
  const inspections = new Map();
  for (const page of (pages || []).filter(item => !dirty.size || dirty.has(item.id))) {
    try {
      const inspection = await inspectPage(page);
      publishRuntimeInspection(page, inspection);
      inspections.set(page.id, inspection);
    } catch (error) {
      reportFailure(page, error);
    }
  }
  return inspections;
}

export function projectHistoryPageInspections(document, inspections, projectPageInspection, engine) {
  if (!document || !inspections?.size) return document;
  const currentIndex = document.scene?.pdfiumObjectIndex || {};
  const pages = { ...(currentIndex.pages || {}) };
  for (const page of document.pages || []) {
    const inspection = inspections.get(page.id);
    if (!inspection) continue;
    pages[page.id] = projectPageInspection(page, inspection, pages[page.id]);
  }
  return {
    ...document,
    scene: {
      ...(document.scene || {}),
      pdfiumObjectIndex: {
        ...currentIndex,
        status: 'available',
        engine,
        pages,
      },
    },
  };
}

export function mergeProjectedHistoryPages(latest, projected, pageIds = []) {
  if (!latest || !projected) return latest;
  const validPageIds = new Set((latest.pages || []).map(page => page.id));
  const projectedPages = projected.scene?.pdfiumObjectIndex?.pages || {};
  const currentIndex = latest.scene?.pdfiumObjectIndex || {};
  const pages = { ...(currentIndex.pages || {}) };
  let changed = false;
  for (const pageId of new Set(pageIds || [])) {
    if (!validPageIds.has(pageId) || !Object.prototype.hasOwnProperty.call(projectedPages, pageId)) continue;
    pages[pageId] = projectedPages[pageId];
    changed = true;
  }
  if (!changed) return latest;
  return {
    ...latest,
    scene: {
      ...(latest.scene || {}),
      pdfiumObjectIndex: {
        ...currentIndex,
        status: projected.scene.pdfiumObjectIndex.status,
        engine: projected.scene.pdfiumObjectIndex.engine,
        pages,
      },
    },
  };
}

/**
 * A whole-document snapshot restore reports every page as dirty. Refreshing
 * hundreds of inspections synchronously keeps "Applying change" on screen for
 * seconds, although only the pages the user can see, has selected, or that the
 * undone transition touched need authoritative metadata right now. Every other
 * inspected page is forgotten so the lazy page mount path re-inspects it on
 * demand; pages that were never inspected stay untouched.
 */
export const HISTORY_IMMEDIATE_INSPECTION_LIMIT = 12;

export function planHistoryInspections({
  dirtyPageIds,
  restoredSnapshot = false,
  inspectedPageIds = [],
  priorityPageIds = [],
}) {
  const dirty = new Set(dirtyPageIds || []);
  // A wide commit (rotate all pages of a long document) is treated like a
  // snapshot restore: inspecting every page serially would hold the history
  // step for tens of seconds.
  if (!restoredSnapshot && dirty.size <= HISTORY_IMMEDIATE_INSPECTION_LIMIT) {
    return { immediate: dirty, deferred: new Set() };
  }
  const inspected = new Set(inspectedPageIds || []);
  const immediate = new Set([...priorityPageIds].filter(pageId => dirty.has(pageId)));
  const deferred = new Set([...dirty].filter(pageId => inspected.has(pageId) && !immediate.has(pageId)));
  return { immediate, deferred };
}

export function transitionTouchedPageIds(transition, pageIdForSource, annotationPageId) {
  const pageIds = new Set();
  if (!transition?.before || !transition?.after) return pageIds;
  for (const [collection, type] of [['textEdits', 'text'], ['imageEdits', 'image'], ['objectEdits', 'object']]) {
    const before = transition.before[collection] || {};
    const after = transition.after[collection] || {};
    for (const sourceId of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[sourceId] ?? null) === JSON.stringify(after[sourceId] ?? null)) continue;
      const pageId = pageIdForSource(sourceId, type);
      if (pageId) pageIds.add(pageId);
    }
  }
  const beforeAnnotations = new Map((transition.before.annotations || []).map(item => [item?.id, item]));
  const afterAnnotations = new Map((transition.after.annotations || []).map(item => [item?.id, item]));
  for (const id of new Set([...beforeAnnotations.keys(), ...afterAnnotations.keys()])) {
    const before = beforeAnnotations.get(id);
    const after = afterAnnotations.get(id);
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
    const pageId = annotationPageId(after || before);
    if (pageId) pageIds.add(pageId);
  }
  return pageIds;
}

/**
 * PDF-P6: whether an Undo/Redo's effects on one page can be applied to the page's current inspection without
 * inspecting it again before the step counts as done (as a forward move does): every effect is a transform of a
 * top-level object on this page that carries its confirmed binding, and the current inspection holds the whole page.
 * The authoritative inspection then follows when the editor is idle.
 */
export function historyEffectsPatchLocally({ effects = [], pageId, inspection, epochNeedsInspection = () => true }) {
  if (!pageId || !Array.isArray(effects) || !effects.length) return false;
  if (!inspection || !Array.isArray(inspection.objects)) return false;
  const batch = inspection.inspectionBatch;
  if (batch && (batch.complete === false || batch.nestedComplete === false)) return false;
  const pageEffects = effects.filter(effect => effect?.afterBinding?.pageId === pageId || effect?.pageId === pageId);
  if (pageEffects.length !== effects.length) return false;
  const local = effects.every(effect => (
    effect?.action === 'object.transform' &&
    typeof effect.stableId === 'string' && effect.stableId &&
    effect.afterBinding?.pageId === pageId &&
    effect.afterBinding?.descriptor && effect.afterBinding?.page &&
    effect.afterBinding.descriptor.nested !== true &&
    inspection.objects.some(object => object?.stableId === effect.stableId)
  ));
  return local && !epochNeedsInspection();
}

const PAGE_COMMAND_ACTIONS = new Set(['page.move', 'page.delete', 'page.duplicate']);

/**
 * Whether a history step's effects change only annotations or page entries (/VP): no inspected object changes, so the
 * step inspects nothing again.
 */
export function historyEffectsAreAnnotationOnly(effects = []) {
  return effects.length > 0 && effects.every(effect =>
    /^annotation\./u.test(String(effect?.action || '')) || effect?.action === 'page.set-entry');
}

/**
 * Whether a history step changes the page list or a page's geometry (its pages' inspections move or are read anew).
 */
export function historyEffectsChangeTopology(effects = [], { restoresDifferentPageTopology = false,
  restoresDifferentPageGeometry = false } = {}) {
  return effects.some(effect => PAGE_COMMAND_ACTIONS.has(effect?.action) ||
    (effect?.action === 'document.restore-snapshot' && (restoresDifferentPageTopology || restoresDifferentPageGeometry)));
}

/**
 * The pages a history step will inspect at once, known as soon as its native transaction has answered: the view asks
 * the worker for them then, while the kernel still saves its journal (twice on an Undo), and the step publishes them
 * where it did before (after its UI state). The same plan as the step's own (planHistoryInspections), less the pages
 * its effects patch locally. A page left out is inspected as before; one asked for that the step does not inspect
 * costs only worker time.
 */
export function historyInspectionPrefetchPageIds({
  result,
  restoresDifferentPageTopology = false,
  restoresDifferentPageGeometry = false,
  inspectedPageIds = [],
  priorityPageIds = [],
  inspectionOf = () => null,
}) {
  const effects = Array.isArray(result?.effects) ? result.effects : [];
  if (historyEffectsAreAnnotationOnly(effects)) return [];
  if (historyEffectsChangeTopology(effects, { restoresDifferentPageTopology, restoresDifferentPageGeometry })) return [];
  const { immediate } = planHistoryInspections({
    dirtyPageIds: new Set(result?.dirtyPages || []),
    restoredSnapshot: effects.some(effect => effect?.action === 'document.restore-snapshot'),
    inspectedPageIds,
    priorityPageIds,
  });
  return [...immediate].filter(pageId => !historyEffectsPatchLocally({
    effects, pageId, inspection: inspectionOf(pageId), epochNeedsInspection: () => false,
  }));
}
