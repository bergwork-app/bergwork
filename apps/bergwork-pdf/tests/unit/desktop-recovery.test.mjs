import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { desktop } from './desktop-fixture.mjs';
import { writeSharedWorkspace } from '../../../../packages/pdf-editor/src/pdf-editor/persistence/shared-workspace.js';
import { createDurableWorkspaceDocs } from '../../../../packages/pdf-editor/src/pdf-editor/persistence/durable-workspace-docs.js';
import { StorageWatch, storedDocumentBytes } from '../../../../packages/pdf-editor/src/pdf-editor/persistence/storage-watch.js';
import * as windows from '../../../../packages/pdf-editor/src/pdf-editor/persistence/desktop-windows.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};
const make = (env, src) => Function(...Object.keys(env), src)(...Object.values(env));
function part(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}
const shell = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const ownership = readFileSync(new URL('../../../../sites/fernwork/test/unit/pdf-editor/document-ownership.test.mjs', import.meta.url), 'utf8');
const database = make({ assert, turn }, part(ownership, 'function database(rows', 'const save = (db') + '\nreturn database;');

// Use the real debounce callback, unload flush, shared writer and journal cleanup.
// Hold the last write just as it opens the workspace, while the old tab is still on screen.
function setup(other) {
  const app = desktop();
  app.state.answer = 'discard';
  app.ws.docs[0].editVersion = 1;
  const rows = [['doc-a', { id: 'doc-a', docs: [{ id: 'a', editVersion: 1 }] }]];
  if (other) rows.push(['other', { id: 'other', docs: other }]);
  const db = database({ workspaces: rows });
  let fire, first = true;
  const gate = Promise.withResolvers(), start = Promise.withResolvers();
  const env = {
    writeSharedWorkspace, deleteEmptyWorkspace: windows.deleteEmptyWorkspace, createDurableWorkspaceDocs,
    workspaceDocumentIds: windows.workspaceDocumentIds, shell: { desktop: {} },
    PDF_WORKSPACE_ID: 'doc-a', PDF_WORKSPACE_STORE: 'workspaces', heldNewerWorkspaceDocs: [],
    openPdfWorkspaceDb: async () => {
      if (first) { first = false; start.resolve(); await gate.promise; }
      return db;
    },
    serializePdfWorkspaceDoc: d => structuredClone(d), compactPersistedPdfWorkspaceDoc: d => d,
    tabDocuments: { tabId: 'one', acquire: async () => true, release: noop, isHere: () => true, isElsewhere: () => false },
    newJournalStore: () => ({ deleteDocument: async id => { app.removed.push(id); return { errors: [] }; } }),
    window: { setTimeout(run, delay) { assert.equal(delay, 350); fire = run; }, clearTimeout: noop },
    useEffect: fn => fn(), workspaceReady: true, docs: app.ws.docs, activeDocId: 'a', activePage: 1, zoom: 1, liveCommitCount: 0,
    workspaceVersionRef: { current: 1 }, moveSaveDeadline: { current: 0 }, workspaceDurableRef: {}, clearFormValueTail: noop, pageLocalStorage: noop,
    document: { activeElement: null }, showToast: noop, flushFormDrafts: noop, noteFormValueTail: noop,
    workspaceSnapshotRef: app.deps.workspaceSnapshotRef, livePdfRuntimeRef: app.deps.livePdfRuntimeRef,
    storageWatch: new StorageWatch({ timers: { setInterval: noop, clearInterval: noop } }), storedDocumentBytes, journalFirst: async () => {}, updateStorageNotice: noop, noteWorkspaceStored: noop,
    retiringPdfRuntimeClosures: new Map(), noop, console: { warn: noop },
  };
  const hooks = make(env, [
    part(shell, 'let pdfWorkspaceSaveTail =', 'const tabDocuments = new TabDocuments'),
    part(shell, 'async function commitPdfWorkspace', 'async function writePdfDocumentWorkspace'),
    part(shell, 'function savePdfWorkspace(snapshot', 'function savePdfDocumentWorkspace'),
    part(shell, 'function forgetPdfWorkspace', '// At the start of a run'),
    part(shell, '  const ownTailDocuments =', '  // Calculated form fields'),
    part(shell.slice(shell.indexOf('    const noteFormValueTail =')), '    const flush =', '    const onVisibility ='),
    part(shell, '  const clearClosedJournal =', '  const retireClosedDocument ='),
    'return { savePdfWorkspace, forgetWorkspace: forgetPdfWorkspace, clearClosedJournal, flush, drain: () => pdfWorkspaceSaveTail,',
    'setWorkspaceClosing: typeof setWorkspaceClosing === "function" ? setWorkspaceClosing : noop };',
  ].join('\n'));
  Object.assign(app.deps, hooks);
  return { app, gate, started: start.promise, fire, hooks, stored: () => db.stores.get('workspaces').get('doc-a') };
}

for (const kind of ['debounce', 'pagehide']) {
  test('discard cannot be undone by ' + kind + ' during the last workspace write', async () => {
    const { app, started, gate, fire, hooks, stored } = setup();
    const closing = app.onCloseRequested(9);
    await started;
    assert.equal(app.surface.inert, true);
    if (kind === 'debounce') fire(); else hooks.flush();
    gate.resolve();
    await closing;
    await hooks.drain();
    assert.equal(app.calls.at(-1), 'window_close_confirmed');
    assert.equal(stored(), undefined);
    assert.deepEqual(app.removed, ['a']);
  });
}

test('direct journal cleanup leaves a referenced or unidentifiable draft alone', async () => {
  for (const other of [[{ id: 'a' }], [null]]) {
    const { app, gate, stored } = setup(other);
    gate.resolve();
    await app.onCloseRequested(1);
    assert.equal(app.calls.at(-1), 'window_close_confirmed');
    assert.equal(stored(), undefined);
    assert.deepEqual(app.removed, []);
  }
});

test('Keep working restores a discarded tab even when the last autosave already ran', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, gate, fire, hooks, stored } = setup();
  gate.resolve();
  fire();
  await hooks.drain();
  assert.equal(stored().docs[0].editVersion, 1);
  // The workspace write has committed, but close is still waiting for its last storage call.
  const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
  app.deps.forgetWorkspace = async signal => {
    await hooks.forgetWorkspace(signal);
    waiting.resolve();
    await resume.promise;
  };
  const closing = app.onCloseRequested(11);
  await waiting.promise;
  assert.equal(stored(), undefined);
  app.state.answer = null;
  t.mock.timers.tick(5000);
  await turn();
  app.question().answer('cancel');
  await closing;
  resume.resolve();
  await turn();
  await hooks.drain();
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  assert.deepEqual(app.removed, []);
  assert.equal(stored()?.activeDocId, 'a');
  assert.equal(stored().docs[0].editVersion, 1);
});

test('returning to work lets a deferred autosave read the live document again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, started, gate, fire, hooks, stored } = setup();
  const closing = app.onCloseRequested(10);
  await started;
  app.state.answer = null;
  fire();
  t.mock.timers.tick(5000);
  await turn();
  app.ws.docs = [{ ...app.ws.docs[0], editVersion: 2 }];
  app.question().answer('cancel');
  await closing;
  gate.resolve();
  await hooks.drain();
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  assert.equal(stored().docs[0].editVersion, 2);
  assert.deepEqual(app.removed, []);
  app.ws.docs[0].editVersion = 3;
  hooks.flush();
  await hooks.drain();
  assert.equal(stored().docs[0].editVersion, 3);
});
