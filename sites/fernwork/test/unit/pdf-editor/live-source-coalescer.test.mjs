// Umbau U5a4: the 75 ms coalescer of live source transforms runs outside React (model/live-source-coalescer.js): which
// steps may join, two steps of one gesture inside the idle window become one native commit with both steps, the predicted
// state is published at once and at the flush, a step that may not join flushes what is waiting, and a later step after
// the flush opens a new commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canCoalesceLiveSourceTransform, createCoalescedSourceTransform, LIVE_OBJECT_EDIT_IDLE_MS,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-coalescer.js';
import { seedConfirmedUiStateForDraft } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';
import { GestureKind } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

globalThis.window ??= globalThis;
window.dispatchEvent ??= () => true;
globalThis.requestAnimationFrame ??= callback => setTimeout(callback, 0);

const SOURCE_ID = 'p1:object:7';
const at = (x, y) => ({ x, y, w: 40, h: 12, pageId: 'p1', targetSourceX: x, targetSourceY: y, targetSourceW: 40, targetSourceH: 12 });
const move = { commitGesture: true, gestureKind: GestureKind.MOVE };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let docCounter = 0;
function harness() {
  const docId = `coalescer-doc-${++docCounter}`;
  let doc = {
    id: docId, pages: [{ id: 'p1' }], textEdits: {}, imageEdits: {}, objectEdits: { [SOURCE_ID]: at(100, 88) },
    layerOrder: {}, historyPast: [], historyFuture: [],
  };
  const runtime = {
    documentId: docId, ready: true, kernel: {}, pendingCommits: new Set(), engine: { state: 'open', revision: 0 },
    persistUiBaseline: async () => true,
  };
  const failures = [];
  const commits = [];
  const published = [];
  const queue = createCoalescedSourceTransform({
    livePdfRuntimeRef: { current: runtime },
    workspaceSnapshotRef: { current: { get docs() { return [doc]; } } },
    activeDoc: doc,
    commitLiveSourceEdit: async (kind, sourceId, previous, next, options) => {
      commits.push({ kind, sourceId, previous, next, options });
      return true;
    },
    updateDoc: (id, updater, options) => {
      assert.equal(id, docId);
      doc = updater(doc);
      published.push({ edit: doc.objectEdits[SOURCE_ID], options });
      return true;
    },
    setDocs: () => {},
    canonicalAtomicTargetId: (kind, sourceId) => `${kind}:${sourceId}`,
    reportLivePdfEditFailure: (_runtime, error) => { failures.push(error); },
    applySourceUiEdit: (current, kind, sourceId, value) => ({
      ...current, objectEdits: { ...current.objectEdits, [sourceId]: value },
    }),
    textMarkupRunForEdit: () => null,
    textMarkupIdsOnRun: () => [],
    textMarkupFollowPlan: () => null,
    withTextMarkupPlan: current => current,
  });
  return { runtime, queue, commits, published, failures, doc: () => doc };
}

test('which steps may join a waiting gesture', () => {
  assert.equal(LIVE_OBJECT_EDIT_IDLE_MS, 75);
  const base = { pageId: 'p1' };
  for (const gestureKind of ['move', 'resize', 'rotate']) {
    assert.equal(canCoalesceLiveSourceTransform('object', base, { pageId: 'p1' }, { commitGesture: true, gestureKind }), true, gestureKind);
  }
  assert.equal(canCoalesceLiveSourceTransform('object', base, base, { commitGesture: true, gestureKind: 'style' }), false);
  assert.equal(canCoalesceLiveSourceTransform('annotation', base, base, move), false);
  assert.equal(canCoalesceLiveSourceTransform('object', base, base, { gestureKind: 'move' }), false, 'a draft never joins');
  assert.equal(canCoalesceLiveSourceTransform('object', base, base, { ...move, uiOnly: true }), false);
  // The first resize of a text line promotes it to a frame with exact font provenance; later resizes of the frame join.
  assert.equal(canCoalesceLiveSourceTransform('text', base, base, { commitGesture: true, gestureKind: 'resize' }), false);
  assert.equal(canCoalesceLiveSourceTransform('text', { ...base, textFrame: true }, base, { commitGesture: true, gestureKind: 'resize' }), true);
  assert.equal(canCoalesceLiveSourceTransform('object', base, { pageId: 'p1', deleted: true }, move), false);
  assert.equal(canCoalesceLiveSourceTransform('object', base, { pageId: 'p2' }, move), false, 'a step to another page');
});

