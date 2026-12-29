import { t as tr } from '../../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
// Exercise the shell's real continuations across two renders. Only the PDF contents, native history call and React
// setters are stand-ins. In particular the callback ref and the runtime ref both change before a held font arrives.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { forwardToRef } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/scope-free-callback.js';
import * as history from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-step.js';
import * as commits from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const noop = () => {};
const tick = () => new Promise(resolve => setImmediate(resolve));
function extract(start, end, result, values) {
  const from = shell.indexOf(start), to = shell.indexOf(end, from);
  assert.ok(from > 0 && to > from);
  return new Function(...Object.keys(values), `let historyAskedAt = 0; const viewChoice = { pageId: null, count: 0 };\n${shell.slice(from, to)}\nreturn ${result};`)(...Object.values(values));
}

function editor(hold) {
  const gate = Promise.withResolvers();
  const native = [], ui = [], blocked = [], queued = [];
  const step = value => ({ value, __historyTransition: { kernelBacked: true } });
  // Even identical page and object IDs in the two PDFs must be safe.
  const docs = ['A', 'B'].map(id => ({
    id, pages: [{ id: 'one' }, { id: 'two' }], value: id, historyPast: [step(id + '-')], historyFuture: [step(id + '+')],
  }));
  const snapshot = { docs, activeDocId: 'A', activePage: 1 };
  const runtime = id => ({
    documentId: id, ready: true, pendingCommits: new Set(),
    kernel: { canUndo: true, canRedo: true, undo: () => { native.push(id + '-'); }, redo: () => { native.push(id + '+'); } },
  });
  const a = runtime('A'), b = runtime('B');
  if (hold === 'opening') { a.ready = false; a.readyPromise = gate.promise; }
  if (hold === 'queue') a.nativeCommitTail = gate.promise;
  const livePdfRuntimeRef = { current: a }, runDocHistoryActionRef = {}, historyAfterRotationRef = { current: [] };
  const getLatestWorkspaceDocument = id => snapshot.docs.find(doc => doc.id === id);
  let waiting = true, afterRotation, waitingHistory = [];
  const setWaitingHistory = amend => { waitingHistory = amend(waitingHistory); };
  function show(id) {
    snapshot.activeDocId = id;
    livePdfRuntimeRef.current = id === 'A' ? a : b;
    const context = {
      ...history, ...commits, getLatestWorkspaceDocument, setWaitingHistory, useCallback: f => f, useRef: x => ({ current: x }), useEffect: f => { afterRotation = f; },
      editingTextRef: { current: { type: 'sourceText', sourceId: 'same' } }, activeDocId: id, activePage: snapshot.activePage,
      log: { info: noop }, setHistoryBlocked: value => { if (value) blocked.push(value.error); }, window: {},
      livePdfRuntimeRef, flushPropertyGestures: noop, flushPendingLiveObjectEdits: noop,
      afterStyleInputs: () => waiting && hold === 'font' ? gate.promise : null, runDocHistoryActionRef, historyAfterRotationRef,
      workspaceSnapshotRef: { current: snapshot }, liveCommitCountRef: { current: 0 }, sourceForLivePdfiumSession: () => true,
      waitForLiveRuntimeReady: async (rt, owner) => rt.documentId === owner && (rt.ready || await rt.readyPromise),
      normalizingRotation: waiting && hold === 'rotation', selected: { pageId: 'two', sourceId: id },
      textSelectionWithData: selection => selection, viewportRef: {}, zoomRef: {}, pageTurnViewRef: {}, historyStepRef: {},
      setLiveCommitCount: noop, enqueueLiveNativeCommit: (rt, work) => {
        queued.push(rt.documentId);
        return commits.enqueueLiveNativeCommit(rt, work);
      },
      capturePageTurnView: noop, restMiniToolbarDuring: noop, dropPageTurnViewLater: noop, nextFrame: noop, requestAnimationFrame: noop, showToast: message => blocked.push(message),
      editableDocSnapshot: doc => ({ value: doc.value }), confirmedHistorySnapshot: (_, entry) => entry,
      applyEditableSnapshot: (doc, entry, patch) => ({ ...doc, value: entry.value, ...patch }),
      kernelUiTransition: noop, persistLiveUiBaseline: noop, historyEffectsChangeTopology: () => false,
      continueWaitingGestures: noop, snapshotWithHistoryTransition: doc => step(doc.value), MAX_DOC_HISTORY: 100,
      setDocs: amend => { snapshot.docs = amend(snapshot.docs); }, withSavedStateCheck: (_, doc) => doc,
      mergeProjectedHistoryPages: doc => doc, expectedSelectionAfterHistory: noop, reconcileHistorySelectionFromPages: noop,
      setEditingText: () => ui.push('field'), setSelected: () => ui.push('selection'),
    };
    runDocHistoryActionRef.current = extract('const runDocHistoryAction = useCallback(', '// The Undo button in a toast', 'runDocHistoryAction', context);
    extract('const historyAfterRotationRef = useRef(', 'const undoDoc = useCallback(', 'null', {
      useEffect: context.useEffect, normalizingRotation: context.normalizingRotation, runDocHistoryActionRef, useRef: () => historyAfterRotationRef,
    });
  }
  show('A');
  return {
    a, b, native, ui, queued, snapshot,
    request: direction => runDocHistoryActionRef.current(direction),
    switchTab: () => show('B'),
    async cancelOpening() {
      a.retiring = true;
      gate.resolve(false);
      await tick();
    },
    async reopen(id) {
      show(id);
      livePdfRuntimeRef.current = runtime(id);
      extract('useEffect(() => {\n    if (!activeSessionReady || !waitingHistory', 'const historyAfterRotationRef =', 'null', {
        waitingHistory, setWaitingHistory, activeDocId: id, activeSessionReady: true, runDocHistoryActionRef,
        livePdfRuntime: livePdfRuntimeRef.current, useEffect: f => f(),
      });
      await tick();
      assert.deepEqual(blocked, []);
    },
    async finish() {
      a.ready = true;
      waiting = false;
      if (hold === 'rotation') { show(snapshot.activeDocId); afterRotation(); }
      gate.resolve(true);
      await tick();
      assert.deepEqual(blocked, []);
    },
  };
}

