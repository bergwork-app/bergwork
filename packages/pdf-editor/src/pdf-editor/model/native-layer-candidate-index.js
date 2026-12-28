// Umbau U5e S1: the candidate index the layer list binds visual items with (`bindVisualLayerToNativeObject` in
// pdf-tools-shell.jsx): the page's top-level native objects as display copies, by type and (texts) by their normalized
// text, each list in the order of the page's object list (the order decides ties when binding).
//
// Before U5e the index was keyed by the identity of the object list only, so every commit and Undo copied every
// object of the page again (43 518 on the plan). Now
// - each object's display copy is kept per object (and page geometry), so a whole build copies only new objects;
// - a list that carries a checked scene delta (model/object-delta.js) is patched from its base's index: only the
//   lists of the changed objects' types and texts are rebuilt, the rest are shared, the text map is an overlay;
// - anything else (no delta, base gone or not indexed, an object without a stable id among the changed lists, the
//   switch off) is built whole and counted. With the switch off no display copy is shared either.
// Patch and whole build give the same lists in the same order (test/unit/pdf-editor/object-delta.test.mjs).
import { countObjectDelta, objectDeltaEnabled, sceneObjectsDelta } from './object-delta.js';

const MAX_OVERLAY_DEPTH = 8;
const MAX_GEOMETRIES = 16;

// A map that reads `overrides` first (a null value: no entry) and its base otherwise. Only `get` is read when
// binding; `entries` materializes it (tests, compaction).
class CandidateOverlayMap {
  constructor(base, overrides) {
    this.base = base;
    this.overrides = overrides;
    this.depth = (base instanceof CandidateOverlayMap ? base.depth : 0) + 1;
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

  [Symbol.iterator]() {
    return this.entries();
  }
}

/** Whether a value is one of the index's text maps (a Map or an overlay). */
export function candidateTextMapEntries(map) {
  return [...(map?.entries?.() || [])];
}

/**
 * Creates the index function for one page geometry rule. `toDisplay(page, object)` makes an object's display copy,
 * `normalizeText(text)` the text key; both are pure.
 * The returned `candidateIndex(page, nativeObjects, geometryKey)` gives `{ byType, textByContent }`.
 */
export function createNativeLayerCandidateIndexer({ toDisplay, normalizeText }) {
  const indexCache = new WeakMap(); // object list -> Map(geometryKey -> index)
  const displayCopies = new Map(); // geometryKey -> WeakMap(object -> display copy)

  function displayFor(page, geometryKey, object) {
    // PDF_OBJECT_DELTA off: no copy is shared between lists (as before U5e).
    if (!objectDeltaEnabled()) return toDisplay(page, object);
    let copies = displayCopies.get(geometryKey);
    if (!copies) {
      copies = new WeakMap();
      displayCopies.set(geometryKey, copies);
      while (displayCopies.size > MAX_GEOMETRIES) displayCopies.delete(displayCopies.keys().next().value);
    }
    let copy = copies.get(object);
    if (!copy) {
      copy = toDisplay(page, object);
      copies.set(object, copy);
    }
    return copy;
  }

  function typeOf(object) {
    return String(object?.typeName || '').toLowerCase();
  }

  function buildWhole(page, nativeObjects, geometryKey) {
    const byType = new Map();
    const textByContent = new Map();
    for (const sourceObject of nativeObjects) {
      if (sourceObject?.nested) continue;
      const typeName = typeOf(sourceObject);
      const object = displayFor(page, geometryKey, sourceObject);
      const typed = byType.get(typeName) || [];
      typed.push(object);
      byType.set(typeName, typed);
      if (typeName !== 'text') continue;
      const text = normalizeText(object.text);
      if (!text) continue;
      const matchingText = textByContent.get(text) || [];
      matchingText.push(object);
      textByContent.set(text, matchingText);
    }
    return { byType, textByContent };
  }

  // Null when the patch cannot be made (the caller builds whole).
  function patch(page, nativeObjects, geometryKey, baseIndex, delta) {
    const base = delta.base;
    const affectedTypes = new Set();
    const affectedTexts = new Set();
    const note = object => {
      if (!object || object.nested) return;
      const typeName = typeOf(object);
      affectedTypes.add(typeName);
      if (typeName !== 'text') return;
      const text = normalizeText(displayFor(page, geometryKey, object).text);
      if (text) affectedTexts.add(text);
    };
    for (const index of delta.removedIndexes) note(base[index]);
    for (const index of delta.changedIndexes) note(nativeObjects[index]);
    // The members of the changed text lists: their unchanged entries (by stable id) and the changed objects.
    const members = new Set(delta.changedStableIds);
    for (const text of affectedTexts) {
      for (const entry of baseIndex.textByContent.get(text) || []) {
        if (entry?.stableId == null) return 'unidentified-text-twin';
        members.add(String(entry.stableId));
      }
    }
    const typeLists = new Map([...affectedTypes].map(typeName => [typeName, []]));
    const textLists = new Map([...affectedTexts].map(text => [text, []]));
    if (typeLists.size || textLists.size) {
      for (const sourceObject of nativeObjects) {
        if (sourceObject?.nested) continue;
        const typeName = typeOf(sourceObject);
        const typed = typeLists.get(typeName);
        const isMember = typeName === 'text' && textLists.size > 0 && sourceObject.stableId != null &&
          members.has(String(sourceObject.stableId));
        if (!typed && !isMember) continue;
        const object = displayFor(page, geometryKey, sourceObject);
        typed?.push(object);
        if (isMember) textLists.get(normalizeText(object.text))?.push(object);
      }
    }
    const byType = new Map(baseIndex.byType);
    for (const [typeName, list] of typeLists) {
      if (list.length) byType.set(typeName, list);
      else byType.delete(typeName);
    }
    let textByContent = baseIndex.textByContent;
    if (textLists.size) {
      textByContent = new CandidateOverlayMap(baseIndex.textByContent,
        new Map([...textLists].map(([text, list]) => [text, list.length ? list : null])));
      if (textByContent.depth > MAX_OVERLAY_DEPTH) textByContent = new Map(textByContent.entries());
    }
    return { byType, textByContent };
  }

  return function candidateIndex(page, nativeObjects = [], geometryKey = '') {
    let pageIndexes = indexCache.get(nativeObjects);
    if (!pageIndexes) {
      pageIndexes = new Map();
      indexCache.set(nativeObjects, pageIndexes);
    }
    const cached = pageIndexes.get(geometryKey);
    if (cached) return cached;
    let index = null;
    let reason = 'no-delta';
    if (!objectDeltaEnabled()) {
      reason = 'switched-off';
    } else {
      const delta = sceneObjectsDelta(nativeObjects);
      const baseIndex = delta?.base ? indexCache.get(delta.base)?.get(geometryKey) : null;
      if (delta && !delta.base) reason = 'base-gone';
      else if (delta && !baseIndex) reason = 'base-not-indexed';
      else if (delta) {
        const patched = patch(page, nativeObjects, geometryKey, baseIndex, delta);
        if (typeof patched === 'string') reason = patched;
        else index = patched;
      }
    }
    if (index) {
      countObjectDelta('index');
    } else {
      index = buildWhole(page, nativeObjects, geometryKey);
      // `no-delta` includes a page's first index; the scene counters tell the rebuilds after a change apart.
      countObjectDelta('index', reason);
    }
    pageIndexes.set(geometryKey, index);
    return index;
  };
}
