// Umbau U5a3: the inspection a live source commit publishes for its page, and the seam U5e builds on.
// - `inspectionAfterCommittedEffects`: the page inspection patched with the committed object (moved unchanged out of
//   pdf-tools-shell.jsx, with its matrix helpers).
// - `publishCommittedInspection`: every page publication of the commit goes through here (patched, the hit
//   inspection of a click, and the immediate whole re-inspection), with the inspection it was patched from (`base`) and
//   the stable ids the commit changed (`changedStableIds`, null = rebuild everything). U5e S0: the object list it
//   publishes is recorded as its base's list with those ids changed (model/object-delta.js), unless the two cannot be
//   compared (hit inspection, page in batches, another page epoch or page box); an Undo patch and a multi-object move
//   publish through here too.
import { textLinesAfterObjectChange } from './text-items-from-inspection.js';
import { CommandType } from './commands.js';
import { hasObjectsDelta, inspectionDeltaProblem, recordObjectsDelta } from './object-delta.js';
import { hasTopologyPreservingReplacementProof } from '../rendering/post-commit-inspection.js';

// U1c: the page's line list (textLines, textSource=pdfium) follows the committed object at once, not only with the
// page's next whole inspection (model/text-items-from-inspection.js textLinesAfterObjectChange).
// The objects a line is made of once a text command has written it anew; null when it was not, or when they are not known yet
// (pieces without an id of their own wait for the page's inspection).
function membersAfterRewrite(stableId, after, effects) {
  if (!after || !effects.some(effect => effect?.stableId === stableId && effect.structuralReplacement === true && String(effect.action || '').startsWith('text'))) return null;
  const members = after.logicalTextGroup?.members;
  if (!Array.isArray(members) || members.length < 2) return [stableId];
  return members.every(member => member?.stableId) ? members.map(member => member.stableId) : null;
}

/**
 * Whether one of the objects a commit deleted held others of this page inspection: a Form with its texts, as the text a
 * scanner's OCR lays under the picture. They went with it, and only the page read again says so.
 */
export function deletedObjectsHeldOthers(inspection, effects = []) {
  const gone = new Set((effects || []).filter(effect => effect?.action === CommandType.OBJECT_DELETE || effect?.action === 'delete').map(effect => effect.stableId));
  if (!gone.size || !Array.isArray(inspection?.objects)) return false;
  const holders = new Set(inspection.objects.filter(object => gone.has(object?.stableId)).map(object => object.objectId).filter(Boolean));
  return holders.size > 0 && inspection.objects.some(object => holders.has(object?.parentObjectId));
}

export function inspectionAfterCommittedEffects(inspection, stableId, effects = [], characterStyle = null) {
  const patched = inspectionObjectsAfterCommittedEffects(inspection, stableId, effects);
  if (patched === inspection || !Array.isArray(inspection?.textLines)) return patched;
  const before = (inspection.objects || []).find(object => object?.stableId === stableId) || null;
  const after = (patched.objects || []).find(object => object?.stableId === stableId) || null;
  const textLines = textLinesAfterObjectChange(inspection.textLines, stableId, before, after, membersAfterRewrite(stableId, after, effects), characterStyle);
  return textLines === inspection.textLines ? patched : { ...patched, textLines };
}

