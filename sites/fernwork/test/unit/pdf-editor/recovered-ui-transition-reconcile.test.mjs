import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureSourceUiState, restoreSourceUiStates } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';
import * as historyStep from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-step.js';
import * as recoveryModel from '../../../../../packages/pdf-editor/src/pdf-editor/model/ui-transition-recovery.js';
import {
  applyOwnedStringListDifference,
  ownedStringListMatches,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/ui-transition-string-list.js';

// The reconciliation after a crash (applyRecoveredKernelUiTransitions) runs on the real shell source: a tab that dies
// right after a native commit leaves the workspace record one revision behind the journal, and reopening must rebuild
// the step from the journal instead of refusing the whole session.
const source = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8',
) + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
function chunk(name, nextName) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`function ${nextName}(`, start + 1);
  assert.ok(start >= 0 && end > start, `${name} … ${nextName}`);
  return source.slice(start, end);
}
const dependencies = {
  ...historyStep,
  ...recoveryModel,
  captureSourceUiState,
  restoreSourceUiStates,
  applyOwnedStringListDifference,
  ownedStringListMatches,
  MAX_DOC_HISTORY: 80,
  normalizeLayerPresentation: value => (value && typeof value === 'object' ? structuredClone(value) : {}),
  normalizeLayoutGuides: value => (Array.isArray(value) ? structuredClone(value) : []),
  normalizeFormValues: value => (value && typeof value === 'object' ? structuredClone(value) : {}),
  normalizeFormDesignerWidgets: value => value ?? null,
  normalizeBookmarks: value => structuredClone(value),
};
// Umbau U5a1: clonePlain, the preference normalizers, editableDocSnapshot and kernelUiTransition moved into
// model/live-commit-runtime.js (read after the shell above); the same functions run here with the same stubs.
const body = [
  chunk('clonePlain', 'imagePreferencePatch'),
  chunk('imagePreferencePatch', 'normalizedImagePreferences'),
  chunk('normalizedImagePreferences', 'editableDocSnapshot'),
  chunk('editableDocSnapshot', 'kernelUiTransition'),
  chunk('snapshotsEqual', 'pdfEditEngineInterface'),
  chunk('applyEditableSnapshot', 'mergeRecoveredKernelUiDocument'),
  chunk('kernelUiTransition', 'withoutOptimisticHistoryTransition'),
].join('\n');
const { applyRecoveredKernelUiTransitions, editableDocSnapshot, snapshotWithHistoryTransition } = new Function(
  ...Object.keys(dependencies),
  `${body}; return { applyRecoveredKernelUiTransitions, editableDocSnapshot, snapshotWithHistoryTransition };`,
)(...Object.values(dependencies));

// What a saved text edit looks like after reopening: serializePdfDoc leaves the rendered pictures behind and
// rehydratePdfDoc brings the text fields into one shape (pdf-tools-shell.jsx).
function loadedTextEdit(edit) {
  const { dataUrl, sourceCoverDataUrl, previewDataUrl, ...saved } = edit || {};
  const finite = [saved?.primitives?.fontSize, saved?.sourceFontSize, saved?.fontSize].find(Number.isFinite);
  const originalText = String(saved?.originalText ?? saved?.sourceText ?? saved?.text ?? '');
  return {
    ...saved,
    currentText: String(saved?.currentText ?? saved?.text ?? saved?.sourceText ?? ''),
    sourceText: originalText,
    originalText,
    primitives: { ...(saved?.primitives || {}), ...(Number.isFinite(finite) ? { fontSize: finite } : {}) },
  };
}
function loadedDoc(doc) {
  return {
    ...doc,
    textEdits: Object.fromEntries(Object.entries(doc.textEdits || {}).map(([key, edit]) => [key, loadedTextEdit(edit)])),
  };
}

// A live text edit as the editor holds it (shape read from the cloud probe, 20.11.): the rendered pictures are empty
// strings that the workspace record does not keep.
const PAGE = { id: 'p1', width: 600, height: 800 };
const EDITED = {
  pageId: 'p1', originalText: 'Hallo', sourceText: 'Hallo', text: 'Hallo Welt', currentText: 'Hallo Welt',
  fontSize: 28, primitives: { fontSize: 28, matrix: [1, 0, 0, 1, 120, 700] }, dataUrl: '', sourceCoverDataUrl: '',
};
const EDITED_TWICE = { ...EDITED, text: 'Hallo Welt 2', currentText: 'Hallo Welt 2' };
// An older edit shape: source text following the edit, the size outside primitives. Loading rewrites both.
const LEGACY_EDITED = {
  pageId: 'p1', originalText: 'Hallo', sourceText: 'Hallo Welt', text: 'Hallo Welt', currentText: 'Hallo Welt',
  fontSize: 28, primitives: { fontFamily: 'Helvetica' },
};
const LEGACY_TWICE = { ...LEGACY_EDITED, sourceText: 'Hallo Welt 2', text: 'Hallo Welt 2', currentText: 'Hallo Welt 2' };
const original = { pages: [PAGE], textEdits: {} };
const afterEdit = { pages: [PAGE], textEdits: { 't:1': EDITED } };
const afterSecondEdit = { pages: [PAGE], textEdits: { 't:1': EDITED_TWICE } };

