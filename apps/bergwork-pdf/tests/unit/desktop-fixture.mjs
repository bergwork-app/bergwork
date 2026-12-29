import { t as tr } from '../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Run the editor's actual bridge with a synchronous render and a controllable host, without a WebView.
const bridge = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-editor/persistence/desktop-windows.js', import.meta.url), 'utf8');
const host = readFileSync(new URL('../../web/src/desktopDocuments.tsx', import.meta.url), 'utf8');
const noop = () => {};
const make = (body, scope) => Function(...Object.keys(scope), '"use strict";\n' + body)(...Object.values(scope));
export const stamp = { modifiedMs: 1, size: 5 };
export const changed = { ...stamp, modifiedMs: 2 };
export const original = { path: '/A/a.pdf', stamp };
export const file = { path: original.path, stamp: changed };

export function desktop() {
  const opening = Promise.withResolvers(), loaded = Promise.withResolvers();
  const ws = { docs: [{ id: 'a', name: 'a.pdf', nativeFile: original, editVersion: 0 }], activeDocId: 'a', activePage: 2, zoom: 2 };
  const removed = [], notices = [], calls = [];
  let editor;
  const deps = {
    docs: ws.docs, workspaceReady: true, workspaceStorageAvailable: () => true, workspaceSnapshotRef: { current: ws }, livePdfRuntimeRef: { current: { documentId: 'a' } },
    pageStructureTailRef: { current: Promise.resolve() }, retiringPdfRuntimeClosures: new Map(),
    documentSaveCoordinator: { isPending: () => false, waitForDocument: noop },
    setWorkspaceClosing: noop, heldText: () => [],
    hasUnsavedPdfChanges: doc => doc.editVersion !== (doc.savedEditVersion || 0) ||
      Boolean(doc.pendingFormValues?.length || deps.heldText(doc.id).length),
    setDocs: list => { ws.docs = typeof list === 'function' ? list(ws.docs) : list; },
    setActiveDocId: id => { ws.activeDocId = id; }, setActivePage: page => { ws.activePage = page; },
    setSelected: noop, setZoom: noop, setTool: noop, setEditingText: noop,
    discardAndCloseDoc: async id => { removed.push(id); ws.docs = ws.docs.filter(doc => doc.id !== id); },
    noteClosedJournal: () => noop,
    clearClosedJournal: async id => { removed.push(id); return true; },
    retireClosedDocument: async id => { removed.push(id); },
    loadPdfFile: async () => { opening.resolve(); return loaded.promise; },
    savePdfWorkspace: async () => true, forgetWorkspace: noop, waitForLiveRuntimeCommits: noop,
    settleQueuedFormValues: noop, flushInputs: noop, hasPendingInput: () => false,
  };
  const nativeFileOf = value => value;
  const useDesktopWindow = make(bridge.slice(bridge.indexOf('export function useDesktopWindow')).replace('export ', '') +
    '\nreturn useDesktopWindow', {
    tr,
    useRef: current => ({ current }), useEffect: fn => fn(), useState: initial => [initial, noop],
    nextFrame: async () => {}, flushSync: fn => fn(), document: {}, SESSION_START_MS: 100,
  });
  useDesktopWindow({ nativeFileOf, connect: api => { editor = api; } }, deps);
  const state = { serials: [], disk: changed, answer: 'save', keepSession: false, questions: 0 };
  const surface = {}, body = {};
  const document = { body, querySelector: selector => selector === '.bw-window' ? surface : { focus() { state.focused = true; } } };
  const source = host.slice(host.indexOf('let overlays:'), host.indexOf('const showNotice =')) +
    host.slice(host.indexOf('let closing ='), host.indexOf('/** Keys of a desktop app'));
  const api = make(stripTypeScriptTypes(source) + `
    subscribers.add(() => {
      const question = overlays.question;
      if (!question) return;
      state.questions++;
      if (state.answer) queueMicrotask(() => question.answer(state.answer));
    });
    return { ask, fileActionsBlocked: () => typeof fileActionsBlocked === 'function' && fileActionsBlocked(), question: () => overlays.question, checkDocument, checkFiles, onCloseRequested };`, {
    state, document,
    editor, nativeFileOf, readFile: async () => file,
    invoke: async (command, args) => {
      calls.push(command);
      if (command.startsWith('window_close_')) state.serials.push(args?.serial);
      if (command === 'window_close_confirmed') { state.skipped = args?.skipRecovery; return true; }
      if (state.failAck && command === 'window_close_answered') throw new Error('test');
      if (command === 'file_stamp') return state.disk;
      if (command === 'window_close_answered') return state.keepSession;
    },
    showNotice: notice => notices.push(notice), dropNotice: noop,
    strings: new Proxy({}, { get: (_, key) => ['closeFailed', 'saving', 'keepWorking', 'waiting', 'wait', 'recoveryWarning', 'recoveryFailed', 'skip'].includes(key) ? key : () => key }), sameStamp: (a, b) => a?.modifiedMs === b?.modifiedMs && a?.size === b?.size,
    setTimeout: globalThis.setTimeout, window: { setTimeout: noop }, SETTLE_RECHECK_MS: 0, NOTICE_MS: 0,
    console: { warn: noop, error: noop },
  });
  const start = async () => {
    await api.checkFiles();
    const done = api.checkFiles();
    await opening.promise;
    return { done };
  };
  const finish = () => loaded.resolve({ id: 'b', pages: [{}], editVersion: 0 });
  return { editor, state, deps, ws, surface, body, removed, notices, calls, start, finish, opening: opening.promise, ...api };
}
