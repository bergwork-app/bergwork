// Umbau U5a1: the runtime side of a live PDF edit (model/live-commit-runtime.js) runs without React: generations and
// `isLatestLiveEditCommit`, the confirmed state that lands in the text-object store, the optimistic change and its
// rollback, and the queue order after a refused predecessor.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  beginLiveEditCommit, beginOptimisticUiChange, captureSourceUiState, confirmedHistorySnapshot, enqueueLiveNativeCommit,
  editableDocSnapshot, isLatestLiveEditCommit,
  liveRuntimeSafetyState, rebasedTextStep, rejectOptimisticUiCommit, rememberConfirmedUiState, retainOptimisticTargets,
  releaseOptimisticTargets, rollbackOptimisticUiChange, textObjectStores,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

// The module reads `window` only inside the rejection path (diagnostics, the cancel event) and waits for frames.
const dispatched = [];
globalThis.window ??= globalThis;
window.dispatchEvent = event => { dispatched.push(event); return true; };
globalThis.requestAnimationFrame ??= callback => setTimeout(callback, 0);

let docCounter = 0;
const nextDocId = () => `live-commit-doc-${++docCounter}`;
const runtimeFor = (documentId, extra = {}) => ({
  documentId, ready: true, pendingCommits: new Set(), engine: { state: 'open', revision: 0 }, ...extra,
});
const textDoc = (id, textEdits = {}, layerOrder = {}) => ({
  id, pages: [{ id: 'p1' }], textEdits, imageEdits: {}, objectEdits: {}, layerOrder, historyPast: [], historyFuture: [],
});

test('every commit on a key opens a new generation; only the newest is the latest', () => {
  const runtime = runtimeFor(nextDocId());
  const first = beginLiveEditCommit(runtime, 'text:a');
  const second = beginLiveEditCommit(runtime, 'text:a');
  const other = beginLiveEditCommit(runtime, 'image:b');
  assert.deepEqual([first, second, other], [1, 2, 1]);
  assert.equal(isLatestLiveEditCommit(runtime, 'text:a', first), false);
  assert.equal(isLatestLiveEditCommit(runtime, 'text:a', second), true);
  assert.equal(isLatestLiveEditCommit(runtime, 'image:b', other), true);
  assert.equal(isLatestLiveEditCommit(null, 'text:a', 1), false);
});

test('a confirmed text state lands in the document text-object store and closes its step', () => {
  const docId = nextDocId();
  const runtime = runtimeFor(docId);
  const store = textObjectStores.forDoc(docId);
  store.openStep('a', 1);
  store.openStep('a', 2);
  const value = { text: 'Alpha', fontWeight: '700' };
  rememberConfirmedUiState(runtime, 'text:a', { exists: true, value, layerPlacements: [] }, 1);
  assert.deepEqual(store.confirmed('a'), value);
  assert.notEqual(store.confirmed('a'), value, 'the store keeps a copy');
  assert.equal(store.confirmations('a'), 1);
  assert.equal(store.hasOpenSteps('a'), true, 'the step of generation 2 stays open');
  assert.deepEqual(runtime.confirmedUiStates.get('text:a').value, value);
  // A deleted object confirms "no edit"; an image key never touches the text store.
  rememberConfirmedUiState(runtime, 'text:a', { exists: false, value: null, layerPlacements: [] }, 2);
  assert.equal(store.confirmed('a'), undefined);
  assert.equal(store.hasOpenSteps('a'), false);
  rememberConfirmedUiState(runtime, 'image:b', { exists: true, value: { x: 1 }, layerPlacements: [] });
  assert.equal(store.confirmations('b'), 0);
});

test('a text step whose base predates a confirmation is rebased onto it', () => {
  const docId = nextDocId();
  const runtime = runtimeFor(docId);
  const previous = { text: 'Alpha', x: 10 };
  assert.equal(rebasedTextStep(runtime, 'a', previous, { ...previous, fontWeight: '700' }, 0), null, 'nothing confirmed');
  rememberConfirmedUiState(runtime, 'text:a', { exists: true, value: { text: 'Alpha', x: 13.7 }, layerPlacements: [] }, 1);
  const rebased = rebasedTextStep(runtime, 'a', previous, { ...previous, fontWeight: '700' }, 0);
  assert.equal(rebased.previous.x, 13.7);
  assert.equal(rebased.nextEdit.fontWeight, '700');
  assert.equal(rebasedTextStep(runtime, 'a', previous, { ...previous, fontWeight: '700' }, 1), null, 'base is current');
});