function liveDoc(state, { past = [], future = [], revision = 0 } = {}) {
  return {
    id: 'doc',
    ...structuredClone(state),
    editVersion: past.length,
    historyPast: past.map(item => snapshotWithHistoryTransition(item, { kernelBacked: true })),
    historyFuture: future.map(item => snapshotWithHistoryTransition(item, { kernelBacked: true })),
    kernelUiRevision: revision,
  };
}
function transition(before, after, committedRevision, historyMode = 'edit') {
  return {
    status: 'committed',
    committedRevision,
    historyMode,
    uiTransition: { before: editableDocSnapshot(before), after: editableDocSnapshot(after), baseUiRevision: committedRevision - 1 },
  };
}

test('a missing tail rolls back only steps that reached the workspace, including Undo and Redo', () => {
  const entries = [
    transition(original, afterEdit, 1),
    transition(afterEdit, afterSecondEdit, 2),
    transition(afterSecondEdit, afterEdit, 3, 'undo'),
    transition(afterEdit, afterSecondEdit, 4, 'redo'),
  ].map((item, index) => ({ ...item, journalIndex: index, status: index ? 'unrestored' : 'committed' }));
  for (const saved of [
    liveDoc(original),
    liveDoc(afterEdit, { revision: 1, past: [original] }),
    liveDoc(afterSecondEdit, { revision: 2, past: [original, afterEdit] }),
    liveDoc(afterEdit, { revision: 3, past: [original], future: [afterSecondEdit] }),
    liveDoc(afterSecondEdit, { revision: 4, past: [original, afterEdit] }),
  ]) {
    const doc = loadedDoc({ ...saved, metadata: { title: 'UI-only' } });
    const restored = applyRecoveredKernelUiTransitions(doc, entries) || doc;
    assert.equal(restored.kernelUiRevision, 1);
    assert.equal(restored.textEdits['t:1'].currentText, EDITED.currentText);
    assert.equal(restored.metadata.title, 'UI-only');
    assert.equal(restored.historyPast.length, 1, `saved revision ${saved.kernelUiRevision}`);
    assert.equal(restored.historyFuture.length, 0);
  }
});

test('a refused text edit already rolled back keeps the indexed layers and earlier Undo', () => {
  const before = { ...original, metadata: { title: 'Confirmed' } };
  const after = { ...before, ...afterEdit, layerOrder: { p1: ['text:a', 'text:t:1', 'text:b'] } };
  const saved = liveDoc({ ...before, layerOrder: { p1: ['text:a', 'text:b'] } }, { past: [original], revision: 1 });
  const rejected = { ...transition(before, after, 2), status: 'rejected' };
  const fallbacks = [];
  const result = applyRecoveredKernelUiTransitions(saved, [rejected], fallbacks) || saved;
  assert.deepEqual(result.historyPast, saved.historyPast);
  assert.deepEqual(result.layerOrder, saved.layerOrder);
  assert.deepEqual(fallbacks, []);

  // If the tab closed before the rollback, the refused text itself still needs removing.
  const pending = liveDoc(after, { past: [original, before], revision: 1 });
  const recovered = applyRecoveredKernelUiTransitions(pending, [rejected], fallbacks);
  assert.deepEqual(recovered.textEdits, {});
  assert.deepEqual(recovered.historyPast, saved.historyPast);
  assert.deepEqual(fallbacks, []);
});

test('an ambiguous rejected UI write reports the affected text and preserves unrelated fields', () => {
  const doc = loadedDoc({ ...liveDoc(afterSecondEdit), metadata: { title: 'UI-only' } });
  const fallbacks = [];
  const restored = applyRecoveredKernelUiTransitions(doc,
    [{ ...transition(original, afterEdit, 1), status: 'rejected' }], fallbacks);
  assert.deepEqual(restored.textEdits, {});
  assert.equal(restored.metadata.title, 'UI-only');
  assert.match(fallbacks[0].description, /text/);
});

