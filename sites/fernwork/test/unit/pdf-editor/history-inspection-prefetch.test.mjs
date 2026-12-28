// The pages a history step inspects at once are asked for as soon as its native transaction has answered, before the
// kernel's journal saves (wartezeit): on the Undo of a delete on the dense map the step reached its inspection ~0.5 s
// after the worker's answer. The step publishes them where it did before.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  historyEffectsAreAnnotationOnly,
  historyEffectsChangeTopology,
  historyInspectionPrefetchPageIds,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-page-inspections.js';

const restore = { action: 'document.restore-snapshot' };

test('the Undo of a delete (a snapshot restore) asks for its priority pages at once', () => {
  const pages = historyInspectionPrefetchPageIds({
    result: { effects: [restore], dirtyPages: ['p0', 'map'] },
    inspectedPageIds: ['p0', 'map'],
    priorityPageIds: ['map', 'missing'],
  });
  assert.deepEqual(pages, ['map']);
});

test('an ordinary narrow step asks for every dirty page', () => {
  const pages = historyInspectionPrefetchPageIds({
    result: { effects: [{ action: 'text.replace', pageId: 'p1', stableId: 's1' }], dirtyPages: ['p1'] },
    priorityPageIds: [],
  });
  assert.deepEqual(pages, ['p1']);
});

test('no prefetch for page commands, page geometry, annotations or a move patched locally', () => {
  assert.deepEqual(historyInspectionPrefetchPageIds({
    result: { effects: [{ action: 'page.move' }], dirtyPages: ['p0'] },
  }), []);
  assert.deepEqual(historyInspectionPrefetchPageIds({
    result: { effects: [restore], dirtyPages: ['p0'] }, restoresDifferentPageTopology: true, priorityPageIds: ['p0'],
  }), []);
  assert.deepEqual(historyInspectionPrefetchPageIds({
    result: { effects: [restore], dirtyPages: ['p0'] }, restoresDifferentPageGeometry: true, priorityPageIds: ['p0'],
  }), []);
  assert.deepEqual(historyInspectionPrefetchPageIds({
    result: { effects: [{ action: 'annotation.update' }], dirtyPages: ['p0'] },
  }), []);
  const transform = {
    action: 'object.transform', stableId: 's1', pageId: 'p0',
    afterBinding: { pageId: 'p0', descriptor: { nested: false }, page: {} },
  };
  assert.deepEqual(historyInspectionPrefetchPageIds({
    result: { effects: [transform], dirtyPages: ['p0'] },
    inspectionOf: () => ({ objects: [{ stableId: 's1' }] }),
  }), []);
  // The same move on a page whose inspection lacks the object is inspected, so it is asked for.
  assert.deepEqual(historyInspectionPrefetchPageIds({
    result: { effects: [transform], dirtyPages: ['p0'] },
    inspectionOf: () => ({ objects: [] }),
  }), ['p0']);
});

test('the step and its prefetch share the topology and annotation tests', () => {
  assert.equal(historyEffectsAreAnnotationOnly([]), false);
  assert.equal(historyEffectsAreAnnotationOnly([{ action: 'annotation.delete' }, { action: 'page.set-entry' }]), true);
  assert.equal(historyEffectsChangeTopology([restore]), false);
  assert.equal(historyEffectsChangeTopology([restore], { restoresDifferentPageGeometry: true }), true);
  assert.equal(historyEffectsChangeTopology([{ action: 'page.duplicate' }]), true);
});

// ---------------------------------------------------------------------------------------------------------------------
// Source checks (pdf-tools-shell.jsx)

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
function shellSlice(startMarker, endMarker) {
  const start = shell.indexOf(startMarker);
  assert.ok(start >= 0, `marker ${startMarker}`);
  const end = shell.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `marker ${endMarker}`);
  return shell.slice(start, end);
}

test('source: the native answer of a history step starts its prefetch, before the kernel returns', () => {
  const hook = shellSlice('onNativeCommit: (result, step = null) => {', 'beforeJournalEntry:');
  assert.match(hook, /runtime\.onHistoryNativeCommit\?\.\(result, step\)/u);
  const history = shellSlice('const runDocHistoryAction = useCallback(', 'const runDocHistoryActionRef = useRef(');
  const armed = history.indexOf('runtime.onHistoryNativeCommit = onHistoryNativeCommit');
  const kernel = history.indexOf('kernel.undo({ uiTransition');
  assert.ok(armed > 0 && kernel > armed, 'the hook is armed before the kernel call');
  assert.match(history, /historyInspectionPrefetchPageIds\(\{/u);
  assert.match(history, /if \(step\?\.historyMode !== direction \|\| runtime\.documentId !== docId\) return;/u);
  // Published where it was: the step's own forced inspection, after its UI state.
  assert.match(history, /inspectPage: page => runtime\.ensurePageInspection\(\n\s+page,\n\s+page\.sourceIndex,\n\s+\{ force: true \},/u);
  assert.match(history, /runtime\.historyInspectionPrefetches\?\.clear\(\);/u);
});

test('source: a prefetch is taken by a whole inspection at its revision and page index (forced, or the first one)', () => {
  const ensure = shellSlice('runtime.ensurePageInspection = (page, pageIndex, options = {}) => {', 'runtime.inspectPageAt = ');
  // kartenklick 30.11.: the first, unforced request of a page that holds no inspection (its view, a waiting press)
  // takes it too; asked anew, the worker inspected the map twice and a press on its text waited for both.
  assert.match(ensure, /if \(!force && objectCursor == null && runtime\.pageInspections\.has\(page\.id\)\) \{\n\s+return Promise\.resolve/u);
  assert.match(ensure, /const prefetch = objectCursor == null && objectBatchSize == null\n\s+\? runtime\.historyInspectionPrefetches\.get\(page\.id\)/u);
  assert.match(ensure, /prefetch\.pageIndex === resolvedPageIndex &&\n\s+prefetch\.revision === Number\(engine\.revision\)/u);
  assert.match(ensure, /if \(!inspection \|\| Number\(inspection\.revision\) !== Number\(engine\.revision\)\) \{/u);
  const prefetch = shellSlice('runtime.prefetchPageInspection = (pageId, pageIndex) => {', '};');
  assert.doesNotMatch(prefetch, /publish/u, 'a prefetch publishes nothing');
});
