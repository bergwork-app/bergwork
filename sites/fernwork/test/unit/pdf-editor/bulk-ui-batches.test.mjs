// bulk-action-over-256-objects-rejected: a gesture over N objects of a dense page (Ctrl+A on a plan's map: 36 227)
// restored and patched its per-object UI state one object at a time, and each step copied the page's whole edit
// collection, layer lists or object list (O(N²): a drag of 8000 objects was usable after 34 s). The batch forms do it
// once and must give exactly what the per-object fold gave. Checked here on seeded random cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreSourceUiState, restoreSourceUiStates } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';
import { inspectionAfterCommittedEffects, inspectionAfterCommittedEffectsForIds } from '../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js';

globalThis.window ??= globalThis;

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const pick = (next, list) => list[Math.floor(next() * list.length)];

const KINDS = ['object', 'text', 'image'];
const COLLECTION = { object: 'objectEdits', text: 'textEdits', image: 'imageEdits' };
const LAYER_PREFIX = { object: 'object', text: 'text', image: 'image' };

function uiCase(seed) {
  const next = random(seed);
  const ids = Array.from({ length: 60 }, (_, index) => `p1:object:p1:o${index}`);
  const doc = { id: 'doc', pages: [{ id: 'p1' }, { id: 'p2' }], textEdits: {}, imageEdits: {}, objectEdits: {}, layerOrder: {} };
  for (const id of ids) {
    if (next() < 0.3) doc[COLLECTION[pick(next, KINDS)]][id] = { pageId: 'p1', x: Math.round(next() * 100) };
  }
  const layerKeys = ids.flatMap(id => KINDS.map(kind => `${LAYER_PREFIX[kind]}:${id}`));
  doc.layerOrder.p1 = layerKeys.filter(() => next() < 0.2);
  doc.layerOrder.p2 = [...layerKeys.filter(() => next() < 0.05), 'annotation:a1', doc.layerOrder.p1[0]].filter(Boolean);
  if (next() < 0.5) doc.layerOrder.p3 = 'not a list';
  const entries = Array.from({ length: 150 }, () => {
    const kind = pick(next, KINDS);
    const id = pick(next, ids);
    const roll = next();
    const state = roll < 0.1 ? null : {
      exists: next() < 0.6,
      value: { pageId: 'p1', moved: Math.round(next() * 1000) },
      ...(roll < 0.2 ? {} : { layerPlacements: next() < 0.5 ? [] : [{ pageId: pick(next, ['p1', 'p2', 'p4']), index: Math.floor(next() * 40) - 5 }] }),
    };
    return { kind, id, state };
  });
  return { doc, entries };
}

test('restoreSourceUiStates gives what restoreSourceUiState gave for each target in turn', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const { doc, entries } = uiCase(seed);
    const folded = entries.reduce((current, { kind, id, state }) => restoreSourceUiState(current, kind, id, state), doc);
    assert.deepStrictEqual(restoreSourceUiStates(doc, entries), folded, `seed ${seed}`);
  }
  const { doc } = uiCase(99);
  assert.equal(restoreSourceUiStates(doc, [{ kind: 'object', id: 'x', state: null }]), doc, 'no state: the same document');
});

function inspectionCase(seed, { duplicate = false, textLines = false } = {}) {
  const next = random(seed);
  const count = 120;
  const objects = Array.from({ length: count }, (_, index) => ({
    stableId: `s${index}`, objectIndex: index * 2, typeName: 'path',
    matrix: { a: 1, b: 0, c: 0, d: 1, e: index, f: 0 },
    pageMatrix: { a: 1, b: 0, c: 0, d: 1, e: index, f: 0 },
    pageQuad: [{ x: index, y: 0 }, { x: index + 1, y: 0 }, { x: index + 1, y: 2 }, { x: index, y: 2 }],
    bounds: { left: index, bottom: 0, right: index + 1, top: 2 },
  }));
  if (duplicate) objects.push({ ...objects[5] });
  const inspection = { pageId: 'p1', pageEpoch: 3, objectCount: next() < 0.5 ? count : undefined, objects,
    ...(textLines ? { textLines: [] } : {}) };
  const ids = new Set();
  const effects = [];
  for (let n = 0; n < 160; n += 1) {
    const index = Math.floor(next() * (count + 12));
    const stableId = `s${index}`;
    ids.add(stableId);
    const roll = next();
    const matrix = [1, 0, 0, 1, index + Math.round(next() * 20), Math.round(next() * 9)];
    if (roll < 0.25) effects.push({ stableId, action: 'object.transform', afterMatrix: matrix,
      afterBounds: { left: matrix[4], bottom: matrix[5], right: matrix[4] + 1, top: matrix[5] + 2 } });
    else if (roll < 0.35) effects.push({ stableId, action: 'object.set-properties', afterStrokeColor: [200, 0, 0, 255] });
    else if (roll < 0.5) effects.push({ stableId, action: next() < 0.5 ? 'object.delete' : 'delete' });
    else if (roll < 0.85) effects.push({ stableId, action: 'object.transform', afterMatrix: matrix,
      semanticSourceId: next() < 0.5 ? `p1:object:${stableId}` : undefined,
      afterBinding: { pageId: next() < 0.85 ? 'p1' : 'p2', page: { pageId: 'p1', pageEpoch: 4 + n, objectCount: count + n },
        descriptor: { stableId, objectIndex: index * 2 + (next() < 0.5 ? 1 : 0), typeName: 'path',
          matrix: { a: 1, b: 0, c: 0, d: 1, e: index, f: 0 }, pageQuad: [{ x: index, y: 0 }] } } });
    else effects.push(null);
  }
  for (let n = 0; n < 10; n += 1) ids.add(`s${Math.floor(next() * count)}`);
  ids.add('');
  return { inspection, ids: [...ids], effects };
}

test('inspectionAfterCommittedEffectsForIds gives what inspectionAfterCommittedEffects gave for each id in turn', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    for (const options of [{}, { textLines: true }, { duplicate: true }]) {
      const { inspection, ids, effects } = inspectionCase(seed, options);
      const folded = ids.reduce((current, stableId) => inspectionAfterCommittedEffects(current, stableId, effects), inspection);
      assert.deepStrictEqual(inspectionAfterCommittedEffectsForIds(inspection, ids, effects), folded,
        `seed ${seed} ${JSON.stringify(options)}`);
    }
  }
  const { inspection } = inspectionCase(7);
  const untouched = Array.from({ length: 40 }, (_, index) => `none-${index}`);
  assert.equal(inspectionAfterCommittedEffectsForIds(inspection, untouched, []), inspection, 'no effects: the same inspection');
});