test('rollback restores the captured state, the layer place and the history', () => {
  const docId = nextDocId();
  const runtime = runtimeFor(docId);
  const before = textDoc(docId, { a: { text: 'Alpha' } }, { p1: ['text:x', 'text:a'] });
  const rollback = beginOptimisticUiChange(runtime, before, [{ kind: 'text', id: 'a' }]);
  assert.equal(rollback.targets[0].key, 'text:a');
  assert.equal(rollback.targets[0].generation, 1);
  assert.deepEqual(rollback.targets[0].initialState, captureSourceUiState(before, 'text', 'a'));
  const optimistic = {
    ...before,
    textEdits: { a: { text: 'Beta' } },
    layerOrder: { p1: ['text:a', 'text:x'] },
    historyPast: [{ __historyTransition: { optimisticId: rollback.optimisticId } }],
    editVersion: 1,
  };
  const restored = rollbackOptimisticUiChange(optimistic, {
    ...rollback,
    targets: rollback.targets.map(target => ({ ...target, restore: true, state: target.initialState })),
  });
  assert.deepEqual(restored.textEdits, { a: { text: 'Alpha' } });
  assert.deepEqual(restored.layerOrder, { p1: ['text:x', 'text:a'] });
  assert.deepEqual(restored.historyPast, []);
  assert.equal(restored.editVersion, 0);
});

test('a refused commit restores its target only while it is the latest commit on that key', () => {
  const docId = nextDocId();
  const runtime = runtimeFor(docId);
  let docs = [textDoc(docId, { a: { text: 'Alpha' }, b: { text: 'Bravo' } })];
  const setDocs = updater => { docs = updater(docs); };
  const first = beginOptimisticUiChange(runtime, docs[0], [{ kind: 'text', id: 'a' }, { kind: 'text', id: 'b' }]);
  retainOptimisticTargets(runtime, first);
  docs = [{ ...docs[0], textEdits: { a: { text: 'Alpha 2' }, b: { text: 'Bravo 2' } } }];
  // A newer gesture on b starts while the first commit is still in flight.
  const second = beginOptimisticUiChange(runtime, docs[0], [{ kind: 'text', id: 'b' }]);
  retainOptimisticTargets(runtime, second);
  docs = [{ ...docs[0], textEdits: { a: { text: 'Alpha 2' }, b: { text: 'Bravo 3' } } }];
  dispatched.length = 0;
  const error = Object.assign(new Error('refused'), { code: 'validation' });
  const safety = rejectOptimisticUiCommit(runtime, setDocs, docId, first, error);
  releaseOptimisticTargets(runtime, first);
  assert.equal(safety.exportBlocked, false, 'a known refusal does not block the export');
  assert.deepEqual(docs[0].textEdits, { a: { text: 'Alpha' }, b: { text: 'Bravo 3' } });
  assert.deepEqual(window.__fernworkLastLivePdfRollback.restoredTargets, ['text:a']);
  assert.deepEqual(window.__fernworkLastLivePdfRollback.preservedNewerTargets, ['text:b']);
  assert.equal(dispatched.length, 1, 'dependent gestures are told to cancel');
  assert.equal(runtime.pendingUiCommitCounts.get('text:b'), 1, 'the newer commit on b is still pending');
});

test('an unknown outcome taints the session and blocks export', () => {
  const runtime = runtimeFor(nextDocId());
  let docs = [textDoc(runtime.documentId)];
  const rollback = beginOptimisticUiChange(runtime, docs[0], [{ kind: 'text', id: 'a' }]);
  const safety = rejectOptimisticUiCommit(runtime, updater => { docs = updater(docs); }, runtime.documentId, rollback,
    Object.assign(new Error('lost'), { code: 'transaction-unknown' }));
  assert.equal(safety.exportBlocked, true);
  assert.equal(liveRuntimeSafetyState(runtime).mutationBlocked, true);
});

