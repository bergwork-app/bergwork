// Umbau U5e (object delta instead of rebuilding the page), S0: which objects of a page changed from one object list to
// the next, from where it is known (a commit's seam, an Undo patch, a multi-object move, the worker's inspection delta)
// down to the scene page, so the caches above the scene (S1 candidate index, later layers and lines) patch the changed
// objects instead of rebuilding the whole page.
//
// - An object list (the `objects` array of an inspection, or of a scene page) is known by its identity only. Nothing
//   here holds an older list: the chain from one list to the next is kept as sequence numbers with the changed stable
//   ids (a few steps), and a scene list names its base through a WeakRef.
// - The changed ids are a hint. A scene delta is recorded only after checking that every object outside them is the
//   same object at the same relative place (`verifiedObjectsDelta`); anything else is a rebuild (null).
// - Emergency switch `PDF_OBJECT_DELTA`: `?objectDelta=off`, localStorage or cookie `oo-pdf-object-delta=off`, or
//   `setObjectDeltaEnabled(false)`. Off, no delta is recorded and every receiver rebuilds as before.
// - Every rebuild where a delta could have applied is counted by reason (`objectDeltaStats`, also on
//   `window.__fernworkObjectDeltaStats`), so the everyday sequence can tell how often and why the pages rebuild.
// - The trail of list events (`traceObjectLists`) runs only with the debug switch: `?objectDeltaTrace=1`,
//   localStorage `oo-pdf-object-delta-trace=1`, or `setObjectDeltaTrace(true)`.

let enabledOverride = null;
let enabledFromLocation = null;

function enabledByLocation() {
  if (enabledFromLocation !== null) return enabledFromLocation;
  try {
    const param = new URLSearchParams(globalThis.location?.search || '').get('objectDelta');
    if (param) enabledFromLocation = param !== 'off';
    else if (globalThis.localStorage?.getItem('oo-pdf-object-delta') === 'off') enabledFromLocation = false;
    else enabledFromLocation = !/(?:^|;\s*)oo-pdf-object-delta=off(?:;|$)/.test(globalThis.document?.cookie || '');
  } catch {
    enabledFromLocation = true;
  }
  return enabledFromLocation;
}

/** PDF_OBJECT_DELTA: on unless switched off (see above). */
export function objectDeltaEnabled() {
  return enabledOverride ?? enabledByLocation();
}

/** Tests and diagnostics: true/false switches the deltas on/off, null goes back to the location's choice. */
export function setObjectDeltaEnabled(value) {
  enabledOverride = value == null ? null : Boolean(value);
}

let traceOverride = null;
let traceFromLocation = null;

/** Debug switch for the trail of list events (off by default). */
export function objectDeltaTraceEnabled() {
  if (traceOverride !== null) return traceOverride;
  if (traceFromLocation === null) {
    try {
      const param = new URLSearchParams(globalThis.location?.search || '').get('objectDeltaTrace');
      traceFromLocation = param != null
        ? param !== '0' && param !== 'off'
        : globalThis.localStorage?.getItem('oo-pdf-object-delta-trace') === '1';
    } catch {
      traceFromLocation = false;
    }
  }
  return traceFromLocation;
}

export function setObjectDeltaTrace(value) {
  traceOverride = value == null ? null : Boolean(value);
}

// ---------------------------------------------------------------------------------------------------------------------
// Counters

function emptyStats() {
  return {
    // Object lists recorded with their changed ids (inspection level), and those published without (by reason).
    inspections: { delta: 0, fallback: {} },
    // Scene object lists that changed against their page's previous scene list: with a checked delta, or rebuilt.
    scene: { delta: 0, fallback: {} },
    // Candidate indexes (S1): patched from the base's index, or built whole (by reason).
    index: { patched: 0, full: 0, fallback: {} },
    // Original layers of a page with a scene delta (S2): its maps patched, or built whole (by reason).
    layers: { patched: 0, full: 0, fallback: {} },
    // The last scene rebuilds whose chains did not meet: both lineages (sequence numbers, source of each step).
    unmet: [],
    // The last list events (worker answer, publication, scene build) by sequence number, to follow a broken chain.
    trail: [],
  };
}

let stats = emptyStats();
function exposeStats() {
  try {
    if (typeof window !== 'undefined') window.__fernworkObjectDeltaStats = stats;
  } catch {
    // diagnostics only
  }
}
exposeStats();