test('crash right after Undo of a first text edit: the saved state at the step before is rebuilt, not refused', () => {
  // Revision 1 = the edit (UI saved with marker 1), revision 2 = its Undo (only in the journal).
  const saved = loadedDoc(liveDoc(afterEdit, { past: [original], revision: 1 }));
  const fallbacks = [];
  const recovered = applyRecoveredKernelUiTransitions(saved, [
    transition(liveDoc(afterEdit, { past: [original] }), liveDoc(original), 2, 'undo'),
  ], fallbacks);
  assert.ok(recovered, 'the Undo is applied');
  assert.deepEqual(recovered.textEdits, {});
  assert.equal(recovered.kernelUiRevision, 2);
  assert.equal(recovered.historyPast.length, 0);
  assert.equal(recovered.historyFuture.length, 1);
  assert.equal(recovered.historyFuture[0].textEdits['t:1'].currentText, 'Hallo Welt', 'Redo brings the edit back');
  assert.deepEqual(fallbacks, [], 'an exact rebuild needs no fallback');
});

test('two steps went back at once (a refused Undo): both come back after a crash, and both are there when it cannot be replayed', () => {
  const both = { ...transition(liveDoc(afterSecondEdit, { past: [original, afterEdit] }), liveDoc(original), 3, 'undo'), undoneSteps: 2 };
  const fallbacks = [];
  const recovered = applyRecoveredKernelUiTransitions(loadedDoc(liveDoc(afterSecondEdit, { past: [original, afterEdit], revision: 2 })), [both], fallbacks);
  assert.deepEqual(recovered.textEdits, {});
  assert.equal(recovered.historyPast.length, 0);
  assert.deepEqual(recovered.historyFuture.map(state => state.textEdits['t:1'].currentText), ['Hallo Welt', 'Hallo Welt 2'], 'Redo brings them one by one');
  assert.deepEqual(recovered.historyFuture.map(state => state.__historyTransition?.kernelBacked), [true, true]);

  // Already on screen when the tab closed: only the marker goes on.
  const saved = loadedDoc({ ...recovered, kernelUiRevision: 2 });
  const marked = applyRecoveredKernelUiTransitions(saved, [both], fallbacks);
  assert.deepEqual([marked.kernelUiRevision, marked.historyPast.length, marked.historyFuture.length], [3, 0, 2]);

  const entries = [transition(original, afterEdit, 1), transition(afterEdit, afterSecondEdit, 2), both]
    .map((item, index) => ({ ...item, journalIndex: index, status: index < 2 ? 'committed' : 'unrestored' }));
  const without = applyRecoveredKernelUiTransitions(loadedDoc({ ...recovered }), entries, fallbacks);
  assert.equal(without.textEdits['t:1'].currentText, 'Hallo Welt 2');
  assert.deepEqual([without.kernelUiRevision, without.historyPast.length, without.historyFuture.length], [2, 2, 0]);
  assert.deepEqual(without.historyPast.map(state => state.textEdits['t:1']?.currentText), [undefined, 'Hallo Welt']);
  assert.deepEqual(fallbacks, []);
});

test('crash right after Redo of a second text edit: the redone text is rebuilt from the journal', () => {
  // Revisions 1, 2 = two edits of the same line, 3 = Undo, 4 = Redo (only in the journal).
  const saved = loadedDoc(liveDoc(afterEdit, { past: [original], future: [afterSecondEdit], revision: 3 }));
  const fallbacks = [];
  const recovered = applyRecoveredKernelUiTransitions(saved, [
    transition(liveDoc(afterEdit, { past: [original], future: [afterSecondEdit] }), liveDoc(afterSecondEdit), 4, 'redo'),
  ], fallbacks);
  assert.ok(recovered);
  assert.equal(recovered.textEdits['t:1'].currentText, 'Hallo Welt 2');
  assert.equal(recovered.kernelUiRevision, 4);
  assert.equal(recovered.historyFuture.length, 0);
  assert.equal(recovered.historyPast.length, 2);
  assert.deepEqual(fallbacks, []);
});

test('crash right after a second text edit of the same line: the edit is rebuilt', () => {
  const saved = loadedDoc(liveDoc(afterEdit, { past: [original], revision: 1 }));
  const fallbacks = [];
  const recovered = applyRecoveredKernelUiTransitions(saved, [
    transition(liveDoc(afterEdit, { past: [original] }), liveDoc(afterSecondEdit), 2, 'edit'),
  ], fallbacks);
  assert.ok(recovered);
  assert.equal(recovered.textEdits['t:1'].currentText, 'Hallo Welt 2');
  assert.equal(recovered.kernelUiRevision, 2);
  assert.equal(recovered.historyPast.length, 2);
  assert.deepEqual(fallbacks, []);
});

