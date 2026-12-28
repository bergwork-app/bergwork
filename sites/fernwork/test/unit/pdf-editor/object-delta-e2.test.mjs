// Umbau U5e E2, follow-ups of the E1 review:
// - An Undo/Redo patch (publishHistoryPatchInspection) keeps its delta across a page epoch the worker proved, as a
//   forward text commit does; without the proof it rebuilds. A patch from a base other than the published list is
//   caught by the scene check (an unlisted change rebuilds, never a wrong patch).
// - PDF_OBJECT_DELTA off: no display copy is shared between lists.
// - The trail of list events runs only with its debug switch.
// - Candidate index: an object that turns nested or back, another page geometry, a base that is gone, two objects with
//   the same stable id.
import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import {
  changedStableIdsBetween, objectDeltaStats, objectsLineage, recordObjectsDelta, recordSceneObjectsDelta,
  resetObjectDeltaStats, sceneObjectsDelta, setObjectDeltaEnabled, setObjectDeltaTrace, traceObjectLists,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js';
import {
  publishCommittedInspection, publishHistoryPatchInspection,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js';
import {
  candidateTextMapEntries, createNativeLayerCandidateIndexer,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/native-layer-candidate-index.js';

const obj = (stableId, extra = {}) => ({ stableId, objectId: `o-${stableId}`, typeName: 'path', ...extra });
const ids = set => [...(set || [])].sort();
const PAGE = Object.freeze({ id: 'p1', width: 600, height: 800, rotation: 0 });
const toDisplay = (page, object) => ({ ...object, bbox: { x: object.x, y: page.height - object.y, w: 5, h: 5 } });
const normalizeText = value => String(value || '').replace(/\s+/gu, ' ').trim();

test.beforeEach(() => {
  setObjectDeltaEnabled(true);
  setObjectDeltaTrace(null);
  resetObjectDeltaStats();
});
test.after(() => {
  setObjectDeltaEnabled(null);
  setObjectDeltaTrace(null);
});

const proof = pageIndex => ({ diagnostics: { timing: { topologyPreservingTextReplacementPages: [pageIndex] } } });

test('history patch: an epoch the step advanced keeps the delta only with the worker\'s proof', () => {
  const runtime = { publishPageInspection: (pageId, inspection) => inspection };
  const base = { pageId: 'p1', pageEpoch: 4, width: 600, height: 800, objects: [obj('a'), obj('b', { text: 'b X' })] };
  const undone = { ...base, pageEpoch: 5, objects: [base.objects[0], obj('b', { text: 'b' })] };
  const result = { effects: [{ stableId: 'b', action: 'object.transform' }], pageEpochs: { p1: 5 }, ...proof(2) };
  publishHistoryPatchInspection(runtime, 'p1', undone, { base, result, pageIndex: 2 });
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(base.objects), undone.objects)), ['b']);
  // Proof for another page, or none: rebuilt and counted as a page epoch (not as a whole inspection).
  const other = { ...base, pageEpoch: 5, objects: [base.objects[0], obj('b', { text: 'b' })] };
  publishHistoryPatchInspection(runtime, 'p1', other, { base, result: { ...result, ...proof(3) }, pageIndex: 2 });
  assert.equal(changedStableIdsBetween(objectsLineage(base.objects), other.objects), null);
  const stats = objectDeltaStats().inspections;
  assert.equal(stats.delta, 1);
  assert.deepEqual(stats.fallback, { 'page-epoch': 1 });
  // Same epoch: a delta without any proof.
  const same = { ...base, objects: [obj('a', { moved: true }), base.objects[1]] };
  publishHistoryPatchInspection(runtime, 'p1', same, {
    base, result: { effects: [{ stableId: 'a' }], pageEpochs: { p1: 4 } }, pageIndex: 0,
  });
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(base.objects), same.objects)), ['a']);
});

test('history patch from a base other than the published list: the scene check rebuilds, it never patches wrongly', () => {
  const runtime = { publishPageInspection: (pageId, inspection) => inspection };
  const published = { pageId: 'p1', pageEpoch: 1, width: 600, height: 800, objects: [obj('a'), obj('b'), obj('c')] };
  const scene = published.objects.map(object => ({ ...object, scene: true }));
  recordSceneObjectsDelta(scene, undefined, published.objects, 'p1');
  // The Undo patched an older inspection of the page, where `c` still had its earlier state, and named only `a`.
  const older = { ...published, objects: [published.objects[0], published.objects[1], obj('c', { old: true })] };
  recordObjectsDelta(older.objects, published.objects, ['c'], 'test', 'test');
  const undone = { ...older, objects: [obj('a', { moved: true }), older.objects[1], older.objects[2]] };
  publishHistoryPatchInspection(runtime, 'p1', undone, {
    base: older, result: { effects: [{ stableId: 'a' }], pageEpochs: { p1: 1 } }, pageIndex: 0,
  });
  // The chain joins over `older` and names a and c; the scene list built from it differs exactly there.
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(published.objects), undone.objects)), ['a', 'c']);
  const nextScene = [{ ...undone.objects[0], scene: true }, scene[1], { ...undone.objects[2], scene: true }];
  assert.ok(recordSceneObjectsDelta(nextScene, scene, undone.objects, 'p1'));
  // Had the scene kept an object the chain does not name as changed while it differs, the check refuses it.
  const wrongScene = [{ ...undone.objects[0], scene: true }, { ...scene[1], changedBehindTheChain: true }, nextScene[2]];
  assert.equal(recordSceneObjectsDelta(wrongScene, scene, undone.objects, 'p1'), null);
  assert.equal(sceneObjectsDelta(wrongScene), null);
  assert.equal(objectDeltaStats().scene.fallback['unlisted-change'], 1);
});

