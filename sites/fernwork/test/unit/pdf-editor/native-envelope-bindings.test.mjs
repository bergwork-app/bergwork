import test from 'node:test';
import assert from 'node:assert/strict';
import {
  migrateNativeEnvelopeLocator,
  validateNativeEnvelopeIndexMap,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-envelope-bindings.js';

const validated = () => validateNativeEnvelopeIndexMap({
  oldCount: 9,
  newCount: 5,
  selectedIndices: [2, 3, 4, 5, 6],
  primaryOldIndex: 2,
  oldToNew: [0, 1, 2, -1, -1, -1, -1, 3, 4],
});

test('validates a five-object collapse while retaining identical siblings distinctly', () => {
  const result = validated();
  assert.deepEqual(result.oldToNew, [0, 1, 2, -1, -1, -1, -1, 3, 4]);
  assert.equal(result.oldToNew[0], 0);
  assert.equal(result.oldToNew[1], 1);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.oldToNew) && Object.isFrozen(result.selectedIndices));
});

test('migrates shifted top-level and deep nested Form locators without changing child suffixes', () => {
  const map = validated();
  const top = { objectId: 'p2:o7', objectIndex: 7, parentObjectId: '', parentObjectIndex: null,
    formPath: [], nested: false, typeName: 'form' };
  assert.deepEqual(migrateNativeEnvelopeLocator(map, 2, top), {
    ...top, objectId: 'p2:o3', objectIndex: 3, formPath: [],
  });
  const nested = { objectId: 'p2:o8/f4/f1/f6', objectIndex: 6, parentObjectId: 'p2:o8/f4/f1',
    parentObjectIndex: 8, formPath: [4, 1, 6], nested: true, typeName: 'text' };
  assert.deepEqual(migrateNativeEnvelopeLocator(map, 2, nested), {
    ...nested, objectId: 'p2:o4/f4/f1/f6', parentObjectId: 'p2:o4/f4/f1',
    parentObjectIndex: 4, formPath: [4, 1, 6],
  });
  assert.deepEqual(nested.formPath, [4, 1, 6], 'input locator remains immutable');
});

test('returns null for every collapsed non-primary selected locator', () => {
  const map = validated();
  for (const oldIndex of [3, 4, 5, 6]) {
    assert.equal(migrateNativeEnvelopeLocator(map, 2, {
      objectId: `p2:o${oldIndex}`, objectIndex: oldIndex, parentObjectId: '', parentObjectIndex: null,
      formPath: [], nested: false, typeName: 'text',
    }), null);
  }
});

test('rejects partial, duplicate, out-of-range, coerced, and malformed maps', () => {
  const base = { oldCount: 5, newCount: 3, selectedIndices: [1, 2, 3], primaryOldIndex: 1,
    oldToNew: [0, 1, -1, -1, 2] };
  const invalid = [
    { ...base, oldToNew: [0, 1, -1] },
    { ...base, oldToNew: [0, 1, -1, -1, 1] },
    { ...base, oldToNew: [0, 1, -1, -1, 3] },
    { ...base, oldToNew: [0, '1', -1, -1, 2] },
    { ...base, selectedIndices: [1, 3, 4] },
    { ...base, oldToNew: [0, -1, 1, -1, 2] },
    { ...base, newCount: 4 },
    { ...base, primaryOldIndex: 2 },
  ];
  for (const value of invalid) assert.throws(() => validateNativeEnvelopeIndexMap(value));
});

test('requires a privately branded validator result', () => {
  const fabricated = Object.freeze({
    oldCount: 9, newCount: 5, primaryOldIndex: 2,
    selectedIndices: Object.freeze([2, 3, 4, 5, 6]),
    oldToNew: Object.freeze([0, 1, 2, -1, -1, -1, -1, 3, 4]),
  });
  assert.throws(() => migrateNativeEnvelopeLocator(fabricated, 2, {
    objectId: 'p2:o7', objectIndex: 7, parentObjectId: '', parentObjectIndex: null,
    formPath: [], nested: false,
  }), /validated native envelope/u);
});

test('rejects wrong-page prefixes and inconsistent nested parents and leaves malformed inputs untouched', () => {
  const map = validated();
  const malformed = [
    { objectId: 'p1:o7', objectIndex: 7, parentObjectId: '', parentObjectIndex: null, formPath: [], nested: false },
    { objectId: 'p2:o8/f4/f1', objectIndex: 1, parentObjectId: 'p2:o8', parentObjectIndex: 8, formPath: [4, 1], nested: true },
    { objectId: 'p2:o8/f4/f2', objectIndex: 1, parentObjectId: 'p2:o8/f4', parentObjectIndex: 8, formPath: [4, 1], nested: true },
    { objectId: 'p2:o8/f4', objectIndex: 4, parentObjectId: 'p2:o7', parentObjectIndex: 8, formPath: [4], nested: true },
    { objectId: 'p2:o7', objectIndex: 7, parentObjectId: '', parentObjectIndex: null, formPath: [] },
  ];
  for (const locator of malformed) {
    const before = structuredClone(locator);
    assert.throws(() => migrateNativeEnvelopeLocator(map, 2, locator));
    assert.deepEqual(locator, before);
  }
});

test('validates canonical identity before retiring a removed locator', () => {
  const map = validated();
  const removed = { objectId: 'p2:o3', objectIndex: 3, parentObjectId: '', parentObjectIndex: null,
    formPath: [], nested: false };
  assert.equal(migrateNativeEnvelopeLocator(map, 2, removed), null);
  assert.throws(() => migrateNativeEnvelopeLocator(map, 2, { ...removed, objectId: 'p9:o3' }), /inconsistent/u);
  assert.throws(() => migrateNativeEnvelopeLocator(map, 2, {
    objectId: 'p2:o3/f1', objectIndex: 1, parentObjectId: 'p2:o99', parentObjectIndex: 3,
    formPath: [1], nested: true,
  }), /do not match/u);
});
