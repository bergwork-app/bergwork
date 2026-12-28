// PDF-D1: from the second time on a text frame is resized through the coalescer. Made narrower it is shown at the height it will
// have from the moment the grip is let go, and the worker is asked with the height of the grip.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCoalescedSourceTransform } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-coalescer.js';
import { GestureKind } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

globalThis.window ??= globalThis;
window.dispatchEvent ??= () => true;
window.cancelAnimationFrame ??= () => {};
globalThis.requestAnimationFrame ??= callback => setTimeout(callback, 0);
// A browser that measures half an em per letter.
globalThis.document ??= { createElement: () => ({ getContext: () => ({
  measureText(text) { return { width: text.length * Number(/([\d.]+)px/u.exec(this.font)[1]) / 2 }; },
}) }) };

const ID = 'p1:txt:7';
const frame = (w, h, extra = {}) => ({ x: 60, y: 90, w, h, inlineSize: w, blockSize: h, targetSourceX: 60, targetSourceY: 90, targetSourceW: w, targetSourceH: h,
  pageId: 'p1', fontSize: 10, textFrame: true, textBlock: true, currentText: 'High school diploma or equivalent', ...extra });

async function pull(from, to) {
  const docId = `grow-${from.w}-${to.w}-${to.h}`;
  let doc = { id: docId, pages: [{ id: 'p1', width: 500, height: 400, rotation: 0 }], textEdits: { [ID]: from }, imageEdits: {}, objectEdits: {},
    layerOrder: {}, historyPast: [], historyFuture: [] };
  const shown = [], commits = [], failures = [];
  const runtime = { documentId: docId, ready: true, kernel: {}, pendingCommits: new Set(), engine: { state: 'open', revision: 0 }, persistUiBaseline: async () => true };
  const queue = createCoalescedSourceTransform({
    livePdfRuntimeRef: { current: runtime }, workspaceSnapshotRef: { current: { get docs() { return [doc]; } } }, activeDoc: doc,
    commitLiveSourceEdit: async (_kind, _id, previous, next, options) => { commits.push({ previous, next, options }); return true; },
    updateDoc: (_id, updater) => { doc = updater(doc); shown.push(doc.textEdits[ID]); return true; },
    setDocs: () => {}, canonicalAtomicTargetId: (kind, id) => `${kind}:${id}`, reportLivePdfEditFailure: (_runtime, error) => failures.push(error),
    applySourceUiEdit: (current, _kind, id, value) => ({ ...current, textEdits: { ...current.textEdits, [id]: value } }),
    textMarkupRunForEdit: () => null, textMarkupIdsOnRun: () => [], textMarkupFollowPlan: () => null, withTextMarkupPlan: current => current,
  });
  assert.equal(await queue('text', ID, to, { commitGesture: true, gestureKind: GestureKind.RESIZE, gestureReason: 'text-resize', previousForCommit: from }), true);
  assert.deepEqual(failures, []);
  assert.equal(commits.length, 1);
  return { shown, asked: commits[0].next, projected: commits[0].options.projectedState.value };
}
const high = value => [value.h, value.blockSize, value.targetSourceH].map(size => Math.round(size * 100) / 100);

test('made narrower the frame is shown grown at once and the worker gets the height of the grip', async () => {
  const { shown, asked, projected } = await pull(frame(240, 14), frame(80, 14));
  for (const value of shown) assert.deepEqual(high(value), [37.5, 37.5, 37.5]);
  assert.deepEqual(high(projected), [37.5, 37.5, 37.5]);
  assert.deepEqual(high(asked), [14, 14, 14]);
  assert.deepEqual([asked.w, asked.inlineSize, asked.targetSourceW], [80, 80, 80]);
});

test('made wider or only lower it is shown as it was pulled', async () => {
  for (const to of [frame(300, 14), frame(240, 9)]) {
    const { shown, asked } = await pull(frame(240, 14), to);
    assert.deepEqual(high(shown.at(-1)), [to.h, to.h, to.h]);
    assert.deepEqual(high(asked), [to.h, to.h, to.h]);
  }
});