for (const hold of ['font', 'opening', 'rotation', 'queue']) for (const direction of ['undo', 'redo']) {
  test(`${direction} waiting for ${hold} changes A while B keeps its history, field and selection`, async () => {
    const app = editor(hold);
    app.request(direction);
    assert.deepEqual(app.queued, hold === 'queue' ? ['A'] : []);
    app.switchTab();
    await app.finish();
    const expected = direction === 'undo' ? 'A-' : 'A+';
    assert.deepEqual(app.queued, ['A']);
    assert.deepEqual(app.native, [expected]);
    assert.deepEqual(app.snapshot.docs.map(doc => doc.value), [expected, 'B']);
    assert.deepEqual(app.ui, []);
  });
}

test('closing A while the font loads discards its step', async () => {
  const app = editor('font');
  app.request('undo');
  app.switchTab();
  app.snapshot.docs.shift();
  await app.finish();
  assert.deepEqual(app.queued, []);
  assert.deepEqual(app.native, []);
});

test('with no waiting input a shortcut enters the native queue in the key event itself', async () => {
  const app = editor();
  app.request('redo');
  assert.deepEqual(app.queued, ['A']);
  await app.finish();
  assert.deepEqual(app.native, ['A+']);
});

test('a later page keeps its selection and field even in the same document', async () => {
  const app = editor('font');
  app.request('undo');
  app.snapshot.activePage = 0;
  await app.finish();
  assert.deepEqual(app.native, ['A-']);
  assert.deepEqual(app.ui, []);
});

test('a font still loading keeps its session until its native work can be queued, even on failure', async () => {
  const app = editor('font');
  const font = Promise.withResolvers();
  const result = commits.holdDocumentInput(app.a, font.promise);
  assert.equal(app.a.pendingInputs.has(result), true);
  assert.equal(app.a.nativeCommitTail, undefined);
  app.switchTab();
  font.reject(new Error('no face'));
  await assert.rejects(result, /no face/);
  assert.equal(app.a.pendingInputs.size, 0);
  assert.equal(app.b.pendingInputs, undefined);
});

test('when the switch cancels opening A, only the replacement session of A takes the request once', async () => {
  const app = editor('opening');
  app.request('undo');
  app.switchTab();
  await app.cancelOpening();
  await app.reopen('B');
  assert.deepEqual(app.native, []);
  await app.reopen('A');
  await app.reopen('A');
  assert.deepEqual(app.native, ['A-']);
});