test('after a refused predecessor a dependent entry is cancelled and an independent one runs', async () => {
  const runtime = runtimeFor(nextDocId());
  const order = [];
  const refused = Object.assign(new Error('font missing'), { code: 'font-unavailable' });
  const first = enqueueLiveNativeCommit(runtime, async () => { order.push('first'); throw refused; });
  const dependent = enqueueLiveNativeCommit(runtime, async () => { order.push('dependent'); return 'dependent'; });
  const independent = enqueueLiveNativeCommit(runtime, async refresh => {
    order.push(`independent:${refresh}`);
    return 'independent';
  }, null, { independent: true });
  await assert.rejects(first, error => error === refused);
  await assert.rejects(dependent, error => {
    assert.equal(error.code, 'queued-predecessor-rejected');
    assert.equal(error.details.predecessorCode, 'font-unavailable');
    return true;
  });
  // The independent entry follows the cancelled dependent one, so it resumes after that rejection, re-reading.
  assert.equal(await independent, 'independent');
  assert.deepEqual(order, ['first', 'independent:true']);
  assert.equal(runtime.nativeCommitTail, null);
  assert.equal(runtime.pendingCommits.size, 0);
});

test('a tainted session stops every queued entry with the predecessor error', async () => {
  const runtime = runtimeFor(nextDocId());
  const failure = Object.assign(new Error('tainted'), { code: 'session-tainted' });
  const first = enqueueLiveNativeCommit(runtime, async () => {
    runtime.exportBlocked = true;
    throw failure;
  });
  const next = enqueueLiveNativeCommit(runtime, async () => 'never', null, { independent: true });
  await assert.rejects(first, error => error === failure);
  await assert.rejects(next, error => error === failure);
});

test('queued entries run in order and the queue empties after the last one', async () => {
  const runtime = runtimeFor(nextDocId());
  const order = [];
  const runs = [1, 2, 3].map(n => enqueueLiveNativeCommit(runtime, async refresh => {
    order.push([n, refresh]);
    return n;
  }));
  assert.deepEqual(await Promise.all(runs), [1, 2, 3]);
  assert.deepEqual(order, [[1, false], [2, true], [3, true]]);
  assert.equal(runtime.nativeCommitTail, null);
});

// A20 (27.11., review U2c-b2 F3): a typing handed over while Underline was applied took Underline's prediction as its
// history snapshot. Undo restores what PDFium confirmed for that prediction, so the next typing starts from the frame
// PDFium has and not from the frame's old place (+3.8 pt).
test('confirmedHistorySnapshot: Undo and Redo restore the confirmed state of a prediction, the history stays', () => {
  const docId = nextDocId();
  const key = 'p1:txt:native:7';
  const store = textObjectStores.forDoc(docId);
  const prediction = { sourceId: key, pageId: 'p1', text: 'Diese Liste', y: 120, richTextDocument: { underline: true } };
  const confirmed = { ...prediction, y: 116.2, textFrame: true, liveStableId: 'frame-7', liveCommitted: { text: 'Diese Liste' } };
  const other = { sourceId: 'p1:txt:native:8', text: 'Other', y: 300 };
  const snapshot = { textEdits: { [key]: structuredClone(prediction), [other.sourceId]: other },
    __historyTransition: { kernelBacked: true, optimisticId: 'optimistic-typing' } };

  assert.equal(confirmedHistorySnapshot(docId, snapshot), snapshot, 'nothing confirmed yet: the snapshot as it is');
  assert.equal(store.rememberConfirmedPrediction(key, prediction, { ...prediction }), false, 'an exact prediction is not kept');
  assert.equal(store.rememberConfirmedPrediction(key, prediction, confirmed), true);

  const restored = confirmedHistorySnapshot(docId, snapshot);
  assert.notEqual(restored, snapshot);
  assert.deepEqual(restored.textEdits[key], confirmed, 'the prediction comes back as what PDFium confirmed');
  assert.notEqual(restored.textEdits[key], confirmed, 'a copy, not the store\'s value');
  assert.equal(restored.textEdits[other.sourceId], other, 'other text edits stay identical');
  assert.deepEqual(restored.__historyTransition, snapshot.__historyTransition, 'the history tag stays');
  assert.deepEqual(snapshot.textEdits[key], prediction, 'the history snapshot itself is not changed');

  const edited = { textEdits: { [key]: { ...prediction, text: 'Diese Liste F1' } } };
  assert.equal(confirmedHistorySnapshot(docId, edited), edited, 'a state that is not the prediction stays');
  assert.equal(confirmedHistorySnapshot(nextDocId(), snapshot), snapshot, 'another document knows nothing of it');
});