// inspectionAfterCommittedEffects for many stable ids at once, with exactly the result of applying it per id in turn:
// the effects are grouped once and the object list is copied once. Per id it filtered every effect and copied the
// page's whole object list (O(N²) for a gesture over N objects of a dense page, bulk-action-over-256-objects-rejected).
// Few ids, a list without objects or a list that names one id twice take the per-id way.
const REMOVED = Symbol('removed');
export function inspectionAfterCommittedEffectsForIds(inspection, stableIds, effects = []) {
  const ids = [...stableIds];
  const fold = () => ids.reduce((current, stableId) => inspectionAfterCommittedEffects(current, stableId, effects), inspection);
  if (!inspection || ids.length < 32 || !Array.isArray(inspection.objects)) return fold();
  let positions = new Map();
  for (const [index, object] of inspection.objects.entries()) {
    if (positions.has(object.stableId)) return fold();
    positions.set(object.stableId, index);
  }
  const effectsById = new Map();
  for (const effect of effects) {
    const stableId = effect?.stableId;
    if (!stableId) continue;
    if (!effectsById.has(stableId)) effectsById.set(stableId, []);
    effectsById.get(stableId).push(effect);
  }
  let objects = null;
  let live = inspection.objects.length;
  let meta = null;
  const compact = () => {
    objects = objects.filter(object => object !== REMOVED);
    positions = new Map(objects.map((object, index) => [object.stableId, index]));
  };
  for (const stableId of ids) {
    if (!stableId) continue;
    const objectEffects = effectsById.get(stableId);
    if (!objectEffects?.length) continue;
    if (!objects) {
      objects = [...inspection.objects];
      meta = { ...inspection };
    }
    const position = positions.get(stableId);
    const before = position === undefined ? null : objects[position];
    const linesBefore = meta.textLines;
    const finalEffect = objectEffects.at(-1);
    const confirmedBinding = finalEffect?.afterBinding;
    let after = null;
    if (confirmedBinding?.descriptor && confirmedBinding?.page) {
      const remainsOnPage = confirmedBinding.pageId === meta.pageId;
      const confirmedDescriptor = confirmedObjectDescriptor(confirmedBinding, finalEffect, objectEffects);
      if (remainsOnPage && position !== undefined) {
        objects[position] = confirmedDescriptor;
      } else if (remainsOnPage) {
        compact();
        objects = [...objects, confirmedDescriptor].sort((left, right) => left.objectIndex - right.objectIndex);
        positions = new Map(objects.map((object, index) => [object.stableId, index]));
        live += 1;
      } else if (position !== undefined) {
        objects[position] = REMOVED;
        positions.delete(stableId);
        live -= 1;
      }
      meta = { ...meta, ...(remainsOnPage ? confirmedBinding.page : {}) };
      after = remainsOnPage ? confirmedDescriptor : null;
    } else {
      const deleted = finalEffect?.action === CommandType.OBJECT_DELETE || finalEffect?.action === 'delete';
      if (deleted) {
        if (position !== undefined) {
          objects[position] = REMOVED;
          positions.delete(stableId);
          live -= 1;
        }
        meta = { ...meta, objectCount: Math.max(0, Number(meta.objectCount || live + 1) - 1) };
      } else {
        if (position !== undefined) {
          after = objectAfterEffects(before, objectEffects);
          objects[position] = after;
        }
        meta = { ...meta, objectCount: meta.objectCount };
      }
    }
    if (Array.isArray(linesBefore)) {
      const textLines = textLinesAfterObjectChange(linesBefore, stableId, before, after, membersAfterRewrite(stableId, after, objectEffects));
      if (textLines !== linesBefore) meta.textLines = textLines;
    }
  }
  if (!objects) return inspection;
  return { ...meta, objects: objects.filter(object => object !== REMOVED) };
}

function confirmedObjectDescriptor(confirmedBinding, finalEffect, objectEffects) {
  // A native image's effect reports the uncut stream's bounds. The fresh binding already includes
  // its transformed clip and is authoritative for the visible quad, even after a later move.
  if (confirmedBinding.descriptor.pictureCrop) return { ...confirmedBinding.descriptor,
    ...(finalEffect.semanticSourceId ? { semanticSourceId: finalEffect.semanticSourceId } : {}) };
  return objectEffects.reduce((next, effect) => {
    const beforePageMatrix = pdfMatrixObject(next.pageMatrix || next.matrix);
    const afterMatrix = pdfMatrixObject(effect.afterMatrix);
    const pageDelta = !next.nested && beforePageMatrix && afterMatrix
      ? multiplyPdfMatrixObjects(afterMatrix, invertPdfMatrixObject(beforePageMatrix))
      : null;
    const pageQuad = pageDelta && Array.isArray(next.pageQuad)
      ? next.pageQuad.map(point => transformPointWithPdfMatrix(pageDelta, point))
      : next.pageQuad;
    return {
      ...next,
      ...(effect.afterBounds
        ? {
            bounds: effect.afterBounds,
            ...(!next.nested ? { pageBounds: effect.afterBounds } : {}),
          }
        : {}),
      ...(effect.afterMatrix
        ? {
            matrix: effect.afterMatrix,
            ...(!next.nested ? { pageMatrix: effect.afterMatrix, pageQuad } : {}),
          }
        : {}),
    };
  }, {
    ...confirmedBinding.descriptor,
    ...(finalEffect.semanticSourceId ? { semanticSourceId: finalEffect.semanticSourceId } : {}),
  });
}

