// Umbau U5e S4: the page's layer keys and z order are kept while the key sequence is the same
// (pageLayerKeysFromLayers in pdf-tools-shell.jsx: per layer list, and the page's last list when a changed list has the
// same keys in the same order). Over random sequences of layer lists (objects replaced with their keys, keys
// replaced, inserted, removed, reordered; native object keys among them) and saved orders (none, partial, the whole
// page as the first edit materializes it, journal-like copies), the kept keys equal a whole computation
// (orderedPageLayerKeys) every time, and the z map follows the key list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withSourceIdOverrides } from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-by-source-id.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

function slice(startMarker, endMarker) {
  const start = shell.indexOf(startMarker);
  assert.ok(start >= 0, `marker ${startMarker}`);
  const end = shell.indexOf(endMarker, start);
  assert.ok(end > start, `marker ${endMarker}`);
  return shell.slice(start, end);
}

// The shell's own code (uniqueLayerList .. isOriginalObjectLayerKey, layerZMapForPage), with the frame merge stubbed
// (it merges two layers of one key into one; keys are what this test reads).
const source = [
  'const EMPTY_LAYER_ORDER = Object.freeze([]);',
  'function mergeExactNativeFrameLayer(previous) { return previous; }',
  slice('function uniqueLayerList(layers = []) {', '\n// PDF-P6: the page\'s layer order is read several times per change'),
  'const pageLayerKeysCache = new WeakMap();',
  'const layerZMapCache = new WeakMap();',
  'const lastPageLayerKeys = new Map();',
  slice('function pageLayerKeysFromLayers(doc, pageId, layers) {', '\nfunction pageLayerKeys(doc, pageId, options = {}) {'),
  'function layerZMapFor(keys) {',
  '  const cached = layerZMapCache.get(keys);',
  '  if (cached) return cached;',
  '  const map = new Map(keys.map((key, index) => [key, 10 + index]));',
  '  layerZMapCache.set(keys, map);',
  '  return map;',
  '}',
  'return { pageLayerKeysFromLayers, orderedPageLayerKeys, layerZMapFor, lastPageLayerKeys };',
].join('\n');
const shellLayerKeys = () => new Function(source)();

test('source: the z map is built from the page key list and kept per key list', () => {
  const body = slice('function layerZMapForPage(doc, pageId) {', '\n}\n');
  assert.match(body, /const keys = pageLayerKeys\(doc, pageId, \{ includeOriginalObjects: true \}\);/u);
  assert.match(body, /const cached = layerZMapCache\.get\(keys\);/u);
});

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

let serial = 0;
function makeLayer(random) {
  serial += 1;
  const roll = random();
  const key = roll < 0.5 ? `object:page-a:object:p0:o${serial}` : roll < 0.85 ? `text:page-a:txt:native:s${serial}`
    : `annotation:a${serial}`;
  return { key, item: { serial } };
}

function nextLayers(random, layers) {
  const next = [...layers];
  const count = 1 + Math.floor(random() * 3);
  for (let step = 0; step < count; step += 1) {
    const roll = random();
    const index = Math.floor(random() * next.length);
    if (roll < 0.4 && next.length) next[index] = { ...next[index], item: { moved: step } };
    else if (roll < 0.55 && next.length) next[index] = makeLayer(random);
    else if (roll < 0.7) next.splice(index, 0, makeLayer(random));
    else if (roll < 0.8 && next.length > 1) next.splice(index, 1);
    else if (roll < 0.9 && next.length > 1) {
      const [moved] = next.splice(index, 1);
      next.splice(Math.floor(random() * next.length), 0, moved);
    } else if (next.length) next.splice(index, 0, { ...next[index], item: { twin: true } });
  }
  return next;
}