test('a gesture behind a font gets the latest callback and same-ID text of A even after B renders', async () => {
  const gate = Promise.withResolvers();
  const memo = [];
  let slot;
  const useStable = extract('function useStableCallback(', '// Hovering a row in Layers', 'useStableCallback', {
    forwardToRef, useLayoutEffect: run => run(), useMemo(build, [key]) {
      const i = slot++;
      if (memo[i]?.key !== key) memo[i] = { key, value: build() };
      return memo[i].value;
    },
  });
  const calls = [];
  const render = (id, version) => {
    slot = 0;
    return useStable((sourceId, next) => calls.push([id, version, sourceId, next.text]), id);
  };
  const state = { activeDocId: 'A', docs: ['A', 'B'].map(id => ({ id, textEdits: { line: { text: id } } })) };
  const { afterStyleInputsForGesture, currentWorkspaceEdit } = extract('function afterStyleInputsForGesture(',
    'function subscribeStyleConversions(', '{ afterStyleInputsForGesture, currentWorkspaceEdit }', {
      ...commits, afterStyleInputs: () => gate.promise, traceStyleStep: noop, styleInputStamp: 0, styleInputStampShown: 0,
      styleTraceOf: noop, gestureOnCurrentEdit: (previous, next, current) => ({ previous, next: current, taken: [] }),
    });
  const gesture = afterStyleInputsForGesture(render('A', 1), 'text', currentWorkspaceEdit({ current: state }, 'A'), { current: { ready: true } });
  const result = gesture('line', {}, { pressedEdit: {}, commitGesture: true });
  render('A', 2);
  state.activeDocId = 'B';
  render('B', 1);
  state.docs[0].textEdits.line.text = 'A updated';
  gate.resolve();
  await result;
  assert.deepEqual(calls, [['A', 2, 'line', 'A updated']]);
});

test('paste keeps the page chosen before the clipboard resolves, or stops if that page went away', async () => {
  const doc = { id: 'A', pages: [{ id: 'first' }, { id: 'second' }] };
  const seen = [];
  const paste = extract('const pasteClipboard = useCallback(', 'const duplicateNestedSelection', 'pasteClipboard', {
    ...commits, useCallback: f => f, activeDoc: doc, activePage: 0, inputRuntimeRef: { current: { ready: true } },
    getLatestWorkspaceDocument: id => id === doc.id ? doc : null, pasteSelectionSnapshot: (_, page) => seen.push(page),
  });
  const clip = Promise.resolve({ kind: 'selection-snapshot' });
  const first = paste(clip);
  doc.pages.reverse();
  await first;
  const second = paste(clip);
  doc.pages.shift();
  await second;
  assert.deepEqual(seen, ['first']);
});

for (const tool of ['image', 'sign']) test(`late ${tool} picker cannot arm the next tab`, async () => {
  const snapshot = { activeDocId: 'A' };
  const seen = [];
  const replacementPickerRef = { current: null };
  const start = tool === 'image' ? 'handleImageInput' : 'handleSignatureInput';
  const handler = extract('const ' + start + ' = useCallback(', tool === 'image' ? '// A drop or the Add pages picker' : 'const setSignatureFromDrawing', start, {
    useCallback: f => f, replacementPickerRef, workspaceSnapshotRef: { current: snapshot }, isImageFile: () => true, normalizeImageFile: async () => ({}),
    setImageToPlace: noop, setSignature: noop, setTool: value => seen.push(value), showToast: noop,
  });
  const pickInA = () => handler({ target: { dataset: { documentId: 'A' }, files: [{}] } });
  await pickInA();
  if (tool === 'image') {
    replacementPickerRef.current = () => seen.push('replace');
    await pickInA();
    replacementPickerRef.current = () => seen.push('stale replacement');
  }
  const pending = pickInA();
  snapshot.activeDocId = 'B';
  await pending;
  await pickInA();
  assert.deepEqual(seen, tool === 'image' ? [tool, 'replace'] : [tool]);
});

