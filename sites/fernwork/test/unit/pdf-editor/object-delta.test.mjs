// Umbau U5e S0: the object delta from where a change is known down to the scene page.
// - Object-list chain: a commit's list, the worker's answer and a list two steps on find their changed ids over the
//   nearest common list; nothing holds an older list.
// - The scene check: only listed objects may differ, everything else is the same object in the same order.
// - The seam records a delta for a patched commit, an Undo patch and a multi-object move; null for a hit inspection,
//   a page in batches, another page epoch or page box, and a whole inspection.
// - The worker's delta: the objects it sent anew and those it left out.
// - Source checks: the scene page stays a new object per change; Undo and the multi-object move publish through the
//   seam.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  changedStableIdsBetween, objectDeltaStats, objectsLineage, recordObjectsDelta, recordSceneObjectsDelta,
  resetObjectDeltaStats, sceneObjectsDelta, setObjectDeltaEnabled, verifiedObjectsDelta, inspectionDeltaProblem,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-delta.js';
import {
  committedChangedStableIds, publishCommittedInspection,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js';
import { workerDeltaChangedStableIds } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

const obj = (stableId, extra = {}) => ({ stableId, objectId: `o-${stableId}`, typeName: 'path', ...extra });
const ids = set => [...(set || [])].sort();

test.beforeEach(() => {
  setObjectDeltaEnabled(true);
  resetObjectDeltaStats();
});
test.after(() => setObjectDeltaEnabled(null));

test('chain: a commit and the worker answer from the same list meet over it; unknown lists give null', () => {
  const o1 = [obj('a'), obj('b'), obj('c')];
  const o2 = [o1[0], obj('b', { moved: true }), o1[2]];
  const o3 = [obj('a', { text: 'x' }), o1[1], o1[2]];
  assert.equal(recordObjectsDelta(o2, o1, ['b']), true);
  assert.equal(recordObjectsDelta(o3, o1, new Set(['a'])), true);
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(o1), o2)), ['b']);
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(o2), o3)), ['a', 'b'], 'over the common list o1');
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(o2), o2)), []);
  const o4 = [o3[0], o3[1]];
  recordObjectsDelta(o4, o3, ['c']);
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(o1), o4)), ['a', 'c']);
  assert.equal(changedStableIdsBetween(objectsLineage([obj('z')]), o4), null, 'no common list');
  assert.equal(recordObjectsDelta([obj('q')], o4, null, 'whole-inspection'), false);
  assert.equal(objectDeltaStats().inspections.fallback['whole-inspection'], 1);
});

test('switch off: nothing recorded, every scene list rebuilt', () => {
  setObjectDeltaEnabled(false);
  const o1 = [obj('a')];
  const o2 = [obj('a', { moved: true })];
  assert.equal(recordObjectsDelta(o2, o1, ['a']), false);
  assert.equal(changedStableIdsBetween(objectsLineage(o1), o2), null);
  assert.equal(recordSceneObjectsDelta(o2, o1, o2), null);
  assert.equal(sceneObjectsDelta(o2), null);
  assert.equal(objectDeltaStats().scene.fallback['switched-off'], 1);
});

test('scene check: replaced, inserted and removed listed objects pass; an unlisted change or a new order does not', () => {
  const a = obj('a'); const b = obj('b'); const c = obj('c'); const d = obj('d');
  const base = [a, b, c];
  assert.deepEqual(verifiedObjectsDelta(base, [a, obj('b'), c], new Set(['b'])),
    { changedIndexes: [1], removedIndexes: [1] });
  assert.deepEqual(verifiedObjectsDelta(base, [a, d, b, c], new Set(['d'])), { changedIndexes: [1], removedIndexes: [] });
  assert.deepEqual(verifiedObjectsDelta(base, [a, c], new Set(['b'])), { changedIndexes: [], removedIndexes: [1] });
  assert.deepEqual(verifiedObjectsDelta(base, [c, a, b], new Set(['c'])), { changedIndexes: [0], removedIndexes: [2] },
    'a listed object may move');
  assert.equal(verifiedObjectsDelta(base, [a, obj('b'), c], new Set(['c'])), null, 'unlisted change');
  assert.equal(verifiedObjectsDelta(base, [b, a, c], new Set([])), null, 'unlisted reorder');
  assert.equal(verifiedObjectsDelta(base, [a, b], new Set([])), null, 'unlisted removal');
});

