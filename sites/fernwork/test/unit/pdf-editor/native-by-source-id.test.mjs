// Umbau U5e S2: `nativeBySourceId` patched from the checked scene delta (model/native-by-source-id.js) equals the whole
// build over random sequences (replaced, inserted, removed, moved objects, duplicate keys), several steps in a row and
// past the overlay depth; a patch is made only from exactly the delta's base; overlays do not change afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recordObjectsDelta, recordSceneObjectsDelta, sceneObjectsDelta, setObjectDeltaEnabled,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js';
import {
  MAX_OVERLAY_DEPTH, patchedSourceIdMap, SourceIdOverlayMap, wholeSourceIdMap, withSourceIdOverrides,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-by-source-id.js';

test.beforeEach(() => setObjectDeltaEnabled(true));
test.after(() => setObjectDeltaEnabled(null));

const keyOf = object => `p1:object:${object.objectId}`;

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

let serial = 0;
const make = (random, objectId = `p0:o${serial += 1}`) => ({ stableId: `s${serial += 1}`, objectId, x: Math.round(random() * 100) });

function change(random, objects) {
  const next = [...objects];
  const changed = new Set();
  for (let step = 0, count = 1 + Math.floor(random() * 3); step < count; step += 1) {
    const roll = random();
    const index = Math.floor(random() * next.length);
    if (roll < 0.4 && next.length) {
      next[index] = { ...next[index], x: next[index].x + 1 };
      changed.add(next[index].stableId);
    } else if (roll < 0.6) {
      // Sometimes a key another object already holds (a duplicate the patch must refuse).
      const object = random() < 0.15 && next.length ? make(random, next[Math.floor(random() * next.length)].objectId) : make(random);
      next.splice(index, 0, object);
      changed.add(object.stableId);
    } else if (roll < 0.8 && next.length > 1) {
      changed.add(next[index].stableId);
      next.splice(index, 1);
    } else if (next.length > 1) {
      const [moved] = next.splice(index, 1);
      const copy = { ...moved };
      next.splice(Math.floor(random() * next.length), 0, copy);
      changed.add(copy.stableId);
    }
  }
  return { next, changed };
}

const describe = map => [...map.entries()].map(([key, value]) => `${key}=${value.stableId}`).sort();

test('S2: a patched source-id map equals the whole build over random sequences', () => {
  let patchedCount = 0;
  let refused = 0;
  for (let seed = 1; seed <= 30; seed += 1) {
    const random = seeded(seed);
    let objects = Array.from({ length: 40 }, () => make(random));
    recordSceneObjectsDelta(objects, undefined, objects);
    let map = wholeSourceIdMap(objects, keyOf);
    for (let step = 0; step < 20; step += 1) {
      const { next, changed } = change(random, objects);
      recordObjectsDelta(next, objects, changed);
      assert.ok(recordSceneObjectsDelta(next, objects, next));
      const delta = sceneObjectsDelta(next);
      const whole = wholeSourceIdMap(next, keyOf);
      const patched = patchedSourceIdMap(map, objects, next, delta, keyOf);
      if (patched) {
        patchedCount += 1;
        assert.deepEqual(describe(patched), describe(whole), `seed ${seed} step ${step}`);
        assert.equal(patched.size, whole.size);
        for (const object of [...next, ...objects]) assert.equal(patched.get(keyOf(object)), whole.get(keyOf(object)));
        if (patched instanceof SourceIdOverlayMap) assert.ok(patched.depth <= MAX_OVERLAY_DEPTH);
        map = patched;
      } else {
        refused += 1;
        map = whole;
      }
      objects = next;
    }
  }
  assert.ok(patchedCount > 400, `most steps patched (${patchedCount}, refused ${refused})`);
  assert.ok(refused > 0, 'duplicate keys were refused at least once');
});

test('S2: a patch only from exactly the delta\'s base; an overlay is frozen', () => {
  const random = seeded(3);
  const base = Array.from({ length: 5 }, () => make(random));
  recordSceneObjectsDelta(base, undefined, base);
  const baseMap = wholeSourceIdMap(base, keyOf);
  const next = [base[0], { ...base[1], x: 99 }, ...base.slice(2)];
  recordObjectsDelta(next, base, [base[1].stableId]);
  recordSceneObjectsDelta(next, base, next);
  const delta = sceneObjectsDelta(next);
  assert.equal(patchedSourceIdMap(baseMap, [...base], next, delta, keyOf), null, 'another list than the base');
  assert.equal(patchedSourceIdMap(new Map(baseMap), base, next, delta, keyOf), null, 'a map not built here');
  const overlay = patchedSourceIdMap(baseMap, base, next, delta, keyOf);
  assert.ok(overlay instanceof SourceIdOverlayMap);
  assert.ok(Object.isFrozen(overlay));
  assert.equal(overlay.get(keyOf(base[1])).x, 99);
  assert.equal(baseMap.get(keyOf(base[1])).x, base[1].x, 'the base map is unchanged');
  // Plain overrides past the depth are compacted into a Map.
  let map = baseMap;
  for (let step = 0; step < MAX_OVERLAY_DEPTH + 1; step += 1) map = withSourceIdOverrides(map, new Map([[`k${step}`, { stableId: step }]]));
  assert.ok(map instanceof Map);
  assert.equal(map.size, base.length + MAX_OVERLAY_DEPTH + 1);
});