test('two steps inside the idle window become one native commit with both steps', async () => {
  const h = harness();
  const first = h.queue('object', SOURCE_ID, at(110, 88), move);
  assert.equal(h.commits.length, 0, 'the commit waits for the idle window');
  assert.deepEqual([h.published.length, h.published[0].edit.x], [1, 110], 'the predicted state is published at once');
  assert.equal(h.published[0].options.kernelBacked, true);
  await sleep(LIVE_OBJECT_EDIT_IDLE_MS / 3);
  const second = h.queue('object', SOURCE_ID, at(125, 90), move);
  assert.equal(second, first, 'the second step joins the waiting commit');
  assert.equal(h.runtime.pendingObjectEdits.size, 1);
  assert.equal(h.commits.length, 0);
  assert.equal(await first, true);
  assert.equal(h.commits.length, 1);
  const [commit] = h.commits;
  assert.equal(commit.previous.x, 100, 'the commit starts from the state before the gesture');
  assert.deepEqual([commit.next.x, commit.next.y], [125, 90]);
  assert.deepEqual(commit.options.coalescedTransformSteps.map(step => step.next.x), [110, 125]);
  assert.equal(commit.options.rebaseCoalescedTransform, false);
  assert.equal(commit.options.projectedState.value.x, 125);
  assert.equal(h.runtime.pendingObjectEdits.size, 0, 'the entry leaves the waiting list when it flushes');
  assert.equal(h.doc().objectEdits[SOURCE_ID].x, 125);
  assert.deepEqual(h.failures, []);
});

test('a step that may not join flushes the waiting gesture at once; a later step opens a new commit', async () => {
  const h = harness();
  const waiting = h.queue('object', SOURCE_ID, at(110, 88), move);
  const refused = h.queue('object', SOURCE_ID, { ...at(110, 88), opacity: 0.5 }, { commitGesture: true, gestureKind: 'style' });
  assert.equal(refused, null, 'the caller commits this step itself');
  assert.equal(h.runtime.pendingObjectEdits.size, 0, 'the waiting move was flushed without waiting for the window');
  assert.equal(await waiting, true);
  assert.equal(h.commits.length, 1);
  const later = h.queue('object', SOURCE_ID, at(140, 88), move);
  assert.notEqual(later, waiting);
  assert.equal(await later, true);
  assert.equal(h.commits.length, 2);
  assert.deepEqual(h.commits[1].options.coalescedTransformSteps.map(step => step.next.x), [140]);
  assert.deepEqual(h.failures, []);
});

test('a gesture keeps the pre-edit document for recovery unless it must roll back a draft', async () => {
  for (const draft of [false, true]) {
    const h = harness();
    const before = h.doc();
    before.layerOrder.p1 = ['object:' + SOURCE_ID, 'text:label'];
    if (draft) {
      seedConfirmedUiStateForDraft(h.runtime, before, 'object', SOURCE_ID);
      before.objectEdits = { [SOURCE_ID]: at(104, 88) };
    }
    let baseline;
    h.runtime.persistUiBaseline = async doc => { baseline = doc; return true; };
    await h.queue('object', SOURCE_ID, at(115, 88), move);
    assert.equal(baseline.objectEdits[SOURCE_ID].x, 100, 'a draft is never persisted as the baseline');
    assert.deepEqual(baseline.layerOrder, before.layerOrder);
    assert.equal(baseline === before, !draft, 'preserve the durable document identity only without a draft');
    assert.equal(h.doc().objectEdits[SOURCE_ID].x, 115);
  }
});