test('an Undo whose UI state is already saved (marker one behind) only advances the marker', () => {
  // The Undo's UI state reached the workspace record, the marker did not: history already shows the Undo.
  const saved = loadedDoc(liveDoc(original, { future: [afterEdit], revision: 1 }));
  const fallbacks = [];
  const recovered = applyRecoveredKernelUiTransitions(saved, [
    transition(liveDoc(afterEdit, { past: [original] }), liveDoc(original), 2, 'undo'),
  ], fallbacks);
  assert.ok(recovered);
  assert.deepEqual(recovered.textEdits, {});
  assert.equal(recovered.kernelUiRevision, 2);
  assert.equal(recovered.historyPast.length, 0, 'the Undo is not applied a second time');
  assert.equal(recovered.historyFuture.length, 1, 'Redo stays one step');
  assert.deepEqual(fallbacks, []);
});

test('a Redo whose UI state is already saved (marker one behind) only advances the marker', () => {
  const saved = loadedDoc(liveDoc(afterEdit, { past: [original], revision: 2 }));
  const recovered = applyRecoveredKernelUiTransitions(saved, [
    transition(liveDoc(original, { future: [afterEdit] }), liveDoc(afterEdit), 3, 'redo'),
  ], []);
  assert.ok(recovered);
  assert.equal(recovered.textEdits['t:1'].currentText, 'Hallo Welt');
  assert.equal(recovered.kernelUiRevision, 3);
  assert.equal(recovered.historyPast.length, 1);
  assert.equal(recovered.historyFuture.length, 0);
});

test('a remaining difference falls back to the state after the step and reports what it replaced', () => {
  // The saved line differs from both sides of the journal step (an edit nobody recorded): no exact rebuild exists.
  const stray = { ...EDITED, text: 'Hallo Fremd', currentText: 'Hallo Fremd', sourceText: 'Hallo Fremd' };
  const saved = loadedDoc(liveDoc({ pages: [PAGE], textEdits: { 't:1': stray } }, { past: [original], revision: 1 }));
  const fallbacks = [];
  const recovered = applyRecoveredKernelUiTransitions(saved, [
    transition(liveDoc(afterEdit, { past: [original] }), liveDoc(afterSecondEdit), 2, 'edit'),
  ], fallbacks);
  assert.ok(recovered, 'the session opens instead of failing');
  assert.equal(recovered.textEdits['t:1'].currentText, 'Hallo Welt 2', 'the state after the step wins');
  assert.equal(recovered.kernelUiRevision, 2);
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].committedRevision, 2);
  assert.match(fallbacks[0].path, /^textEdits/u);
  assert.match(fallbacks[0].description, /text “Hallo Welt 2” on page 1 \(edit\)/u);
  const warning = recoveryModel.recoveryFallbackWarning(fallbacks);
  assert.match(warning, /did not match the restored PDF/u);
  assert.match(warning, /Hallo Welt 2/u);
});

test('older edit shapes: the load-time text rule does not read as a difference (Undo and a second edit)', () => {
  const legacyAfter = { pages: [PAGE], textEdits: { 't:1': LEGACY_EDITED } };
  const legacyTwice = { pages: [PAGE], textEdits: { 't:1': LEGACY_TWICE } };
  const undone = applyRecoveredKernelUiTransitions(loadedDoc(liveDoc(legacyAfter, { past: [original], revision: 1 })), [
    transition(liveDoc(legacyAfter, { past: [original] }), liveDoc(original), 2, 'undo'),
  ], []);
  assert.deepEqual(undone?.textEdits, {});
  const fallbacks = [];
  const edited = applyRecoveredKernelUiTransitions(loadedDoc(liveDoc(legacyAfter, { past: [original], revision: 1 })), [
    transition(liveDoc(legacyAfter, { past: [original] }), liveDoc(legacyTwice), 2, 'edit'),
  ], fallbacks);
  assert.equal(edited?.textEdits['t:1'].currentText, 'Hallo Welt 2');
  assert.deepEqual(fallbacks, []);
});

test('the saved-and-loaded rule of the module matches serializePdfDoc and rehydratePdfDoc and is idempotent', () => {
  assert.match(source, /async function rehydratePdfDoc[\s\S]{0,1200}normalizeRecoveredTextEdits\(record\.textEdits/u,
    'rehydratePdfDoc loads text edits through the shared rule');
  assert.match(source, /function serializePdfDoc[\s\S]{0,800}persistedTextEdit\(edit\)/u,
    'serializePdfDoc saves text edits through the shared rule');
  for (const edit of [EDITED, LEGACY_EDITED]) {
    const once = recoveryModel.normalizeRecoveredSnapshot({ textEdits: { a: edit } }).textEdits.a;
    assert.deepEqual(once, loadedTextEdit(edit));
    assert.deepEqual(recoveryModel.normalizeRecoveredSnapshot({ textEdits: { a: once } }).textEdits.a, once);
  }
});