/** A copy of the counters. */
export function objectDeltaStats() {
  return JSON.parse(JSON.stringify(stats));
}

export function resetObjectDeltaStats() {
  stats = emptyStats();
  exposeStats();
}

export function countObjectDelta(level, reason = null) {
  const entry = stats[level];
  if (!entry) return;
  const counted = level === 'index' || level === 'layers';
  if (reason == null) {
    if (counted) entry.patched += 1;
    else entry.delta += 1;
    return;
  }
  if (counted) entry.full += 1;
  entry.fallback[reason] = (entry.fallback[reason] || 0) + 1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Object-list chain (inspection level)

const MAX_CHAIN_STEPS = 6;
const listSeqs = new WeakMap();
let nextListSeq = 1;
// objects array -> { seq, steps: [{ fromSeq, toSeq, ids }] } (steps oldest first, the last one ends at `seq`)
const listRecords = new WeakMap();

function listSeq(objects) {
  let seq = listSeqs.get(objects);
  if (!seq) {
    seq = nextListSeq;
    nextListSeq += 1;
    listSeqs.set(objects, seq);
  }
  return seq;
}

function stableIdSet(ids) {
  if (ids == null) return null;
  const set = new Set();
  for (const id of ids) if (id != null && id !== '') set.add(String(id));
  return set;
}

/**
 * Records that `objects` is `baseObjects` with only the objects of `changedStableIds` replaced, added or removed.
 * Returns whether it was recorded. A missing base or id list (null) counts as a rebuild with `reason`.
 */
export function recordObjectsDelta(objects, baseObjects, changedStableIds, reason = 'no-delta', source = '') {
  if (!Array.isArray(objects)) return false;
  if (objects === baseObjects) return true;
  if (!objectDeltaEnabled()) {
    countObjectDelta('inspections', 'switched-off');
    return false;
  }
  const ids = stableIdSet(changedStableIds);
  if (!Array.isArray(baseObjects) || !ids) {
    countObjectDelta('inspections', reason || 'no-delta');
    return false;
  }
  const fromSeq = listSeq(baseObjects);
  const toSeq = listSeq(objects);
  const baseSteps = listRecords.get(baseObjects)?.steps || [];
  const steps = [...baseSteps.slice(-(MAX_CHAIN_STEPS - 1)), Object.freeze({ fromSeq, toSeq, ids, source })];
  listRecords.set(objects, Object.freeze({ seq: toSeq, steps: Object.freeze(steps) }));
  countObjectDelta('inspections');
  return true;
}

/**
 * Diagnostics (debug switch only): one list event (`kind`, page, sequence numbers of the lists involved); the last 60
 * are kept. Returns the entry (null with the switch off).
 */
export function traceObjectLists(kind, pageId, lists = {}) {
  if (!objectDeltaTraceEnabled()) return null;
  const entry = { k: kind, p: pageId == null ? null : String(pageId) };
  for (const [name, list] of Object.entries(lists)) entry[name] = Array.isArray(list) ? listSeq(list) : null;
  stats.trail.push(entry);
  if (stats.trail.length > 60) stats.trail.shift();
  return entry;
}

/** Whether a delta was recorded for this object list. */
export function hasObjectsDelta(objects) {
  return Array.isArray(objects) && listRecords.has(objects);
}

/** Where an object list came from, without holding it: its sequence number and recorded steps (or null). */
export function objectsLineage(objects) {
  if (!Array.isArray(objects)) return null;
  return listRecords.get(objects) || { seq: listSeq(objects), steps: [] };
}

/**
 * The stable ids that may differ between the list `lineage` describes and `objects`: the union of the steps back to
 * their nearest common list. Null when they share none within the kept steps.
 */
export function changedStableIdsBetween(lineage, objects) {
  if (!lineage || !Array.isArray(objects)) return null;
  const target = objectsLineage(objects);
  if (target.seq === lineage.seq) return new Set();
  // Every list the base descends from, with the ids changed since it.
  const baseAncestors = new Map([[lineage.seq, new Set()]]);
  let accumulated = new Set();
  for (let index = lineage.steps.length - 1; index >= 0; index -= 1) {
    const step = lineage.steps[index];
    accumulated = new Set([...accumulated, ...step.ids]);
    baseAncestors.set(step.fromSeq, accumulated);
  }
  let targetAccumulated = new Set();
  if (baseAncestors.has(target.seq)) return baseAncestors.get(target.seq);
  for (let index = target.steps.length - 1; index >= 0; index -= 1) {
    const step = target.steps[index];
    for (const id of step.ids) targetAccumulated.add(id);
    const fromBase = baseAncestors.get(step.fromSeq);
    if (fromBase) {
      for (const id of fromBase) targetAccumulated.add(id);
      return targetAccumulated;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Scene level: checked deltas between two scene object lists

export const MAX_SCENE_DELTA_CHANGES = 4096;

/**
 * Checks that `objects` equals `baseObjects` apart from the objects whose stable id is in `ids`: every other entry is
 * the same object, in the same order. Returns the positions of the changed objects in both lists, or null.
 */
export function verifiedObjectsDelta(baseObjects, objects, ids) {
  if (!Array.isArray(baseObjects) || !Array.isArray(objects) || !ids) return null;
  const changedIndexes = [];
  const removedIndexes = [];
  let baseIndex = 0;
  let index = 0;
  const listed = object => object?.stableId != null && ids.has(String(object.stableId));
  while (baseIndex < baseObjects.length || index < objects.length) {
    if (baseIndex < baseObjects.length && listed(baseObjects[baseIndex])) {
      removedIndexes.push(baseIndex);
      baseIndex += 1;
      continue;
    }
    if (index < objects.length && listed(objects[index])) {
      changedIndexes.push(index);
      index += 1;
      continue;
    }
    if (baseIndex >= baseObjects.length || index >= objects.length) return null;
    if (baseObjects[baseIndex] !== objects[index]) return null;
    baseIndex += 1;
    index += 1;
    if (changedIndexes.length + removedIndexes.length > MAX_SCENE_DELTA_CHANGES) return null;
  }
  if (changedIndexes.length + removedIndexes.length > MAX_SCENE_DELTA_CHANGES) return null;
  return { changedIndexes, removedIndexes };
}

// scene objects array -> { baseRef, changedStableIds, changedIndexes, removedIndexes }
const sceneDeltas = new WeakMap();
// scene objects array -> lineage of the descriptor list it was built from
const sceneSources = new WeakMap();

/** The descriptor list a scene object list was built from (its lineage, see objectsLineage). */
export function rememberSceneObjectsSource(sceneObjects, descriptors) {
  if (!Array.isArray(sceneObjects) || !Array.isArray(descriptors)) return;
  sceneSources.set(sceneObjects, objectsLineage(descriptors));
}

export function sceneObjectsSource(sceneObjects) {
  return Array.isArray(sceneObjects) ? sceneSources.get(sceneObjects) || null : null;
}

/**
 * Records the delta from the scene object list `baseSceneObjects` to `sceneObjects` (built from `descriptors`), when
 * the chain of descriptor lists names the changed ids and the check confirms them. Returns the delta or null; a null
 * where a delta could have applied is counted as a rebuild.
 */
export function recordSceneObjectsDelta(sceneObjects, baseSceneObjects, descriptors, pageId = null) {
  if (!Array.isArray(sceneObjects)) return null;
  const baseSource = sceneObjectsSource(baseSceneObjects);
  if (Array.isArray(descriptors) && sceneObjects !== baseSceneObjects) {
    const entry = traceObjectLists('scene', pageId, { from: baseSource ? null : baseSceneObjects, desc: descriptors });
    if (entry) entry.fromSeq = baseSource?.seq ?? null;
  }
  rememberSceneObjectsSource(sceneObjects, descriptors);
  if (!Array.isArray(baseSceneObjects) || sceneObjects === baseSceneObjects) return null;
  if (!objectDeltaEnabled()) {
    countObjectDelta('scene', 'switched-off');
    return null;
  }
  if (!baseSource) {
    countObjectDelta('scene', 'base-unknown');
    return null;
  }
  const ids = changedStableIdsBetween(baseSource, descriptors);
  if (!ids) {
    // untracked-list: the new list carries no delta (a whole inspection); no-common-base: both carry one, but their
    // chains do not meet within the kept steps.
    const tracked = hasObjectsDelta(descriptors);
    countObjectDelta('scene', tracked ? 'no-common-base' : 'untracked-list');
    if (tracked) {
      const describe = lineage => ({ seq: lineage.seq,
        steps: lineage.steps.map(step => `${step.fromSeq}>${step.toSeq}:${step.source || '?'}:${step.ids.size}`) });
      stats.unmet.push({ base: describe(baseSource), target: describe(objectsLineage(descriptors)) });
      if (stats.unmet.length > 20) stats.unmet.shift();
    }
    return null;
  }
  if (ids.size > MAX_SCENE_DELTA_CHANGES) {
    countObjectDelta('scene', 'too-many-changes');
    return null;
  }
  const verified = verifiedObjectsDelta(baseSceneObjects, sceneObjects, ids);
  if (!verified) {
    countObjectDelta('scene', 'unlisted-change');
    if (objectDeltaTraceEnabled()) {
      traceUnlistedChange(baseSceneObjects, sceneObjects, ids, baseSource, descriptors, pageId);
    }
    return null;
  }
  const delta = Object.freeze({
    baseRef: new WeakRef(baseSceneObjects),
    changedStableIds: ids,
    changedIndexes: verified.changedIndexes,
    removedIndexes: verified.removedIndexes,
  });
  sceneDeltas.set(sceneObjects, delta);
  countObjectDelta('scene');
  return delta;
}

// Debug switch only: what differed outside the named ids (a few samples), and the chain that named them.
function traceUnlistedChange(baseObjects, objects, ids, baseSource, descriptors, pageId) {
  const byStableId = new Map(baseObjects.map(object => [object?.stableId, object]));
  let unlisted = 0;
  const samples = [];
  for (const object of objects) {
    if (object?.stableId == null || ids.has(String(object.stableId))) continue;
    const before = byStableId.get(object.stableId);
    if (before === object) continue;
    unlisted += 1;
    if (samples.length < 3) {
      const fields = before
        ? Object.keys({ ...before, ...object }).filter(key => before[key] !== object[key]).slice(0, 12)
        : ['(new)'];
      samples.push({ stableId: object.stableId, fields });
    }
  }
  const describe = lineage => lineage && ({ seq: lineage.seq,
    steps: lineage.steps.map(step => `${step.fromSeq}>${step.toSeq}:${step.source || '?'}:${step.ids.size}`) });
  (stats.unlisted ||= []).push({ pageId, named: ids.size, unlisted, lengths: [baseObjects.length, objects.length],
    samples, base: describe(baseSource), target: describe(objectsLineage(descriptors)) });
  if (stats.unlisted.length > 20) stats.unlisted.shift();
}

/**
 * The checked delta of a scene object list: `{ base, changedStableIds, changedIndexes, removedIndexes }` with `base`
 * the previous list (null once it is gone), or null for a list that must be read whole.
 */
export function sceneObjectsDelta(sceneObjects) {
  if (!Array.isArray(sceneObjects) || !objectDeltaEnabled()) return null;
  const delta = sceneDeltas.get(sceneObjects);
  if (!delta) return null;
  return {
    base: delta.baseRef.deref() || null,
    changedStableIds: delta.changedStableIds,
    changedIndexes: delta.changedIndexes,
    removedIndexes: delta.removedIndexes,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// When an inspection cannot be patched from its base

function pageBoxKey(inspection) {
  const box = inspection?.pageBox || inspection?.mediaBox || null;
  return [
    box ? [box.left, box.bottom, box.right, box.top].map(Number).join(',') : '',
    Number(inspection?.width || 0), Number(inspection?.height || 0), Number(inspection?.rotation || 0),
    Number(inspection?.unrotatedHeight || 0),
  ].join(':');
}

/**
 * Why `inspection` cannot be read as `base` with some objects changed (null: it can): a hit inspection, a page
 * inspected in batches, another page, another page epoch (unless `pageEpochKept`: the worker proved the new epoch kept
 * every untouched object) or page box.
 */
export function inspectionDeltaProblem(base, inspection, { pageEpochKept = false } = {}) {
  if (!base || !inspection) return 'no-base';
  if (base.hitInspection || inspection.hitInspection) return 'hit-inspection';
  if (base.inspectionBatch?.complete === false || inspection.inspectionBatch?.complete === false ||
      base.inspectionBatch?.progressive || inspection.inspectionBatch?.progressive) return 'batched-page';
  if (base.textOnlyInspection || inspection.textOnlyInspection) return 'text-only';
  if (base.pageId != null && inspection.pageId != null && base.pageId !== inspection.pageId) return 'other-page';
  if (!pageEpochKept && Number(base.pageEpoch || 0) !== Number(inspection.pageEpoch || 0)) return 'page-epoch';
  if (pageBoxKey(base) !== pageBoxKey(inspection)) return 'page-box';
  return null;
}