test('a completed native drop leaves the coalescer before the next press', async () => {
  const h = harness();
  const drop = { ...move, gestureReason: 'native-object-drop' };
  const first = h.queue('object', SOURCE_ID, at(110, 88), drop);
  await Promise.resolve(); // A second pointer press is a new browser event.
  const waiting = h.runtime.pendingObjectEdits.size;
  const second = h.queue('object', SOURCE_ID, at(125, 88), drop);
  await Promise.all([first, second]);
  assert.equal(waiting, 0, 'the first release did not start an idle timer');
  assert.notEqual(first, second);
  assert.deepEqual(h.commits.map(c => [c.previous.x, c.next.x]), [[100, 110], [110, 125]]);
  assert.deepEqual(h.failures, []);
});

test('a synchronous drop, drop and nudge share one native transaction and one Undo step', async () => {
  const h = harness();
  const drop = { ...move, gestureReason: 'native-object-drop' };
  const first = h.queue('object', SOURCE_ID, at(110, 88), drop);
  const second = h.queue('object', SOURCE_ID, at(125, 88), drop);
  const nudge = h.queue('object', SOURCE_ID, at(126, 88), move);
  await Promise.all([first, second, nudge]);
  assert.equal(first, second);
  assert.equal(second, nudge);
  assert.equal(h.commits.length, 1);
  assert.deepEqual(h.commits[0].options.coalescedTransformSteps.map(step => step.next.x), [110, 125, 126]);
  assert.deepEqual(h.failures, []);
});

test('a drag right after a thicker outline: that edit has no place of its own, the drag starts from where it was pressed', async () => {
  const h = harness();
  h.doc().objectEdits[SOURCE_ID] = { pageId: 'p1', strokeWidth: 3 };
  const pressed = { ...at(100, 88), strokeWidth: 3 };
  assert.equal(await h.queue('object', SOURCE_ID, { ...pressed, ...at(190, 88) }, { ...move, previousForCommit: pressed }), true);
  const { next } = h.commits[0];
  assert.deepEqual([next.x, next.y, next.targetSourceX, next.targetSourceY, next.strokeWidth], [190, 88, 190, 88, 3]);
});

// nudge-right-after-drag-lost: an arrow key within 75 ms of a drop joined the drop's commit, so one Undo took both back.
const hand = (gestureReason, gestureKind = GestureKind.MOVE) => ({ ...move, gestureKind, gestureReason });
const key = { ...move, gestureReason: 'coalesced-move' };
for (const [name, first, second, commits] of [
  ['a drop, then an arrow key', hand('image-drop'), key, 2],
  ['an arrow key, then a drop', key, hand('image-drop'), 2],
  ['two drops', hand('text-drop'), hand('text-drop'), 2],
  ['a resize, then an arrow key', hand('image-resize', GestureKind.RESIZE), key, 2],
  ['a turn, then an arrow key', hand('image-rotate-handle', GestureKind.ROTATE), key, 2],
  ['two arrow keys of a burst', key, key, 1],
]) {
  test(`${name}: ${commits === 1 ? 'one Undo step' : 'two Undo steps, the second builds on the first'}`, async () => {
    for (const busy of [false, true]) {
      const h = harness();
      let release = () => {};
      // An earlier commit still runs: the steps wait in the queue behind it.
      if (busy) {
        const tail = new Promise(resolve => { release = resolve; });
        h.runtime.nativeCommitTail = tail;
        tail.then(() => { if (h.runtime.nativeCommitTail === tail) h.runtime.nativeCommitTail = null; });
      }
      const one = h.queue('object', SOURCE_ID, at(110, 88), first);
      await sleep(5);
      const two = h.queue('object', SOURCE_ID, at(111, 88), second);
      release(true);
      assert.deepEqual(await Promise.all([one, two]), [true, true]);
      assert.deepEqual(h.commits.map(c => [c.previous.x, c.next.x]), commits === 1 ? [[100, 111]] : [[100, 110], [110, 111]]);
      assert.equal(h.doc().objectEdits[SOURCE_ID].x, 111);
      assert.deepEqual(h.failures, []);
    }
  });
}
