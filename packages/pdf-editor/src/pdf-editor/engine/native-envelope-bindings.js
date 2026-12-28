const MAX_ENVELOPE_OBJECTS = 100_000;
const validatedEnvelopeIndexMaps = new WeakSet();

function exactIndex(value, label, maximumExclusive) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= maximumExclusive) {
    throw new RangeError(`${label} must be an exact in-range integer.`);
  }
  return value;
}

/**
 * Validate the complete old-index result of one native Contents-envelope COW.
 * Selected physical objects are contiguous; the primary becomes the sole
 * replacement and every other selected object is reported as removed (-1).
 * Surviving objects retain their relative order and densely cover the new page.
 */
export function validateNativeEnvelopeIndexMap({
  oldCount,
  newCount,
  selectedIndices,
  primaryOldIndex,
  oldToNew,
} = {}) {
  if (!Number.isSafeInteger(oldCount) || oldCount < 1 || oldCount > MAX_ENVELOPE_OBJECTS) {
    throw new RangeError('oldCount exceeds the bounded native page-object range.');
  }
  if (!Array.isArray(selectedIndices) || selectedIndices.length < 1 || selectedIndices.length > oldCount) {
    throw new TypeError('selectedIndices must be a non-empty bounded array.');
  }
  if (!Array.isArray(oldToNew) || oldToNew.length !== oldCount) {
    throw new TypeError('oldToNew must contain one result for every old object.');
  }
  const selected = selectedIndices.map((value, index) => exactIndex(value, `selectedIndices[${index}]`, oldCount));
  for (let index = 1; index < selected.length; index += 1) {
    if (selected[index] !== selected[index - 1] + 1) {
      throw new TypeError('Selected native object indexes must be unique, sorted, and contiguous.');
    }
  }
  const primary = exactIndex(primaryOldIndex, 'primaryOldIndex', oldCount);
  if (primary !== selected[0]) throw new TypeError('primaryOldIndex must be the first selected native object.');
  const expectedNewCount = oldCount - selected.length + 1;
  if (newCount !== expectedNewCount || !Number.isSafeInteger(newCount) || newCount < 1) {
    throw new TypeError('newCount does not match the certified selection collapse.');
  }

  const selectedSet = new Set(selected);
  const mapped = oldToNew.map((value, oldIndex) => {
    if (!Number.isSafeInteger(value) || value < -1 || value >= newCount) {
      throw new RangeError(`oldToNew[${oldIndex}] is not an exact mapped or removed index.`);
    }
    if (selectedSet.has(oldIndex) && oldIndex !== primary && value !== -1) {
      throw new TypeError('Every non-primary selected object must be removed.');
    }
    if ((!selectedSet.has(oldIndex) || oldIndex === primary) && value === -1) {
      throw new TypeError('Only collapsed non-primary selected objects may be removed.');
    }
    return value;
  });
  if (mapped[primary] < 0) throw new TypeError('The primary selected object must survive.');
  const survivors = mapped.filter(value => value >= 0);
  if (new Set(survivors).size !== survivors.length) {
    throw new TypeError('Surviving native objects must have unique mapped indexes.');
  }
  if (survivors.some((value, index) => value !== index)) {
    throw new TypeError('Surviving native objects must preserve exact dense ordinal order.');
  }
  const result = Object.freeze({
    oldCount,
    newCount,
    primaryOldIndex: primary,
    selectedIndices: Object.freeze([...selected]),
    oldToNew: Object.freeze([...mapped]),
  });
  validatedEnvelopeIndexMaps.add(result);
  return result;
}

function canonicalPrefix(pageIndex, objectIndex) {
  return `p${pageIndex}:o${objectIndex}`;
}

/** Migrate one exact same-page descriptor locator through a validated map. */
export function migrateNativeEnvelopeLocator(validated, pageIndex, locator) {
  if (!validatedEnvelopeIndexMaps.has(validated)) {
    throw new TypeError('A validated native envelope index map is required.');
  }
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) throw new RangeError('pageIndex must be an exact nonnegative integer.');
  if (!locator || typeof locator !== 'object' || Array.isArray(locator)) throw new TypeError('A descriptor locator is required.');
  if (typeof locator.nested !== 'boolean') throw new TypeError('The descriptor locator must carry an explicit nested boolean.');
  const formPath = locator.formPath;
  if (!Array.isArray(formPath) || formPath.length > 32) throw new TypeError('formPath must be a bounded array.');
  const nested = locator.nested === true;
  const topOldIndex = nested
    ? exactIndex(locator.parentObjectIndex, 'parentObjectIndex', validated.oldCount)
    : exactIndex(locator.objectIndex, 'objectIndex', validated.oldCount);
  const oldPrefix = canonicalPrefix(pageIndex, topOldIndex);
  const mappedTopIndex = validated.oldToNew[topOldIndex];

  if (!nested) {
    if (formPath.length || locator.parentObjectId !== '' || locator.parentObjectIndex != null ||
        locator.objectId !== oldPrefix) {
      throw new TypeError('Top-level locator fields are inconsistent with its exact page-object identity.');
    }
    if (mappedTopIndex === -1) return null;
    const newPrefix = canonicalPrefix(pageIndex, mappedTopIndex);
    return Object.freeze({ ...locator, objectId: newPrefix, objectIndex: mappedTopIndex,
      formPath: Object.freeze([]) });
  }

  const childPath = formPath.map((value, index) => exactIndex(value, `formPath[${index}]`, MAX_ENVELOPE_OBJECTS));
  if (!childPath.length || locator.objectIndex !== childPath[childPath.length - 1]) {
    throw new TypeError('Nested locator leaf index is inconsistent with formPath.');
  }
  const suffix = childPath.map(index => `/f${index}`).join('');
  const expectedObjectId = `${oldPrefix}${suffix}`;
  const expectedParentId = `${oldPrefix}${childPath.slice(0, -1).map(index => `/f${index}`).join('')}`;
  if (locator.objectId !== expectedObjectId || locator.parentObjectId !== expectedParentId) {
    throw new TypeError('Nested locator IDs do not match the exact page/Form path.');
  }
  if (mappedTopIndex === -1) return null;
  const newPrefix = canonicalPrefix(pageIndex, mappedTopIndex);
  const newSuffix = childPath.map(index => `/f${index}`).join('');
  const newParentSuffix = childPath.slice(0, -1).map(index => `/f${index}`).join('');
  return Object.freeze({
    ...locator,
    objectId: `${newPrefix}${newSuffix}`,
    parentObjectId: `${newPrefix}${newParentSuffix}`,
    parentObjectIndex: mappedTopIndex,
    formPath: Object.freeze([...childPath]),
  });
}
