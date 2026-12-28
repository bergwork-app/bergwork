// Umbau U5e S2: the page's original objects by their source id (`nativeBySourceId` of makeOriginalPdfObjectLayers in
// pdf-tools-shell.jsx), patched from the scene list's checked delta (model/object-delta.js) instead of a new map of
// every object per change (43 518 entries on the plan).
// - A whole build is `new Map(objects.map(object => [keyOf(object), object]))`: the last object of a key wins.
// - A patch is an immutable overlay over the base list's map with the changed keys replaced or removed. It is made only
//   from exactly the base the delta names (`baseObjects === delta.base`) and only when no changed key is shared with
//   another object (the keys held by more than one object are noted at the whole build; "last wins" would depend on
//   the unchanged ones); otherwise null and the caller builds whole. Overlays never change after they are made; past
//   MAX_OVERLAY_DEPTH they are compacted into a Map.
// Patch and whole build give the same entries (test/unit/pdf-editor/native-by-source-id.test.mjs), not in the same
// order: an overlay iterates its base first, then its overrides. Readers use get/has only.

export const MAX_OVERLAY_DEPTH = 8;

// A whole-built map -> the keys more than one object held (usually none).
const duplicateKeysOfMap = new WeakMap();

function duplicateKeysOf(map) {
  if (map instanceof SourceIdOverlayMap) return map.duplicates;
  return duplicateKeysOfMap.get(map) || null;
}

export class SourceIdOverlayMap {
  constructor(base, overrides) {
    this.base = base;
    this.overrides = overrides;
    this.depth = (base instanceof SourceIdOverlayMap ? base.depth : 0) + 1;
    this.duplicates = duplicateKeysOf(base);
    let size = base.size;
    for (const [key, value] of overrides) {
      const had = base.has(key);
      if (value == null && had) size -= 1;
      else if (value != null && !had) size += 1;
    }
    this.size = size;
    Object.freeze(this);
  }

  get(key) {
    if (this.overrides.has(key)) return this.overrides.get(key) ?? undefined;
    return this.base.get(key);
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  *entries() {
    for (const [key, value] of this.base.entries()) {
      if (!this.overrides.has(key)) yield [key, value];
    }
    for (const [key, value] of this.overrides) {
      if (value != null) yield [key, value];
    }
  }

  *keys() {
    for (const [key] of this.entries()) yield key;
  }

  *values() {
    for (const [, value] of this.entries()) yield value;
  }

  forEach(callback, thisArg) {
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
  }

  [Symbol.iterator]() {
    return this.entries();
  }
}

export function wholeSourceIdMap(objects = [], keyOf) {
  const map = new Map();
  const duplicates = new Set();
  for (const object of objects) {
    const key = keyOf(object);
    if (map.has(key)) duplicates.add(key);
    map.set(key, object);
  }
  duplicateKeysOfMap.set(map, duplicates);
  return map;
}

/**
 * The map of `objects` patched from `baseMap` (the map of `baseObjects`) with `delta` ({ base, changedIndexes,
 * removedIndexes }, sceneObjectsDelta), or null when it cannot be patched safely.
 */
export function patchedSourceIdMap(baseMap, baseObjects, objects, delta, keyOf) {
  if (!baseMap || !delta?.base || delta.base !== baseObjects || !Array.isArray(objects)) return null;
  const duplicates = duplicateKeysOf(baseMap);
  if (!duplicates) return null;
  const overrides = new Map();
  const removedObjects = new Set();
  for (const index of delta.removedIndexes) {
    const object = baseObjects[index];
    removedObjects.add(object);
    const key = keyOf(object);
    // Another object of the base holds this key: the full build's "last wins" would depend on it.
    if (duplicates.has(key) || baseMap.get(key) !== object) return null;
    overrides.set(key, null);
  }
  const changedKeys = new Set();
  for (const index of delta.changedIndexes) {
    const object = objects[index];
    const key = keyOf(object);
    if (changedKeys.has(key) || duplicates.has(key)) return null;
    changedKeys.add(key);
    const before = baseMap.get(key);
    if (before !== undefined && !removedObjects.has(before)) return null;
    overrides.set(key, object);
  }
  return withSourceIdOverrides(baseMap, overrides);
}

/** `baseMap` with `overrides` (key -> object, null: removed), as an overlay (compacted past MAX_OVERLAY_DEPTH). */
export function withSourceIdOverrides(baseMap, overrides) {
  if (!overrides.size) return baseMap;
  const overlay = new SourceIdOverlayMap(baseMap, overrides);
  if (overlay.depth <= MAX_OVERLAY_DEPTH) return overlay;
  const compacted = new Map(overlay.entries());
  if (overlay.duplicates) duplicateKeysOfMap.set(compacted, overlay.duplicates);
  return compacted;
}