test('saving the workspace includes only the documents open when asked, and stops if one closed', async () => {
  const snapshot = { activeDocId: 'A', docs: [{ id: 'A', pages: [], editVersion: 1 }] };
  const writes = [];
  const closing = Promise.withResolvers();
  let flushed = 0;
  const save = extract('const performWorkspaceExport = useCallback(', 'const saveWorkspace = useCallback(', 'performWorkspaceExport', {
    shell: null, flushFormDrafts: () => { flushed += 1; }, retiringPdfRuntimeClosures: new Map([['B', closing.promise]]),
    ...commits, tr, useCallback: f => f, activeDoc: snapshot.docs[0], workspaceSnapshotRef: { current: snapshot },
    getLatestWorkspaceDocument: id => snapshot.docs.find(doc => doc.id === id), livePdfRuntimeRef: {}, document: {}, rootRef: {},
    requireValidPdfPropertyInputs: noop, requireNoPendingText: noop, nextFrame: noop, waitForStyleInputs: noop,
    pageStructureTailRef: {}, requireLiveRuntimeReadyForDocument: noop, settleCommitsForFile: noop, settleQueuedFormValues: noop,
    nativeSavePickerAvailable: () => true, chooseNativeSaveHandle: async () => ({}), nativeSaveHandlesRef: { current: new Map() },
    product: () => ({}), stripExt: () => 'workspace', FERNWORK_PDF_PROJECT_EXT: 'test', FERNWORK_PDF_PROJECT_MIME: 'application/zip',
    PDF_TRUE_EDIT_PRIMARY_ENGINE: 'test', projectRecordHasKernelHistory: () => false, sourceForLivePdfiumSession: () => false,
    serializePdfProjectEntries: (entries, id) => ({ ids: entries.map(entry => entry.doc.id), id }), pdfProjectJsonText: JSON.stringify,
    writeNativeSaveHandle: async (_, blob) => writes.push(JSON.parse(await blob.text())), nativeSaveWasCancelled: () => false,
    setDocs: amend => { snapshot.docs = amend(snapshot.docs); }, showToast: noop, nameChangesLeftOut: noop, userFacingError: e => e.message,
  });
  const first = save();
  snapshot.docs.push({ id: 'B', pages: [], editVersion: 7 });
  assert.equal((await first).saved, true);
  assert.equal(snapshot.docs[1].savedEditVersion, undefined);
  const second = save();
  await tick();
  assert.equal(flushed, 2);
  assert.equal(writes.length, 1, 'the other tab is still committing');
  snapshot.docs.pop();
  closing.resolve();
  assert.equal((await second).saved, false);
  assert.deepEqual(writes, [{ ids: ['A'], id: 'A' }]);
});

test('a queued rotation follows its page through a reorder and stops if that page is removed', async () => {
  const first = { id: 'one' }, second = { id: 'two' };
  const doc = { id: 'A', pages: [first, second] };
  let queued, edits = 0;
  const rotate = extract('const rotatePages = useCallback(', '// The pages the page actions act on', 'rotatePages', {
    useCallback: f => f, activeDoc: doc, normalizingRotation: false, setNormalizingRotation: noop,
    setSelected: noop, setEditingText: noop, sourceForLivePdfiumSession: () => false, keepNewerChoice: () => false,
    enqueuePageStructureChange(id, change) { assert.equal(id, doc.id); queued = change; },
    measurementCaptionTurnSources: async () => new Map(), pageDimensions: () => ({}), normalizedDelta: x => x,
    transformPageContentForRotation: current => current,
    updateDoc(id, change) { assert.equal(id, doc.id); Object.assign(doc, change(doc)); edits++; },
  });
  await rotate([0], 90);
  doc.pages.reverse();
  await queued(doc);
  assert.deepEqual(doc.pages.map(p => [p.id, p.rotation || 0]), [['two', 0], ['one', 90]]);
  await rotate([0], 90);
  doc.pages.shift();
  await queued(doc);
  assert.equal(edits, 1);
});

test('one page-list render releases both commands, and unmount releases an outstanding one', async () => {
  let state, mounted, layout;
  const ref = { current: null };
  const render = () => extract('const [pageListCommit, setPageListCommit]', 'const enqueuePageStructureChange', 'waitForPageListCommit', {
    useCallback: f => f, useRef: () => ref,
    useState: initial => [state ?? initial, value => { state = value; }],
    useLayoutEffect(effect, deps) {
      if (deps.length) layout = effect;
      else mounted = effect;
    },
  });
  const wait = render();
  const unmount = mounted?.();
  const done = [];
  void wait().then(() => done.push(1));
  void wait().then(() => done.push(2));
  render();
  void wait().then(() => done.push(3)); // arrived after this render
  await tick();
  assert.deepEqual(done, []);
  layout();
  await tick();
  assert.deepEqual(done, [1, 2]);
  unmount();
  await tick();
  assert.deepEqual(done, [1, 2, 3]);
  await wait(); // a command that came back from the worker after unmount
});