test('scene delta: recorded against the previous scene list when the descriptor chain names the change', () => {
  const d1 = [obj('a'), obj('b')];
  const s1 = d1.map(item => ({ ...item, scene: true }));
  recordSceneObjectsDelta(s1, undefined, d1);
  const d2 = [d1[0], obj('b', { moved: true })];
  recordObjectsDelta(d2, d1, ['b']);
  const s2 = [s1[0], { ...d2[1], scene: true }];
  const delta = recordSceneObjectsDelta(s2, s1, d2);
  assert.ok(delta);
  assert.equal(sceneObjectsDelta(s2).base, s1);
  assert.deepEqual(sceneObjectsDelta(s2).changedIndexes, [1]);
  // A list that changed more than its chain says is rebuilt.
  const d3 = [obj('a', { moved: true }), d2[1]];
  recordObjectsDelta(d3, d2, []);
  const s3 = [{ ...d3[0], scene: true }, s2[1]];
  assert.equal(recordSceneObjectsDelta(s3, s2, d3), null);
  // A scene list whose source is unknown is rebuilt.
  assert.equal(recordSceneObjectsDelta([s1[0]], [s1[0], s1[1]], [d1[0]]), null);
  // A whole inspection (its list carries no delta) and two chains that do not meet are rebuilt.
  const whole = [obj('a'), obj('b')];
  assert.equal(recordSceneObjectsDelta(whole.map(item => ({ ...item })), s2, whole), null);
  const elsewhere = [obj('x')];
  const elsewhereNext = [obj('x', { moved: true })];
  recordObjectsDelta(elsewhereNext, elsewhere, ['x']);
  assert.equal(recordSceneObjectsDelta([{ ...elsewhereNext[0] }], s2, elsewhereNext), null);
  const stats = objectDeltaStats().scene;
  assert.equal(stats.delta, 1);
  assert.deepEqual(stats.fallback, {
    'unlisted-change': 1, 'base-unknown': 1, 'untracked-list': 1, 'no-common-base': 1,
  });
});

test('seam: a patched commit records its ids; hit, batches, page epoch, page box and whole inspections do not', () => {
  const published = [];
  const runtime = {
    pageInspections: new Map(),
    pageHitInspections: new Map(),
    publishInspectionVersion: () => {},
    publishPageInspection: (pageId, inspection) => { published.push(inspection); return inspection; },
  };
  const base = { pageId: 'p1', pageEpoch: 2, width: 600, height: 800, objects: [obj('a'), obj('b')] };
  runtime.pageInspections.set('p1', base);
  const next = { ...base, objects: [base.objects[0], obj('b', { moved: true })] };
  publishCommittedInspection(runtime, 'p1', next, { base, changedStableIds: committedChangedStableIds([{ stableId: 'b' }]) });
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(base.objects), next.objects)), ['b']);
  assert.equal(published.at(-1), next);

  const hitIds = committedChangedStableIds([{ stableId: 'b' }], [], { hitInspection: true });
  assert.equal(hitIds, null, 'a hit inspection gives null (review U5a, point 3)');
  assert.equal(committedChangedStableIds([{ stableId: 'b' }], [], { batched: true }), null);
  const hit = { ...next, hitInspection: true, objects: [obj('b')] };
  assert.equal(publishCommittedInspection(runtime, 'p1', hit, { base, changedStableIds: new Set(['b']) }), hit);
  assert.equal(runtime.pageHitInspections.get('p1'), hit);

  for (const [problem, changed] of [
    ['page-epoch', { pageEpoch: 3 }],
    ['page-box', { pageBox: { left: 0, bottom: 0, right: 500, top: 800 } }],
    ['batched-page', { inspectionBatch: { complete: false } }],
  ]) {
    const other = { ...base, ...changed, objects: [base.objects[0], obj('b', { moved: problem })] };
    assert.equal(inspectionDeltaProblem(base, other), problem);
    publishCommittedInspection(runtime, 'p1', other, { base, changedStableIds: new Set(['b']) });
    assert.equal(changedStableIdsBetween(objectsLineage(base.objects), other.objects), null, problem);
  }
  const whole = { ...base, objects: [obj('a'), obj('b')] };
  publishCommittedInspection(runtime, 'p1', whole, { base, changedStableIds: null });
  const stats = objectDeltaStats().inspections;
  assert.equal(stats.delta, 1);
  assert.deepEqual(stats.fallback, { 'page-epoch': 1, 'page-box': 1, 'batched-page': 1, 'whole-inspection': 1 });
});