function objectAfterEffects(object, objectEffects) {
  return objectEffects.reduce((next, effect) => {
    const beforePageMatrix = pdfMatrixObject(next.pageMatrix || next.matrix);
    const afterMatrix = pdfMatrixObject(effect.afterMatrix);
    const pageDelta = !next.nested && beforePageMatrix && afterMatrix
      ? multiplyPdfMatrixObjects(afterMatrix, invertPdfMatrixObject(beforePageMatrix))
      : null;
    const pageQuad = pageDelta && Array.isArray(next.pageQuad)
      ? next.pageQuad.map(point => transformPointWithPdfMatrix(pageDelta, point))
      : next.pageQuad;
    return {
      ...next,
      ...(effect.afterBounds
        ? {
            bounds: effect.afterBounds,
            ...(!next.nested ? { pageBounds: effect.afterBounds } : {}),
          }
        : {}),
      ...(effect.afterMatrix
        ? {
            matrix: effect.afterMatrix,
            ...(!next.nested ? { pageMatrix: effect.afterMatrix, pageQuad } : {}),
          }
        : {}),
      ...(effect.afterFillColor ? { fillColor: effect.afterFillColor } : {}),
      ...(effect.afterStrokeColor ? { strokeColor: effect.afterStrokeColor } : {}),
    };
  }, object);
}

function inspectionObjectsAfterCommittedEffects(inspection, stableId, effects = []) {
  if (!inspection || !stableId) return inspection;
  const objectEffects = effects.filter(effect => effect?.stableId === stableId);
  if (!objectEffects.length) return inspection;
  const finalEffect = objectEffects.at(-1);
  const confirmedBinding = finalEffect?.afterBinding;
  if (confirmedBinding?.descriptor && confirmedBinding?.page) {
    const remainsOnPage = confirmedBinding.pageId === inspection.pageId;
    // The binding proves identity, while the committed effect owns the exact
    // post-transform matrix and bounds. Some PDFium bindings still describe
    // the pre-transform handle until the deferred page inspection runs; patch
    // those fields now so another gesture can compose from this revision.
    const confirmedDescriptor = confirmedObjectDescriptor(confirmedBinding, finalEffect, objectEffects);
    const withoutTarget = (inspection.objects || []).filter(object => object.stableId !== stableId);
    const hasTarget = withoutTarget.length !== (inspection.objects || []).length;
    const confirmedObjects = hasTarget
      ? inspection.objects.map(object => object.stableId === stableId ? confirmedDescriptor : object)
      : [...withoutTarget, confirmedDescriptor].sort((left, right) => left.objectIndex - right.objectIndex);
    return {
      ...inspection,
      ...(remainsOnPage ? confirmedBinding.page : {}),
      objects: remainsOnPage ? confirmedObjects : withoutTarget,
    };
  }
  // Cross-page movement deletes and then reinserts the same Stable ID. Only
  // the final effect decides whether it still exists after the transaction.
  const deleted = finalEffect?.action === CommandType.OBJECT_DELETE || finalEffect?.action === 'delete';
  const objects = deleted
    ? (inspection.objects || []).filter(object => object.stableId !== stableId)
    : (inspection.objects || []).map(object => (object.stableId !== stableId ? object : objectAfterEffects(object, objectEffects)));
  return {
    ...inspection,
    objectCount: deleted
      ? Math.max(0, Number(inspection.objectCount || objects.length + 1) - 1)
      : inspection.objectCount,
    objects,
  };
}

function pdfMatrixObject(matrix) {
  if (Array.isArray(matrix) && matrix.length === 6) {
    const [a, b, c, d, e, f] = matrix.map(Number);
    return [a, b, c, d, e, f].every(Number.isFinite) ? { a, b, c, d, e, f } : null;
  }
  const values = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(matrix?.[key]));
  return values.every(Number.isFinite)
    ? Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((key, index) => [key, values[index]]))
    : null;
}