test('switch off: the candidate index shares no display copy between lists', () => {
  const objects = [obj('a', { typeName: 'text', text: 'Weg', x: 1, y: 1 }), obj('b', { x: 2, y: 2 })];
  const on = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
  assert.equal(on(PAGE, [...objects], 'g').byType.get('path')[0], on(PAGE, [...objects], 'g').byType.get('path')[0]);
  setObjectDeltaEnabled(false);
  const off = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
  assert.notEqual(off(PAGE, [...objects], 'g').byType.get('path')[0], off(PAGE, [...objects], 'g').byType.get('path')[0]);
});

test('trail: list events are traced only with the debug switch', () => {
  assert.equal(traceObjectLists('publish', 'p1', { out: [obj('a')] }), null);
  assert.equal(objectDeltaStats().trail.length, 0);
  setObjectDeltaTrace(true);
  assert.equal(traceObjectLists('publish', 'p1', { out: [obj('a')] }).k, 'publish');
  assert.equal(objectDeltaStats().trail.length, 1);
});

function describeIndex(index) {
  const describe = list => (list || []).map(object => `${object.stableId}|${object.x}|${object.text ?? ''}|${object.bbox.y}`);
  return {
    byType: Object.fromEntries([...index.byType].map(([key, list]) => [key, describe(list)]).sort()),
    text: Object.fromEntries(candidateTextMapEntries(index.textByContent).map(([key, list]) => [key, describe(list)]).sort()),
  };
}

function step(indexer, base, next, changed, geometry = 'g', page = PAGE) {
  recordObjectsDelta(next, base, changed);
  recordSceneObjectsDelta(next, base, next);
  const patched = indexer(page, next, geometry);
  const whole = createNativeLayerCandidateIndexer({ toDisplay, normalizeText })(page, next, geometry);
  assert.deepEqual(describeIndex(patched), describeIndex(whole));
  return patched;
}

test('candidate index: nested and back, a twin stable id, another geometry equal the whole build', () => {
  const indexer = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
  const base = [obj('a', { typeName: 'text', text: 'Weg', x: 1, y: 1 }), obj('b', { typeName: 'text', text: 'Weg', x: 2, y: 2 }),
    obj('c', { x: 3, y: 3 })];
  recordSceneObjectsDelta(base, undefined, base);
  indexer(PAGE, base, 'g');
  const nested = [{ ...base[0], nested: true }, base[1], base[2]];
  const afterNested = step(indexer, base, nested, ['a']);
  assert.deepEqual(afterNested.textByContent.get('Weg').map(item => item.stableId), ['b']);
  const back = [{ ...nested[0], nested: false }, nested[1], nested[2]];
  step(indexer, nested, back, ['a']);
  // Two objects with the same stable id (a duplicate the worker has not split yet): both stay, in list order.
  const twin = [back[0], back[1], obj('b', { typeName: 'text', text: 'Weg', x: 4, y: 4 }), back[2]];
  const afterTwin = step(indexer, back, twin, ['b']);
  assert.deepEqual(afterTwin.textByContent.get('Weg').map(item => item.x), [1, 2, 4]);
  // Another page geometry is its own index (built whole), with display copies of that geometry.
  const turned = { ...PAGE, height: 900 };
  const otherGeometry = indexer(turned, twin, 'h');
  assert.equal(otherGeometry.byType.get('path')[0].bbox.y, 900 - 3);
  assert.equal(indexer(PAGE, twin, 'g').byType.get('path')[0].bbox.y, 800 - 3);
});

test('candidate index: a base that is gone builds whole (base-gone)', async () => {
  v8.setFlagsFromString('--expose_gc');
  const gc = vm.runInNewContext('gc');
  const indexer = createNativeLayerCandidateIndexer({ toDisplay, normalizeText });
  const keep = obj('k', { x: 1, y: 1 });
  let next = null;
  (() => {
    const base = [keep, obj('m', { x: 2, y: 2 })];
    recordSceneObjectsDelta(base, undefined, base);
    next = [keep, obj('m', { x: 3, y: 2 })];
    recordObjectsDelta(next, base, ['m']);
    recordSceneObjectsDelta(next, base, next);
  })();
  for (let round = 0; round < 5 && sceneObjectsDelta(next)?.base; round += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
  assert.equal(sceneObjectsDelta(next)?.base ?? null, null, 'the base list was collected');
  const index = indexer(PAGE, next, 'g');
  assert.deepEqual(index.byType.get('path').map(item => item.x), [1, 3]);
  assert.equal(objectDeltaStats().index.fallback['base-gone'], 1);
});

test('seam: publishCommittedInspection with the switch off records nothing', () => {
  setObjectDeltaEnabled(false);
  const runtime = { publishPageInspection: (pageId, inspection) => inspection };
  const base = { pageId: 'p1', pageEpoch: 1, objects: [obj('a')] };
  const next = { ...base, objects: [obj('a', { moved: true })] };
  publishCommittedInspection(runtime, 'p1', next, { base, changedStableIds: new Set(['a']) });
  assert.equal(changedStableIdsBetween(objectsLineage(base.objects), next.objects), null);
});
