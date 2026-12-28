import { readFileSync } from 'node:fs';
import { desktop } from './desktop-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanDesktopWindows } from '../../web/src/editor.ts';

test('a failed scan or host query skips restore, a successful one still opens the other windows', async () => {
  const yes = async () => true;
  const fail = async () => { throw new Error('unavailable'); };
  const bundle = { claimDesktopWorkspaces: async () => ['other'] };
  assert.deepEqual(await scanDesktopWindows(yes, bundle), ['other']);
  assert.deepEqual(await scanDesktopWindows(async () => false, bundle), []);
  assert.equal(await scanDesktopWindows(fail, bundle), null);
  assert.equal(await scanDesktopWindows(yes, { claimDesktopWorkspaces: fail }), null);
});

test('a stuck scan times out and cancels any late move', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const start = Promise.withResolvers();
  const scanning = scanDesktopWindows(async () => true, {
    claimDesktopWorkspaces: signal => { start.resolve(signal); return new Promise(() => {}); },
  });
  const signal = await start.promise;
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(5_000);
  assert.equal(await scanning, null);
  assert.equal(signal.aborted, true);
});

const shell = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
function unavailableWorkspace(app, hangs) {
  const request = {};
  const store = Function('indexedDB', `
    const PDF_WORKSPACE_DB = 'test', PDF_WORKSPACE_DB_VERSION = 1;
    ${shell.slice(shell.indexOf('let pdfWorkspaceDbPromise'), shell.indexOf('async function pdfWorkspaceStore'))}
    return { openPdfWorkspaceDb, available: () => typeof workspaceStorageAvailable !== "function" || workspaceStorageAvailable() };
  `)({ open: () => request });
  app.deps.workspaceStorageAvailable = store.available;
  app.deps.savePdfWorkspace = async () => store.openPdfWorkspaceDb().then(() => true, () => false);
  void store.openPdfWorkspaceDb().catch(() => {});
  if (!hangs) request.onerror();
  app.state.keepSession = true;
}

for (const hangs of [true, false]) {
  for (const action of ['empty', 'saved', 'save', 'discard', 'cancel']) {
    test('last window with ' + (hangs ? 'stalled' : 'failed') + ' IndexedDB.open, ' + action, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const app = desktop();
      const doc = app.ws.docs[0];
      if (action === 'empty') app.ws.docs = [];
      if (action !== 'saved' && action !== 'empty') doc.editVersion++;
      app.state.answer = action;
      app.deps.exportRef = { current: { documentId: 'a', exportPdf: async () => {
        doc.savedEditVersion = doc.editVersion;
        return { saved: true, documentId: 'a', editVersion: doc.editVersion };
      } } };
      unavailableWorkspace(app, hangs);
      const closing = app.onCloseRequested();
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(5_000);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(app.calls.at(-1), action === 'cancel' ? 'window_close_cancelled' : 'window_close_confirmed');
      assert.equal(app.state.questions, doc.editVersion ? 1 : 0);
      assert.equal(doc.savedEditVersion === 1, action === 'save');
      assert.deepEqual(app.removed, []);
      await closing;
    });
  }
}
