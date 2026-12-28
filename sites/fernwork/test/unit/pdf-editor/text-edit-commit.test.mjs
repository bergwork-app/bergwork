// Umbau U5a4: the commit core of updateTextEdit runs outside React (model/text-edit-commit.js). The font hints stay in
// the shell and are reached through four callbacks; this checks the seam: a confirmed commit hands its result to
// `afterTextCommit`, a refused font choice goes to `showTextFontFailure` (and rolls back), typed text goes to
// `keepRefusedTextEdit`, any other refusal is reported,
// and a transform goes to the coalescer first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isTypedTextCommit } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js';
import { createTextEditUpdater } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-edit-commit.js';
import { takeFailedChanges } from '../../../../../packages/pdf-editor/src/pdf-editor/model/refused-changes.js';

globalThis.window ??= globalThis;
window.dispatchEvent ??= () => true;
globalThis.requestAnimationFrame ??= callback => setTimeout(callback, 0);

const SOURCE_ID = 'p1:text:3';
const line = { text: 'Alpha', currentText: 'Alpha', pageId: 'p1', liveStableId: 's3', fontWeight: '400' };

let docCounter = 0;
function harness({ commit = async () => true, coalesced = null, registerTextFontFile = async () => { throw new Error('no font registration here'); } } = {}) {
  const docId = `text-edit-doc-${++docCounter}`;
  let doc = {
    id: docId, pages: [{ id: 'p1' }], textEdits: { [SOURCE_ID]: { ...line } }, imageEdits: {}, objectEdits: {},
    layerOrder: {}, historyPast: [], historyFuture: [],
  };
  const runtime = {
    documentId: docId, ready: true, kernel: {}, pendingCommits: new Set(), engine: { state: 'open', revision: 0 },
    persistUiBaseline: async () => true,
  };
  const calls = { commits: [], after: [], fontFailures: [], reported: [], coalesced: [], notices: [], kept: [] };
  const updateTextEdit = createTextEditUpdater({
    livePdfRuntimeRef: { current: runtime }, activeDoc: doc, setDocs: () => {},
    updateDoc: (id, updater) => { doc = updater(doc); return true; },
    commitLiveSourceEdit: async (...args) => { calls.commits.push(args); return commit(...args); },
    queueCoalescedSourceTransform: (...args) => { calls.coalesced.push(args); return coalesced; },
    requestSourceEditAutoApply: () => {},
    sourceForLivePdfiumSession: () => true,
    reportLivePdfEditFailure: (_runtime, error) => { calls.reported.push(error); },
    explicitFontChoiceFailure: error => error?.fontFailure || null,
    registerTextFontFile,
    applySourceUiEdit: (current, kind, sourceId, value) => ({ ...current, textEdits: { ...current.textEdits, [sourceId]: value } }),
    textMarkupRunBox: () => null, textMarkupRunForEdit: () => null, textMarkupFollowPlan: () => null,
    withTextMarkupPlan: current => current, applySelectionDeletion: current => current,
    noteLibrarySubstitute: (...args) => { calls.notices.push(args); },
    afterTextCommit: (result, context) => { calls.after.push({ result, context }); return result; },
    showTextFontFailure: (fontFailure, context) => { calls.fontFailures.push({ fontFailure, context }); },
    keepRefusedTextEdit: (error, context) => { calls.kept.push({ error, context }); },
  });
  return { runtime, updateTextEdit, calls, doc: () => doc };
}

const bold = { commitGesture: true, gestureKind: 'style', gestureReason: 'bold', noLibrarySubstitute: true };

test('a confirmed commit hands its result and the merged edit to afterTextCommit', async () => {
  const h = harness();
  const result = await h.updateTextEdit(SOURCE_ID, { fontWeight: '700' }, bold);
  assert.equal(result, true);
  assert.equal(h.calls.commits.length, 1);
  const [kind, sourceId, previous, next, options] = h.calls.commits[0];
  assert.deepEqual([kind, sourceId, previous.fontWeight, next.fontWeight, next.text], ['text', SOURCE_ID, '400', '700', 'Alpha']);
  assert.equal(options.queueOwnsCommit, true);
  assert.equal(h.calls.after.length, 1);
  assert.equal(h.calls.after[0].result, true);
  assert.equal(h.calls.after[0].context.sourceId, SOURCE_ID);
  assert.equal(h.calls.after[0].context.nextForCommit.fontWeight, '700');
  assert.equal(h.calls.after[0].context.options.gestureReason, 'bold');
  assert.equal(h.doc().textEdits[SOURCE_ID].fontWeight, '700', 'the step is in the document before PDFium confirms it');
  // Every committed step asks the coalescer first; it answers null for a style change, and the core commits itself.
  assert.deepEqual([h.calls.fontFailures.length, h.calls.reported.length, h.calls.coalesced.length], [0, 0, 1]);
});