test('S4: kept key lists equal a whole computation over random layer lists and saved orders; z map follows', () => {
  let kept = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const random = seeded(seed);
    const { pageLayerKeysFromLayers, orderedPageLayerKeys, layerZMapFor } = shellLayerKeys();
    let layers = Array.from({ length: 1500 }, () => makeLayer(random));
    let saved = null;
    let previousKeys = null;
    for (let step = 0; step < 12; step += 1) {
      layers = nextLayers(random, layers);
      const roll = random();
      if (roll < 0.2) saved = null;
      else if (roll < 0.4) saved = orderedPageLayerKeys(layers, saved || []); // the first edit materializes the page
      else if (roll < 0.5 && saved) saved = [...saved]; // a copy with the same keys (journal, Undo snapshot)
      else if (roll < 0.6) saved = [...(saved || [])].reverse().slice(0, 40);
      const doc = { layerOrder: saved ? { 'page-a': saved } : {} };
      const keys = pageLayerKeysFromLayers(doc, 'page-a', layers);
      assert.deepEqual(keys, orderedPageLayerKeys(layers, saved || []), `seed ${seed} step ${step}`);
      assert.equal(pageLayerKeysFromLayers(doc, 'page-a', layers), keys, 'the same list reads its keys again');
      if (keys === previousKeys) kept += 1;
      const z = layerZMapFor(keys);
      assert.equal(z.get(keys.at(-1)), 10 + keys.length - 1);
      previousKeys = keys;
    }
  }
  assert.ok(kept > 20, `unchanged key sequences keep their list (${kept})`);
});

test('text-only changes keep the native path rows without walking the page again', () => {
  // Exercise the actual native row projection in makeOriginalPdfObjectLayers.
  // A text edit changes the combined list but has no bearing on the path rows.
  let visits = 0;
  const project = new Function('nativeObjectHasExtent', 'originalNativeObjectLayer', [
    'return (doc, pageId, geometryKey, nativeObjects, cached) => {',
    '  const page = { id: pageId };',
    slice('  const nativeLayers = nativeObjects', '\n  const layers = [...textLayers, ...imageLayers, ...nativeLayers]'),
    '  return { pageId, geometryKey, nativeObjects, objectEdits: doc.objectEdits, nativeLayers };',
    '};',
  ].join('\n'))(
    object => { visits++; return object.visible; },
    (doc, page, id, key, object) => ({ id, key, object, edit: doc.objectEdits[object.id] }),
  );
  const items = [{ typeName: 'path', id: 'a', visible: true }, { typeName: 'text', visible: true },
    { typeName: 'image', visible: true }, { typeName: 'path', visible: false }];
  const doc = { objectEdits: {} };
  const entry = project(doc, 'p1', '0', items, null);
  assert.equal(entry.nativeLayers.length, 1);
  visits = 0;
  const next = project({ ...doc, textEdits: { a: {} } }, 'p1', '0', items, entry);
  assert.equal(visits, 0);
  assert.equal(next.nativeLayers, entry.nativeLayers);
  for (const args of [
    [doc, 'p2', '0', items],
    [doc, 'p1', '90', items],
    [doc, 'p1', '0', [...items]],
    [{ objectEdits: { a: { x: 2 } } }, 'p1', '0', items],
  ]) {
    const changed = project(...args, entry);
    assert.notEqual(changed.nativeLayers, entry.nativeLayers);
    assert.deepEqual(changed.nativeLayers, project(...args, null).nativeLayers);
  }
  assert.notEqual(project(doc, 'p1', '0', items, { ...entry, nativeLayers: null }).nativeLayers, entry.nativeLayers);
});

test('a text change on the same inspected page keeps the native source index', () => {
  const indexFor = new Function([
    'const sceneObjectsDelta = () => null;',
    'const wholeSourceIdMap = (objects, key) => new Map(objects.map(o => [key(o), o]));',
    slice('function nativeObjectItemId(page, object) {', '\n}'),
    '}',
    slice('function nativeBySourceIdFor(page, nativeObjects, cached) {', '\n}'),
    '}',
    'return nativeBySourceIdFor;',
  ].join('\n'))();
  const nativeObjects = [{ objectIndex: 1 }];
  const page = { id: 'a' };
  const index = indexFor(page, nativeObjects, null);
  const cached = { pageId: page.id, nativeObjects, nativeBySourceId: index };
  assert.equal(indexFor(page, nativeObjects, cached), index);
  const other = indexFor({ id: 'b' }, nativeObjects, cached);
  assert.equal(other.get('b:object:1'), nativeObjects[0]);
  assert.equal(other.has('a:object:1'), false);
  const replacement = { objectIndex: 1 };
  assert.equal(indexFor(page, [replacement], cached).get('a:object:1'), replacement);
  // An overlay still points to the object it superseded. Do not carry its
  // chain into another text edit just because the current list is unchanged.
  const current = [replacement];
  const overlay = withSourceIdOverrides(index, new Map([['a:object:1', replacement]]));
  const flat = indexFor(page, current, { ...cached, nativeObjects: current, nativeBySourceId: overlay });
  assert.ok(flat instanceof Map);
  assert.deepEqual([...flat], [...overlay]);
  assert.equal(flat.get('a:object:1'), replacement);
});
