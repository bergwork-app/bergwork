// Umbau U5e S1: the candidate index the layer list binds with (model/native-layer-candidate-index.js), patched from
// the checked scene delta (model/object-delta.js). A patched index equals the whole build (lists, order, text keys)
// over random sequences of replaced, inserted, removed and moved objects, several steps in a row; unchanged objects
// keep their display copy and untouched lists are shared; the switch off, a base without index and a text twin
// without stable id build whole, counted by reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  objectDeltaStats, recordObjectsDelta, recordSceneObjectsDelta, resetObjectDeltaStats, setObjectDeltaEnabled,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js';
import {
  candidateTextMapEntries, createNativeLayerCandidateIndexer,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-layer-candidate-index.js';

const obj = (stableId, extra = {}) => ({ stableId, objectId: `o-${stableId}`, typeName: 'path', ...extra });

test.beforeEach(() => {
  setObjectDeltaEnabled(true);
  resetObjectDeltaStats();
});
test.after(() => setObjectDeltaEnabled(null));

const PAGE = Object.freeze({ id: 'p1', width: 600, height: 800, rotation: 0 });
const toDisplay = (page, object) => ({ ...object, bbox: { x: object.x, y: page.height - object.y, w: 5, h: 5 } });
const normalizeText = value => String(value || '').replace(/\s+/gu, ' ').trim();
const GEOMETRY = '600:800:0';

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

let serial = 0;
function randomObject(random, stableId = `s${serial += 1}`) {
  const roll = random();
  const typeName = roll < 0.55 ? 'text' : roll < 0.8 ? 'path' : roll < 0.9 ? 'image' : 'Shading';
  return {
    stableId,
    objectId: `o${serial += 1}`,
    objectIndex: serial,
    typeName,
    x: Math.round(random() * 500),
    y: Math.round(random() * 700),
    ...(typeName === 'text' ? { text: ['dense plan A', ' Weg ', 'B 245', '', 'Weg', 'Feld  3'][Math.floor(random() * 6)] } : {}),
    ...(random() < 0.08 ? { nested: true } : {}),
  };
}

// One random change of the scene list: replace, insert, delete or move an object (listed ids returned).
function randomChange(random, objects) {
  const next = [...objects];
  const changed = new Set();
  const count = 1 + Math.floor(random() * 3);
  for (let step = 0; step < count; step += 1) {
    const roll = random();
    const index = Math.floor(random() * next.length);
    if (roll < 0.45 && next.length) {
      const replaced = { ...next[index], x: next[index].x + 7, ...(next[index].typeName === 'text' && random() < 0.5 ? { text: 'Weg' } : {}) };
      next[index] = replaced;
      changed.add(replaced.stableId);
    } else if (roll < 0.65) {
      const inserted = randomObject(random);
      next.splice(index, 0, inserted);
      changed.add(inserted.stableId);
    } else if (roll < 0.85 && next.length > 1) {
      changed.add(next[index].stableId);
      next.splice(index, 1);
    } else if (next.length > 1) {
      const [moved] = next.splice(index, 1);
      const copy = { ...moved, objectIndex: serial += 1 };
      next.splice(Math.floor(random() * next.length), 0, copy);
      changed.add(copy.stableId);
    }
  }
  return { next, changed };
}

function snapshotIndex(index) {
  const describe = list => (list || []).map(object => `${object.stableId}|${object.typeName}|${object.x}|${object.text ?? ''}|${object.bbox.y}`);
  const byType = Object.fromEntries([...index.byType.entries()].map(([key, list]) => [key, describe(list)])
    .sort(([left], [right]) => left.localeCompare(right)));
  const textByContent = Object.fromEntries(candidateTextMapEntries(index.textByContent)
    .map(([key, list]) => [key, describe(list)]).sort(([left], [right]) => left.localeCompare(right)));
  return { byType, textByContent };
}

test('S1: a patched candidate index equals the whole build, lists and order, over random sequences', () => {
  for (let seed = 1; seed <= 25; seed += 1) {
    const random = seeded(seed);
    const indexer = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
    let descriptors = Array.from({ length: 60 }, () => randomObject(random));
    let scene = descriptors;
    recordSceneObjectsDelta(scene, undefined, descriptors);
    indexer(PAGE, scene, GEOMETRY);
    for (let step = 0; step < 14; step += 1) {
      const { next, changed } = randomChange(random, scene);
      recordObjectsDelta(next, descriptors, changed);
      assert.ok(recordSceneObjectsDelta(next, scene, next), `seed ${seed} step ${step}: checked delta`);
      descriptors = next;
      scene = next;
      const patched = indexer(PAGE, scene, GEOMETRY);
      const whole = createNativeLayerCandidateIndexer({ toDisplay, normalizeText })(PAGE, scene, GEOMETRY);
      assert.deepEqual(snapshotIndex(patched), snapshotIndex(whole), `seed ${seed} step ${step}`);
      assert.equal(indexer(PAGE, scene, GEOMETRY), patched, 'the same list reads the cached index');
    }
  }
  const stats = objectDeltaStats().index;
  assert.equal(stats.patched, 25 * 14, 'every step after the first was patched');
  assert.equal(stats.full, 25 * 14 + 25, 'the reference builds and the first index of each run');
});

test('S1: unchanged objects keep their display copy; a patch shares the lists of untouched types', () => {
  const indexer = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
  const base = [obj('a', { typeName: 'text', text: 'Weg', x: 1, y: 1 }), obj('b', { x: 2, y: 2 }), obj('c', { typeName: 'image', x: 3, y: 3 })];
  recordSceneObjectsDelta(base, undefined, base);
  const first = indexer(PAGE, base, GEOMETRY);
  const next = [base[0], { ...base[1], x: 9 }, base[2]];
  recordObjectsDelta(next, base, ['b']);
  recordSceneObjectsDelta(next, base, next);
  const patched = indexer(PAGE, next, GEOMETRY);
  assert.equal(patched.byType.get('text'), first.byType.get('text'), 'text list shared');
  assert.equal(patched.byType.get('image'), first.byType.get('image'), 'image list shared');
  assert.notEqual(patched.byType.get('path'), first.byType.get('path'));
  assert.equal(patched.byType.get('path')[0].x, 9);
  assert.equal(patched.textByContent, first.textByContent, 'no text changed, the text map is shared');
  // A whole build of an unrelated list with the same objects reuses their display copies.
  const rebuilt = indexer(PAGE, [...next], GEOMETRY);
  assert.equal(rebuilt.byType.get('text')[0], first.byType.get('text')[0]);
});

test('S1: switch off, a base that is not indexed and a text twin without stable id build whole', () => {
  const indexer = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
  const base = [obj('a', { typeName: 'text', text: 'Weg', x: 1, y: 1 }), { objectId: 'x', typeName: 'text', text: 'Weg', x: 2, y: 2 }];
  recordSceneObjectsDelta(base, undefined, base);
  const next = [{ ...base[0], x: 5 }, base[1]];
  recordObjectsDelta(next, base, ['a']);
  recordSceneObjectsDelta(next, base, next);
  indexer(PAGE, next, GEOMETRY);
  assert.equal(objectDeltaStats().index.fallback['base-not-indexed'], 1);
  indexer(PAGE, base, GEOMETRY);
  const after = [{ ...next[0], x: 6 }, base[1]];
  recordObjectsDelta(after, base, ['a']);
  recordSceneObjectsDelta(after, base, after);
  const index = indexer(PAGE, after, GEOMETRY);
  assert.equal(objectDeltaStats().index.fallback['unidentified-text-twin'], 1);
  assert.deepEqual(index.textByContent.get('Weg').map(item => item.x), [6, 2]);
  setObjectDeltaEnabled(false);
  indexer(PAGE, [...after], GEOMETRY);
  assert.equal(objectDeltaStats().index.fallback['switched-off'], 1);
});