test('rememberConfirmedPrediction keeps the newest few per key, a repeated prediction takes the newest answer', () => {
  const store = textObjectStores.forDoc(nextDocId());
  const key = 'p1:txt:native:9';
  for (let index = 0; index < 6; index += 1) {
    store.rememberConfirmedPrediction(key, { text: `t${index}`, y: 10 }, { text: `t${index}`, y: 12, textFrame: true });
  }
  assert.equal(store.confirmedForPrediction(key, { text: 't0', y: 10 }), undefined, 'the oldest ones are gone');
  assert.deepEqual(store.confirmedForPrediction(key, { text: 't5', y: 10 }), { text: 't5', y: 12, textFrame: true });
  store.rememberConfirmedPrediction(key, { text: 't5', y: 10 }, { text: 't5', y: 14, textFrame: true });
  assert.equal(store.confirmedForPrediction(key, { text: 't5', y: 10 }).y, 14);
  assert.equal(store.confirmedForPrediction('p1:txt:native:10', { text: 't5', y: 10 }), undefined, 'per key');
});

test('history copies a dense page order without serializing its immutable strings again', t => {
  const keys = Array.from({ length: 4096 }, (_, index) => 'object:p1:o' + index);
  const layerOrder = { p1: keys, p2: ['text:label'] };
  const clone = t.mock.method(globalThis, 'structuredClone');
  const snapshot = editableDocSnapshot({ layerOrder });
  assert.deepEqual(snapshot.layerOrder, layerOrder);
  assert.notEqual(snapshot.layerOrder, layerOrder);
  assert.notEqual(snapshot.layerOrder.p1, keys);
  assert.equal(clone.mock.calls.some(call => call.arguments[0] === layerOrder || call.arguments[0] === keys), false);
  keys.pop();
  snapshot.layerOrder.p2.push('text:new');
  assert.equal(snapshot.layerOrder.p1.length, 4096);
  assert.deepEqual(layerOrder.p2, ['text:label']);
  const legacy = { p3: [{ key: 'text:a' }] };
  const restored = editableDocSnapshot({ layerOrder: legacy });
  assert.deepEqual(restored.layerOrder, legacy);
  assert.notEqual(restored.layerOrder.p3[0], legacy.p3[0]);
});

test('a change asked for before an Undo landed builds on what the Undo left in the file', () => {
  const runtime = runtimeFor(nextDocId()), store = textObjectStores.forDoc(runtime.documentId);
  const before = { text: 'Zeile neu', currentText: 'Zeile neu', originalText: 'Zeile', targetSourceW: 55 };
  store.confirm('a', before, 1);
  const seen = store.confirmations('a');
  const next = { ...before, text: 'Anders', currentText: 'Anders' };
  assert.equal(rebasedTextStep(runtime, 'a', before, next, seen), null, 'nothing came in between');
  store.tookBack('a', { ...before, text: 'Zeile', currentText: 'Zeile', targetSourceW: 30 });
  const rebased = rebasedTextStep(runtime, 'a', before, next, seen);
  assert.deepEqual([rebased.previous.currentText, rebased.nextEdit.currentText, rebased.nextEdit.targetSourceW], ['Zeile', 'Anders', 30]);
  assert.equal(rebasedTextStep(runtime, 'a', before, next, store.confirmations('a')), null, 'asked for after it');
  // The change itself begins on a document without an edit of the line: that says nothing about the file.
  beginOptimisticUiChange(runtime, textDoc(runtime.documentId), [{ kind: 'text', id: 'a' }]);
  assert.equal(rebasedTextStep(runtime, 'a', before, next, seen)?.previous.currentText, 'Zeile');
  store.confirm('a', next, 2);
  assert.equal(store.inFile('a').currentText, 'Anders', 'the next confirmation counts again');
});