test('a refused font choice goes to showTextFontFailure and rolls back; another refusal is reported', async () => {
  const fontError = Object.assign(new Error('font lacks glyphs'), { fontFailure: { fontName: 'ABCDEF+Calibri' } });
  const h = harness({ commit: async () => { throw fontError; } });
  assert.equal(await h.updateTextEdit(SOURCE_ID, { fontWeight: '700' }, bold), false);
  assert.equal(h.calls.fontFailures.length, 1);
  const { fontFailure, context } = h.calls.fontFailures[0];
  assert.equal(fontFailure.fontName, 'ABCDEF+Calibri');
  assert.equal(context.runtime, h.runtime);
  assert.deepEqual([context.sourceId, context.previousForCommit.fontWeight, context.nextForCommit.fontWeight], [SOURCE_ID, '400', '700']);
  assert.equal(h.calls.after.length, 0);
  assert.equal(h.calls.reported.length, 0);

  const other = harness({ commit: async () => { throw new Error('kernel refused'); } });
  assert.equal(await other.updateTextEdit(SOURCE_ID, { fontWeight: '700' }, bold), false);
  assert.deepEqual(other.calls.reported.map(error => error.message), ['kernel refused']);
  assert.equal(other.calls.fontFailures.length, 0);
});

test('typed text that is refused is kept with what sends it again, and is not left for the next file to name', async () => {
  const h = harness({ commit: async () => { throw new Error('Complex text shaper is not initialized.'); } });
  assert.equal(await h.updateTextEdit(SOURCE_ID, { text: 'Alphaü' }, { commitGesture: true, gestureKind: 'text', gestureReason: 'text-commit' }), false);
  assert.equal(h.calls.reported.length, 0);
  assert.equal(h.calls.kept.length, 1);
  const { sourceId, edit, options } = h.calls.kept[0].context;
  assert.deepEqual([sourceId, edit, options.gestureReason], [SOURCE_ID, { text: 'Alphaü' }, 'text-commit']);
  assert.deepEqual(takeFailedChanges(h.runtime.documentId), []);

  const style = harness({ commit: async () => { throw new Error('kernel refused'); } });
  await style.updateTextEdit(SOURCE_ID, { fontWeight: '700' }, bold);
  assert.equal(style.calls.kept.length, 0);
  assert.deepEqual(takeFailedChanges(style.runtime.documentId).map(error => error.message), ['kernel refused'], 'the next file names it');
});

test('a transform goes to the coalescer first and commits nothing itself', async () => {
  const waiting = Promise.resolve(true);
  const moved = harness({ coalesced: waiting });
  assert.equal(moved.updateTextEdit(SOURCE_ID, { x: 20 }, { commitGesture: true, gestureKind: 'move' }), waiting);
  assert.equal(moved.calls.coalesced.length, 1);
  assert.equal(moved.calls.commits.length, 0);
});

test('a direct text commit hands persistence the original document without rebuilding its history', async () => {
  const h = harness();
  const original = h.doc();
  let baseline;
  h.runtime.persistUiBaseline = async doc => { baseline = doc; return true; };
  await h.updateTextEdit(SOURCE_ID, { text: 'Beta' }, { commitGesture: true, gestureKind: 'text' });
  assert.equal(baseline, original);
  assert.equal(baseline.textEdits[SOURCE_ID].text, 'Alpha');
  assert.equal(h.doc().textEdits[SOURCE_ID].text, 'Beta');
});

test('a previewed edit still rolls back the draft for both persistence and the journal', async () => {
  const h = harness();
  const draft = h.doc();
  h.runtime.uiDraftTargets = new Map([[`text:${SOURCE_ID}`, {
    optimisticId: 'draft', baselineState: { exists: true, value: { ...line }, layerPlacements: [] },
  }]]);
  draft.textEdits[SOURCE_ID].text = 'Preview';
  let baseline;
  h.runtime.persistUiBaseline = async doc => { baseline = doc; return true; };
  await h.updateTextEdit(SOURCE_ID, { text: 'Beta' }, { commitGesture: true, gestureKind: 'text' });
  assert.notEqual(baseline, draft);
  assert.equal(baseline.textEdits[SOURCE_ID].text, 'Alpha');
  assert.equal(h.calls.commits[0][4].uiTransition.before.textEdits[SOURCE_ID].text, 'Alpha');
  assert.equal(h.calls.commits[0][4].uiTransition.after.textEdits[SOURCE_ID].text, 'Beta');
});

// A character no font has, typed into a line of the PDF: the second try in the library face counted as a style change,
// so the typed text met the formatting from before and the message was "Rich-text command text must equal …".
test('the second try in another font is still typing: its formatting follows the typed text', async () => {
  const fetched = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array(2048), { status: 200 });
  try {
    const face = { hash: 'h1', extension: 'ttf', declaredFamily: 'Liberation Sans', traits: { fontWeight: '400', fontStyle: 'normal' }, face: null };
    for (const [gestureReason, typed] of [['text-commit', true], ['bold', false]]) {
      const tries = [];
      const h = harness({ registerTextFontFile: async () => face, commit: async (...args) => {
        tries.push(args[4]);
        if (tries.length === 1) throw Object.assign(new Error('font lacks glyphs'), { fontFailure: { fontName: 'Helvetica' } });
        return true;
      } });
      await h.updateTextEdit(SOURCE_ID, { text: 'Beta', fontOverride: true }, { commitGesture: true, gestureKind: 'text-commit', gestureReason });
      assert.equal(tries.length, 2);
      assert.equal(isTypedTextCommit(tries[1]), typed, gestureReason);
    }
  } finally {
    globalThis.fetch = fetched;
  }
});