test('seam: a page epoch the commit advanced keeps the delta only with the worker\'s topology proof', () => {
  const runtime = { publishPageInspection: (pageId, inspection) => inspection };
  const base = { pageId: 'p1', pageEpoch: 2, width: 600, height: 800, objects: [obj('a'), obj('b')] };
  const next = { ...base, pageEpoch: 3, objects: [base.objects[0], obj('b', { text: 'b X' })] };
  assert.equal(inspectionDeltaProblem(base, next, { pageEpochKept: true }), null);
  assert.equal(inspectionDeltaProblem({ ...base, pageBox: { left: 0, bottom: 0, right: 1, top: 1 } }, next,
    { pageEpochKept: true }), 'page-box', 'the proof covers the epoch only');
  publishCommittedInspection(runtime, 'p1', next, { base, pageEpochKept: true,
    changedStableIds: committedChangedStableIds([{ stableId: 'b' }], [], { pageEpochChanged: false }) });
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(base.objects), next.objects)), ['b']);
  // The worker's later answer from the same base meets the commit's list over it (the scene's chain, U5e1b).
  const answer = [base.objects[0], obj('b', { text: 'b X', fromWorker: true })];
  recordObjectsDelta(answer, base.objects, ['b'], 'worker-delta-order', 'worker');
  assert.deepEqual(ids(changedStableIdsBetween(objectsLineage(next.objects), answer)), ['b']);
  // Without the proof the advanced epoch still rebuilds.
  const unproven = { ...next, objects: [base.objects[0], obj('b', { text: 'b Y' })] };
  publishCommittedInspection(runtime, 'p1', unproven, { base, changedStableIds: new Set(['b']) });
  assert.equal(changedStableIdsBetween(objectsLineage(base.objects), unproven.objects), null);
});

test('source: a deferred text commit keeps its delta across an epoch the worker proved', () => {
  const committer = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js',
    import.meta.url), 'utf8');
  assert.match(committer, /const pageEpochKept = committedPageEpoch === inspectedPageEpoch \|\|\n\s+hasTopologyPreservingReplacementProof\(result, page\.sourceIndex\);/u);
  assert.match(committer, /base: targetInspection,\n\s+pageEpochKept,/u);
  assert.match(committer, /pageEpochChanged: !pageEpochKept,/u);
});

test('worker delta: objects sent anew and those left out are changed; a reorder of the base gives null', () => {
  const base = [obj('a'), obj('b'), obj('c'), obj('d')];
  assert.deepEqual(ids(workerDeltaChangedStableIds([0, obj('b', { moved: true }), 3], base)), ['b', 'c']);
  assert.deepEqual(ids(workerDeltaChangedStableIds([0, 1, 2, 3, obj('e')], base)), ['e']);
  assert.equal(workerDeltaChangedStableIds([1, 0, 2, 3], base), null);
  assert.equal(workerDeltaChangedStableIds([0, 1, 2, 3, { objectId: 'no-id' }], base), null);
});

// ---------------------------------------------------------------------------------------------------------------------
// Source checks (pdf-tools-shell.jsx)

function shellSlice(startMarker, endMarker) {
  const start = shell.indexOf(startMarker);
  assert.ok(start >= 0, `marker ${startMarker}`);
  const end = shell.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `marker ${endMarker}`);
  return shell.slice(start, end);
}

test('source: the scene page records the checked delta and stays a new object per change', () => {
  const body = shellSlice('function sessionInspectionToScenePage(', '\n}\n');
  assert.match(body, /recordSceneObjectsDelta\(objects, current\?\.objects, descriptors, page\.id\)/u);
  assert.match(body, /return \{\n\s+\.\.\.current,/u, 'a new scene page object, never the old one mutated');
});

test('source: Undo patches and multi-object moves publish through the seam with their ids', () => {
  const history = shellSlice('const runDocHistoryAction = useCallback(', 'const runDocHistoryActionRef = useRef(');
  assert.match(history, /publishHistoryPatchInspection\(runtime, pageId, patched, \{\n\s+base: current, result, pageIndex: page\.sourceIndex,/u);
  const move = shellSlice('const moveSelectionItemsAtomically = useCallback(', 'window.__fernworkLastLivePdfTiming');
  assert.match(move, /publishCommittedInspection\(runtime, pageId, inspection, \{\n\s+base: baseInspection,/u);
  assert.doesNotMatch(move, /runtime\.publishPageInspection\?\.\(pageId, inspection\)/u);
});
