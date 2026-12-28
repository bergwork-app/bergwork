// Umbau U5a3: the commit of a live source edit runs outside React (model/live-source-committer.js) against a
// stand-in kernel: success with the confirmed state and the page published through the seam, refusal, a successor
// that already owns the newest generation, the gesture double, and the whole re-inspection publishing through the
// seam. The seam (model/committed-inspection.js) and both document reducers are checked on their own too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandType } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import {
  createLiveSourceCommitter, docsWithConfirmedSourceEdit, docsWithFinalizedHistory, publishSourcePageAfterCrossPageMove,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js';
import {
  committedChangedStableIds, publishCommittedInspection,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js';
import { GestureKind, topLeftEditToPdfBounds } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';
import { beginLiveEditCommit } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

globalThis.window ??= globalThis;
globalThis.requestAnimationFrame ??= callback => setTimeout(callback, 0);

const PAGE = Object.freeze({ id: 'p1', sourceIndex: 0, width: 600, height: 800, rotation: 0, viewBox: [0, 0, 600, 800] });
const SOURCE_ID = 'p1:object:7';
const KEY = `object:${SOURCE_ID}`;
const box = { x: 100, y: 88, w: 40, h: 12 };
const before = {
  ...box, sourceX: box.x, sourceY: box.y, sourceW: box.w, sourceH: box.h, pageId: 'p1', liveStableId: 's1',
  liveCommitted: { ...box },
};
const moved = { ...before, x: 150, sourceX: 150, targetSourceX: 150, targetSourceY: 88, targetSourceW: 40, targetSourceH: 12 };
const pathObject = (extra = {}) => ({
  stableId: 's1', typeName: 'path', objectIndex: 3, objectId: 'o3',
  matrix: { a: 1, b: 0, c: 0, d: 1, e: 100, f: 700 },
  bounds: topLeftEditToPdfBounds(PAGE, { targetSourceX: box.x, targetSourceY: box.y, targetSourceW: box.w, targetSourceH: box.h }),
  ...extra,
});
const docOf = objectEdits => ({ id: 'doc', pages: [PAGE], textEdits: {}, imageEdits: {}, objectEdits, historyPast: [], historyFuture: [] });

function harness({ object = pathObject(), execute } = {}) {
  const published = [];
  const counts = [];
  let docs = [docOf({ [SOURCE_ID]: { ...moved } })];
  const inspection = { pageId: 'p1', pageEpoch: 0, revision: 1, objects: [object] };
  const runtime = {
    documentId: 'doc', ready: true, engine: { state: 'open', revision: 1 },
    gestureCommits: new Map(), pendingCommits: new Set(), confirmedUiStates: new Map(),
    stableBySemanticSourceId: new Map(), pageInspections: new Map([['p1', inspection]]), pageHitInspections: new Map(),
    publishPageInspection: (pageId, next) => { published.push({ pageId, next }); return next; },
    publishInspectionVersion: () => published.push({ version: true }),
    ensurePageInspection: async (page, _index, options = {}) => {
      const fresh = { ...inspection, pageEpoch: 1, objects: [{ ...object, matrix: { ...object.matrix, e: 150 } }] };
      return (options.publish || runtime.publishPageInspection)(page.id, fresh);
    },
    kernel: {
      registerResource: async () => {},
      execute: execute || (async ({ commands, finalizeUiTransition, uiTransition }) => {
        const result = {
          transactionId: 't1', committedRevision: 2, pageEpochs: { p1: 0 },
          effects: [{
            stableId: 's1', action: commands[0].type, afterMatrix: commands[0].payload.matrix,
            afterBinding: { pageId: 'p1', page: { pageId: 'p1' }, descriptor: { ...object, matrix: { ...object.matrix, e: 150 } } },
          }],
        };
        finalizeUiTransition(result, uiTransition);
        return result;
      }),
    },
  };
  const committer = createLiveSourceCommitter({
    livePdfRuntimeRef: { current: runtime }, activeDoc: docs[0], bindSemanticTextTarget: async () => null,
    setDocs: updater => { docs = updater(docs); },
    setLiveCommitCount: updater => { counts.push(updater(counts.at(-1) || 0)); },
    checkpointToPdfSnapshotResource: async () => ({ hash: 'a'.repeat(64) }),
    imageDataUrlToRgbaResource: async () => { throw new Error('no image here'); },
    paragraphLineDeletionCommands: async () => [], textMarkupChangeCommands: async () => [],
    textMarkupTransitionChanges: () => [], rememberCommittedTextMarkup: () => {},
    deriveEditGeometryFromDescriptor: () => null, lineGlyphBoxForInspection: () => null,
    primitivesFromDescriptor: () => ({}),
  });
  const uiTransition = { before: { objectEdits: { [SOURCE_ID]: before } }, after: { objectEdits: { [SOURCE_ID]: moved } } };
  const commit = (options = {}) => committer('object', SOURCE_ID, before, moved, {
    gestureKind: GestureKind.MOVE, uiTransition, ...options,
  });
  const stopReinspection = () => runtime.deferredPageInspectionTasks?.get('p1')?.finish?.();
  return { runtime, commit, published, counts, docs: () => docs, stopReinspection };
}

test('success: one transform, the confirmed state in the document, the patched page through the seam', async () => {
  const h = harness();
  assert.equal(await h.commit(), true);
  h.stopReinspection();
  const edit = h.docs()[0].objectEdits[SOURCE_ID];
  assert.equal(edit.liveStableId, 's1');
  assert.equal(edit.liveCommitted.x, 150);
  assert.deepEqual(h.published.map(entry => entry.pageId), ['p1']);
  const patched = h.published[0].next.objects.find(object => object.stableId === 's1');
  assert.deepEqual(patched.matrix, [1, 0, 0, 1, 150, 700], 'the patched inspection carries the committed matrix');
  assert.deepEqual(h.counts, [1, 0], 'the commit count goes up and back');
  assert.equal(h.runtime.gestureCommits.size, 0);
  assert.equal(h.runtime.confirmedUiStates.get(KEY).value.liveCommitted.x, 150);
});

test('the gesture double is registered synchronously and answered with the running commit', async () => {
  let executions = 0;
  let release;
  const h = harness({
    execute: ({ commands, finalizeUiTransition, uiTransition }) => {
      executions += 1;
      return new Promise(resolve => { release = () => {
        const result = { transactionId: 't', committedRevision: 2, pageEpochs: { p1: 0 }, effects: [{
          stableId: 's1', action: commands[0].type,
          afterBinding: { pageId: 'p1', page: { pageId: 'p1' }, descriptor: pathObject() },
        }] };
        finalizeUiTransition(result, uiTransition);
        resolve(result);
      }; });
    },
  });
  const first = h.commit();
  // No await between the call and the registration: the plain move builds its commands synchronously.
  assert.equal(h.runtime.gestureCommits.has(KEY), true);
  const second = h.commit();
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(executions, 1);
  h.stopReinspection();
});

test('refusal: the commit rejects with the kernel error and leaves no pending entry', async () => {
  const refused = Object.assign(new Error('refused'), { code: 'transaction-rejected' });
  const h = harness({ execute: async () => { throw refused; } });
  await assert.rejects(h.commit(), error => error === refused);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(h.runtime.pendingCommits.size, 0);
  assert.equal(h.runtime.gestureCommits.size, 0);
  assert.deepEqual(h.counts, [1, 0]);
  assert.equal(h.published.length, 0);
});

test('a successor that owns the newest generation keeps its geometry and takes the binding', async () => {
  const h = harness({
    execute: async ({ commands, finalizeUiTransition, uiTransition }) => {
      beginLiveEditCommit(h.runtime, KEY);
      const result = { transactionId: 't', committedRevision: 2, pageEpochs: { p1: 0 }, effects: [{
        stableId: 's1', action: commands[0].type,
        afterBinding: { pageId: 'p1', page: { pageId: 'p1' }, descriptor: pathObject({ objectId: 'o9' }) },
      }] };
      finalizeUiTransition(result, uiTransition);
      return result;
    },
  });
  const successor = { ...moved, x: 200, sourceX: 200 };
  const committing = h.commit();
  h.docs()[0].objectEdits[SOURCE_ID] = successor;
  assert.equal(await committing, true);
  h.stopReinspection();
  const edit = h.docs()[0].objectEdits[SOURCE_ID];
  assert.equal(edit.x, 200, 'the successor geometry stays');
  assert.equal(edit.liveStableId, 's1');
});

test('a nested object re-inspects the page at once and publishes it through the seam', async () => {
  const h = harness({ object: pathObject({ nested: true, formPath: [1] }) });
  assert.equal(await h.commit(), true);
  assert.deepEqual(h.published.map(entry => entry.next.pageEpoch), [1], 'only the whole re-inspection is published');
  assert.equal(h.runtime.deferredPageInspectionTasks?.has('p1') ?? false, false, 'no deferred re-inspection');
});

// Note moved-line-leftover-after-the-way-back: a line moved onto another page left its line on the page it came from
// (only the target page was inspected again), drawn there as a text object without ink.
test('a move onto another page publishes the page it left without the object and its line, and inspects it again', () => {
  const published = [];
  const inspections = [];
  const line = (stableId, text) => ({ stableId, text, members: [{ stableId }] });
  const base = {
    pageId: 'p2', pageEpoch: 4, revision: 5,
    objects: [{ stableId: 's1', typeName: 'text', objectIndex: 0 }, { stableId: 's2', typeName: 'text', objectIndex: 1 }],
    textLines: [line('s1', 'Carry this line over.'), line('s2', 'Second page.')],
  };
  const runtime = {
    engine: { revision: 6 },
    pageInspections: new Map([['p2', base]]),
    publishPageInspection: (pageId, next) => { published.push({ pageId, next }); return next; },
    ensurePageInspection: async page => { inspections.push(page.id); return null; },
  };
  const result = {
    pageEpochs: { p1: 3, p2: 5 },
    effects: [
      { stableId: 's1', action: CommandType.OBJECT_DELETE },
      { stableId: 's1', action: 'object.insert', afterBinding: {
        pageId: 'p1', page: { pageId: 'p1' }, descriptor: { stableId: 's1', typeName: 'text', objectIndex: 2 } } },
    ],
  };
  const sourcePage = { id: 'p2', sourceIndex: 1 };
  const out = publishSourcePageAfterCrossPageMove(runtime, sourcePage, 's1', result);
  assert.deepEqual(published.map(entry => entry.pageId), ['p2']);
  assert.equal(out, published[0].next);
  assert.deepEqual(out.objects.map(object => object.stableId), ['s2'], 'the moved object left the page');
  assert.deepEqual(out.textLines.map(entry => entry.stableId), ['s2'], 'and its line with it');
  assert.equal(out.pageEpoch, 4, 'the rest of the page stays as inspected');
  assert.equal(runtime.deferredPageInspectionTasks.has('p2'), true, 'the whole inspection is scheduled');
  runtime.deferredPageInspectionTasks.get('p2').finish();

  // A hit inspection is not patched; the whole inspection is still scheduled.
  published.length = 0;
  runtime.pageInspections.set('p2', { ...base, hitInspection: true });
  assert.equal(publishSourcePageAfterCrossPageMove(runtime, sourcePage, 's1', result), null);
  assert.deepEqual(published, []);
  assert.equal(runtime.deferredPageInspectionTasks.has('p2'), true);
  runtime.deferredPageInspectionTasks.get('p2').finish();
});

test('the seam: a hit inspection fills the hit cache, any other goes to publishPageInspection', () => {
  const calls = [];
  const runtime = {
    pageHitInspections: new Map(),
    publishInspectionVersion: () => calls.push('version'),
    publishPageInspection: (pageId, inspection) => { calls.push(['page', pageId]); return { ...inspection, merged: true }; },
  };
  const hit = { hitInspection: true, objects: [], revision: 3 };
  assert.equal(publishCommittedInspection(runtime, 'p1', hit, { base: null, changedStableIds: new Set(['s1']) }), hit);
  assert.equal(runtime.pageHitInspections.get('p1'), hit);
  assert.deepEqual(calls, ['version']);
  const published = publishCommittedInspection(runtime, 'p1', { objects: [] }, { base: hit, changedStableIds: null });
  assert.equal(published.merged, true, 'returns what was published');
  assert.deepEqual(calls, ['version', ['page', 'p1']]);
});

test('changed stable ids: every effect and the deleted paragraph lines; null after a new page epoch', () => {
  const effects = [{ stableId: 's1' }, { stableId: 'underline-2' }, { action: 'x' }, { stableId: 's1' }];
  assert.deepEqual([...committedChangedStableIds(effects, new Set(['line-3', 'line-4']))].sort(),
    ['line-3', 'line-4', 's1', 'underline-2']);
  assert.deepEqual([...committedChangedStableIds([], [])], []);
  assert.equal(committedChangedStableIds(effects, [], { pageEpochChanged: true }), null);
});

test('reducers: history closed on the document only; a confirmed edit replaces the latest, not a newer one', () => {
  const optimisticId = 'optimistic-1';
  const historyDocs = [
    { ...docOf({}), historyPast: [{ __historyTransition: { optimisticId } }, { __historyTransition: { optimisticId: 'x' } }] },
    { id: 'other', historyPast: [{ __historyTransition: { optimisticId } }] },
  ];
  const rollbackContext = { optimisticId, draftTransitions: [{ optimisticId: 'draft' }] };
  const finalized = docsWithFinalizedHistory(historyDocs, 'doc', rollbackContext);
  assert.equal(finalized[1], historyDocs[1], 'other documents stay identical');
  assert.equal(finalized[0].historyPast.length, 1);

  const runtime = { editCommitGenerations: new Map([[KEY, 1]]) };
  const committedState = { exists: true, value: { ...moved, liveStableId: 's1', objectId: 'o3', liveCommitted: { x: 150 } } };
  const base = [docOf({ [SOURCE_ID]: { ...moved, x: 149 } })];
  const context = {
    runtime, docId: 'doc', kind: 'object', sourceId: SOURCE_ID, pageId: 'p1', gestureKey: KEY, commitGeneration: 1,
    selectionType: 'nativeObject', committedState, rollbackContext: null, projectedState: null,
  };
  assert.equal(docsWithConfirmedSourceEdit(base, context)[0].objectEdits[SOURCE_ID].x, 150);
  runtime.editCommitGenerations.set(KEY, 2);
  const kept = docsWithConfirmedSourceEdit(base, context)[0].objectEdits[SOURCE_ID];
  assert.equal(kept.x, 149, 'a newer generation keeps its geometry');
  assert.equal(kept.objectId, 'o3');
  assert.equal(docsWithConfirmedSourceEdit([docOf({})], context)[0].objectEdits[SOURCE_ID], undefined,
    'no edit, nothing to confirm');
});

test('the confirmed state is written in commands the engine accepts: one OBJECT_TRANSFORM', async () => {
  let sent;
  const h = harness({
    execute: async ({ commands, finalizeUiTransition, uiTransition }) => {
      sent = commands.map(command => command.type);
      const result = { transactionId: 't', committedRevision: 2, pageEpochs: { p1: 0 }, effects: [{
        stableId: 's1', action: commands[0].type,
        afterBinding: { pageId: 'p1', page: { pageId: 'p1' }, descriptor: pathObject() },
      }] };
      finalizeUiTransition(result, uiTransition);
      return result;
    },
  });
  await h.commit();
  h.stopReinspection();
  assert.deepEqual(sent, [CommandType.OBJECT_TRANSFORM]);
});