export function multiplyPdfMatrixObjects(leftValue, rightValue) {
  const left = pdfMatrixObject(leftValue);
  const right = pdfMatrixObject(rightValue);
  if (!left || !right) return null;
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

function transformPointWithPdfMatrix(matrixValue, point) {
  const matrix = pdfMatrixObject(matrixValue);
  if (!matrix) return point;
  return {
    x: matrix.a * Number(point.x) + matrix.c * Number(point.y) + matrix.e,
    y: matrix.b * Number(point.x) + matrix.d * Number(point.y) + matrix.f,
  };
}

export function invertPdfMatrixObject(value) {
  const matrix = pdfMatrixObject(value);
  if (!matrix) return null;
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  if (Math.abs(determinant) < 1e-9) return null;
  return {
    a: matrix.d / determinant,
    b: -matrix.b / determinant,
    c: -matrix.c / determinant,
    d: matrix.a / determinant,
    e: (matrix.c * matrix.f - matrix.d * matrix.e) / determinant,
    f: (matrix.b * matrix.e - matrix.a * matrix.f) / determinant,
  };
}

/**
 * Umbau U5a3, the seam for U5e: publishes the inspection a live source commit has for its page and returns what was
 * published. A hit inspection (the objects under a click, `hitInspection`) stands for the page until its whole
 * inspection arrives; any other goes through the runtime's `publishPageInspection`. Synchronous, no React.
 * `base` is the inspection the commit patched from (identity), `changedStableIds` the stable ids it changed on this
 * page (null: rebuild everything), `pageEpochKept` that a page epoch the commit advanced kept every untouched object
 * (the worker's topology proof). U5e S0: the published object list is recorded as `base`'s with those ids changed,
 * when both can be compared (inspectionDeltaProblem); the receivers
 * (sessionInspectionToScenePage and the caches above it) check and use it.
 */
export function publishCommittedInspection(runtime, pageId, inspection, {
  base = null, changedStableIds = null, pageEpochKept = false, effects = [],
} = {}) {
  // A line bound by a click is kept as it was then, for the lists of the same page state (publishPageInspection). A change in place
  // keeps that state: the old object came back into the list, and the move of a line just made smaller drew it large again.
  const bound = runtime.semanticTextBindingDescriptors?.get(pageId);
  for (const stableId of [...changedStableIds || [], ...effects.map(effect => effect?.stableId)]) bound?.delete(stableId);
  if (inspection?.hitInspection) {
    runtime.pageHitInspections?.set(pageId, inspection);
    runtime.publishInspectionVersion?.();
    return inspection;
  }
  // The delta is recorded before publishing: the runtime's publication may wrap the list (semantic bindings) and
  // records that step itself. A base other than the page's published inspection is fine: the receivers join the two
  // lists' chains and check the result.
  if (changedStableIds == null) {
    // A whole inspection may still carry the worker's delta (session-orchestrator.js records it).
    if (!hasObjectsDelta(inspection?.objects)) recordObjectsDelta(inspection?.objects, null, null, 'whole-inspection');
  } else {
    const problem = inspectionDeltaProblem(base, inspection, { pageEpochKept });
    recordObjectsDelta(inspection?.objects, problem ? null : base?.objects, problem ? null : changedStableIds,
      problem || 'no-delta', 'commit');
  }
  return runtime.publishPageInspection?.(pageId, inspection);
}

/**
 * The stable ids a commit changed on its page: every committed effect plus the paragraph lines it deleted. Null when
 * the worker started a new page epoch (its object list is not the one patched from), for a hit inspection (it stands
 * for the page only until the whole inspection comes) and for a page inspected in batches (U5e S0).
 */
export function committedChangedStableIds(effects = [], paragraphDeletedIds = [], {
  pageEpochChanged = false, hitInspection = false, batched = false,
} = {}) {
  if (pageEpochChanged || hitInspection || batched) return null;
  const ids = new Set();
  for (const effect of effects || []) {
    if (effect?.stableId) ids.add(String(effect.stableId));
  }
  for (const id of paragraphDeletedIds || []) {
    if (id) ids.add(String(id));
  }
  return ids;
}

/**
 * Umbau U5e: an Undo/Redo step whose effects were patched into the page's inspection (`historyEffectsPatchLocally`)
 * publishes it through the seam with the ids it changed. A page epoch the step advanced keeps the delta on the
 * worker's topology proof, as a forward text commit does (E2; before, every such Undo rebuilt the page).
 */
export function publishHistoryPatchInspection(runtime, pageId, inspection, {
  base = null, result = null, pageIndex = -1,
} = {}) {
  const pageEpochKept = Number(result?.pageEpochs?.[pageId] ?? base?.pageEpoch ?? 0) === Number(base?.pageEpoch || 0) ||
    hasTopologyPreservingReplacementProof(result, pageIndex);
  return publishCommittedInspection(runtime, pageId, inspection, {
    base,
    pageEpochKept,
    // The seam compares the epochs itself (inspectionDeltaProblem), so an unproven epoch counts as `page-epoch`.
    changedStableIds: committedChangedStableIds(result?.effects || []),
  });
}
