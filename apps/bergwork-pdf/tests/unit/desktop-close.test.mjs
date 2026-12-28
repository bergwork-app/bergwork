import { blockHost } from './block-host.mjs';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { DocumentSaveCoordinator } from '../../../../packages/pdf-editor/src/pdf-editor/persistence/document-save-coordinator.js';
import { desktop } from './desktop-fixture.mjs';

function unsaved(exportPdf) {
  const app = desktop();
  app.ws.docs[0].editVersion = 1;
  app.deps.exportRef = { current: { documentId: 'a', exportPdf } };
  return app;
}

for (const answer of ['cancel', 'save']) {
  test('typing during Save requires a fresh decision before close: ' + answer, async () => {
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    const versions = [];
    const app = unsaved(async () => {
      const doc = app.ws.docs[0], editVersion = doc.editVersion;
      versions.push(editVersion);
      started.resolve();
      await resume.promise;
      doc.savedEditVersion = editVersion;
      return { saved: true, documentId: doc.id, editVersion };
    });
    const closing = app.onCloseRequested();
    await started.promise;
    app.ws.docs[0].editVersion++;
    app.state.answer = answer;
    resume.resolve();
    await closing;
    assert.equal(app.state.questions, 2);
    assert.deepEqual(versions, answer === 'save' ? [1, 2] : [1]);
    assert.deepEqual(app.removed, answer === 'save' ? ['a'] : []);
    assert.equal(app.calls.at(-1), answer === 'save' ? 'window_close_confirmed' : 'window_close_cancelled');
  });
}

for (const [label, result] of [
  ['exception', () => { throw new Error('test'); }],
  ['write failure', () => ({ saved: false })],
  ['wrong document', () => ({ saved: true, documentId: 'other', editVersion: 1 })],
]) {
  test('close keeps the window and shows an error on ' + label, async () => {
    const app = unsaved(result);
    await app.onCloseRequested();
    assert.equal(app.calls.at(-1), 'window_close_cancelled');
    assert.equal(app.notices.at(-1)?.text, 'closeFailed');
    assert.deepEqual(app.removed, []);
  });
}

for (const keepSession of [true, false]) {
  test('workspace write failure keeps all tabs, keepSession = ' + keepSession, async () => {
    const app = desktop();
    app.state.keepSession = keepSession;
    app.deps.savePdfWorkspace = async () => false;
    app.state.answer = null;
    const close = app.onCloseRequested(1);
    await turn();
    assert.equal(app.question().title, 'recoveryFailed');
    assert.equal(app.question().choices[0].label, 'keepWorking');
    app.question().answer('cancel');
    await close;
    assert.equal(app.calls.at(-1), 'window_close_cancelled');
    assert.equal(app.ws.docs.length, 1);
    assert.deepEqual(app.removed, []);
  });
}

test('Alt+F4 returns focus to the overwrite question and the next close works', async () => {
  const app = desktop();
  app.state.answer = null;
  const writing = app.ask('Overwrite?', 'test', []);
  const first = app.question();
  await app.onCloseRequested();
  assert.equal(app.question(), first);
  assert.equal(app.state.focused, true);
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  first.answer('overwrite');
  assert.equal(await writing, 'overwrite');
  await app.onCloseRequested();
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
});

test('a change during the last workspace write keeps the session open', async () => {
  const app = desktop();
  app.state.answer = 'cancel';
  let first = true;
  app.deps.savePdfWorkspace = async () => {
    if (first) { first = false; app.ws.docs = [{ ...app.ws.docs[0], editVersion: 1 }]; }
    return true;
  };
  await app.onCloseRequested();
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  assert.equal(app.ws.docs[0].editVersion, 1);
  assert.deepEqual(app.removed, []);
});

test('closing after claim but before rehydration never publishes an empty list', async () => {
  for (const keepSession of [true, false]) {
    const app = desktop();
    app.state.keepSession = keepSession;
    app.deps.workspaceReady = false;
    app.ws.docs = [];
    let claimed = ['draft'];
    app.deps.savePdfWorkspace = next => { claimed = next.docs.map(d => d.id); return true; };
    app.deps.forgetWorkspace = () => { claimed = []; };
    await app.onCloseRequested();
    assert.deepEqual(claimed, ['draft']);
    assert.equal(app.calls.at(-1), 'window_close_confirmed');
  }
});

test('the close question blocks new file actions while its buttons stay reachable', async () => {
  const app = unsaved(() => assert.fail('Unexpected save'));
  app.state.answer = null;
  const closing = app.onCloseRequested();
  await new Promise(resolve => setImmediate(resolve));
  const source = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const begin = source.indexOf('const onFileShortcut = useStableCallback');
  const body = source.slice(begin, source.indexOf('  useEffect(', begin));
  const calls = [];
  const shortcut = Function('shell', 'action', `
    const applyPictureCropRef = { current: null };
    const useStableCallback = fn => fn, activeDoc = {}, activeSessionOpening = false, closingDocId = null, documentLoadProgress = false, passwordSavePrompt = null, carriedPrompt = null;
    const exportPdf = action, savePdfAs = action, printPdf = action, fileInputRef = { current: { click: action } };
    ${body}
    return onFileShortcut;
  `)({ desktop: app }, () => calls.push('action'));
  for (const key of ['s', 'o', 'p']) shortcut({ ctrlKey: true, key, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, []);
  assert.equal(app.surface.inert, true);
  assert.ok(!app.body.inert);
  app.question().answer('discard');
  await closing;
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
});

test('a late overwrite question cancels its operation after the final close barrier', async () => {
  const app = desktop();
  let answer;
  app.state.answer = 'overwrite';
  app.deps.savePdfWorkspace = async () => {
    answer = await app.ask('Overwrite?', 'test', []);
    return true;
  };
  await app.onCloseRequested();
  assert.equal(answer, 'cancel');
  assert.equal(app.state.questions, 0);
  assert.ok(!app.body.inert);
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
});

test('a stuck final workspace operation is aborted and cannot later drop a tab', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const operation of ['savePdfWorkspace', 'forgetWorkspace']) {
    const app = desktop();
    const stalled = Promise.withResolvers();
    let signal;
    app.state.answer = null;
    app.deps[operation] = (...args) => { signal = args.at(-1); return stalled.promise; };
    const close = app.onCloseRequested();
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(5000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(signal.aborted, false);
    assert.deepEqual(app.question().choices.map(c => c.id), ['cancel', 'wait', 'skip']);
    app.question().answer('cancel');
    await close;
    assert.equal(app.calls.at(-1), 'window_close_cancelled');
    assert.equal(signal.aborted, true);
    assert.equal(app.surface.inert, false);
    stalled.resolve(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.ws.docs.length, 1);
    assert.deepEqual(app.removed, []);
  }
});

test('a late decision after another window cancelled quit never removes this session', async () => {
  const app = unsaved(() => assert.fail('Unexpected save'));
  app.state.answer = null;
  app.state.keepSession = true;
  const close = app.onCloseRequested(21);
  await new Promise(resolve => setImmediate(resolve));
  app.state.keepSession = null;
  app.question().answer('discard');
  await close;
  assert.deepEqual(app.state.serials, [21, 21, 21]);
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  assert.deepEqual(app.removed, []);
  assert.equal(app.surface.inert, false);
});

test('a failed first IPC leaves the next close usable', async () => {
  const app = desktop();
  app.state.failAck = true;
  await app.onCloseRequested(9);
  assert.equal(app.notices.at(-1)?.text, 'closeFailed');
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  app.state.failAck = false;
  await app.onCloseRequested(10);
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
  assert.deepEqual(app.state.serials, [9, 9, 10, 10, 10]);
});

test('cleanup after a durable close can finish later without holding the window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const operation of ['runtime', 'journal']) {
    const app = desktop();
    const stalled = Promise.withResolvers();
    let pending = false;
    app.deps.noteClosedJournal = () => { pending = true; return () => { pending = false; }; };
    if (operation === 'runtime') app.deps.livePdfRuntimeRef.current.close = () => stalled.promise;
    else app.deps.clearClosedJournal = () => stalled.promise;
    const close = app.onCloseRequested();
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.calls.at(-1), 'window_close_confirmed');
    await close;
    assert.equal(pending, true);
    stalled.resolve(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending, false);
  }
});

test('a concurrent export finishing after Discard can still ask its own question', async () => {
  const app = unsaved(() => assert.fail('Unexpected save'));
  const coordinator = new DocumentSaveCoordinator();
  app.deps.documentSaveCoordinator = coordinator;
  app.state.answer = null;
  const close = app.onCloseRequested(12);
  await new Promise(resolve => setImmediate(resolve));
  const writing = Promise.withResolvers();
  const saved = coordinator.run('a', 'pdf', async () => {
    await writing.promise;
    return app.ask('Overwrite?', 'test', []);
  });
  app.question().answer('discard');
  await new Promise(resolve => setImmediate(resolve));
  writing.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.question()?.title, 'Overwrite?');
  assert.ok(!app.body.inert);
  app.question().answer('cancel');
  assert.equal(await saved, 'cancel');
  await close;
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
});

const turn = () => new Promise(resolve => setImmediate(resolve));

for (const stuck of ['pdf', 'ui', 'retiring']) {
  test('after ACK, keep working while still waiting for ' + stuck, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const app = desktop(), stall = Promise.withResolvers();
    app.state.answer = null;
    const queue = app.deps.documentSaveCoordinator = new DocumentSaveCoordinator();
    if (stuck === 'pdf') queue.run('a', 'pdf', () => stall.promise);
    if (stuck === 'ui') app.deps.livePdfRuntimeRef.current.pendingUiPersistence = new Set([stall.promise]);
    if (stuck === 'retiring') app.deps.retiringPdfRuntimeClosures.set('b', stall.promise);
    const close = app.onCloseRequested(9);
    await turn();
    t.mock.timers.tick(120_000);
    await turn();
    await app.onCloseRequested(9);
    const prompt = app.question();
    assert.equal(prompt?.choices[0].id, 'cancel');
    assert.equal(prompt.choices[0].label, 'keepWorking');
    assert.equal(app.state.focused, true);
    assert.deepEqual(app.calls, ['window_close_answered']);
    prompt.answer('cancel');
    await close;
    assert.equal(app.surface.inert, false);
    assert.equal(app.calls.at(-1), 'window_close_cancelled');
    if (stuck === 'pdf') assert.equal(queue.isPending('a'), true);
    stall.resolve();
    app.deps.livePdfRuntimeRef.current.pendingUiPersistence?.clear();
    app.deps.retiringPdfRuntimeClosures.clear();
    await turn();
    assert.deepEqual(app.removed, []);
    assert.deepEqual(app.state.serials, [9, 9]);
    await app.onCloseRequested(10);
    assert.equal(app.calls.at(-1), 'window_close_confirmed');
  });
}

test('a late permission dialog takes precedence over progress without cancelling the export', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = desktop(), stall = Promise.withResolvers();
  app.state.answer = null;
  const queue = app.deps.documentSaveCoordinator = new DocumentSaveCoordinator();
  const saved = queue.run('a', 'pdf', async () => {
    await stall.promise;
    return app.ask('Overwrite?', 'test', []);
  });
  const close = app.onCloseRequested(11);
  await turn();
  t.mock.timers.tick(5000);
  await turn();
  const old = app.question();
  assert.ok(old.progress);
  stall.resolve();
  await turn();
  old.answer('cancel');
  assert.equal(app.question().title, 'Overwrite?');
  app.question().answer('overwrite');
  assert.equal(await saved, 'overwrite');
  await close;
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
});

test('returning to work lets a started export finish without saving the next tab or closing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stall = Promise.withResolvers();
  let writes = 0;
  const app = unsaved(async () => {
    writes++;
    await stall.promise;
    app.ws.docs[0].savedEditVersion = 1;
    return { saved: true, documentId: 'a', editVersion: 1 };
  });
  app.ws.docs.push({ id: 'b', name: 'b.pdf', editVersion: 1 });
  const close = app.onCloseRequested(12);
  await turn();
  app.state.answer = null;
  t.mock.timers.tick(5000);
  await turn();
  app.question().answer('cancel');
  await close;
  stall.resolve();
  await turn();
  assert.equal(writes, 1);
  assert.equal(app.ws.activeDocId, 'a');
  assert.equal(app.ws.docs.length, 2);
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
});

test('waiting for a slow draft save continues the same write after one successful file export', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let writes = 0, exports = 0;
  const app = unsaved(async () => {
    exports++;
    app.ws.docs[0].savedEditVersion = 1;
    return { saved: true, documentId: 'a', editVersion: 1 };
  });
  app.state.keepSession = true;
  app.deps.savePdfWorkspace = (_, signal) => new Promise(resolve => {
    writes++;
    setTimeout(() => resolve(!signal.aborted), 6000);
  });
  const close = app.onCloseRequested(1);
  await turn();
  app.state.answer = null;
  t.mock.timers.tick(5000);
  await turn();
  assert.equal(app.question().body, 'recoveryWarning');
  app.question().answer('wait');
  await turn();
  t.mock.timers.tick(1000);
  await close;
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
  assert.equal(app.state.skipped, false);
  assert.deepEqual([writes, exports], [1, 1]);
});

for (const slow of [true, false]) {
  test('explicitly skip draft storage after discard, slow = ' + slow, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const app = unsaved(() => assert.fail('Unexpected export'));
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    app.state.answer = 'discard';
    app.deps.savePdfWorkspace = (_, signal) => { started.resolve(signal); return gate.promise; };
    const close = app.onCloseRequested(10);
    const signal = await started.promise;
    app.state.answer = null;
    if (slow) t.mock.timers.tick(5000);
    else gate.resolve(false);
    await turn();
    assert.equal(app.question().body, 'recoveryWarning');
    assert.equal(app.question().choices[0].id, 'cancel');
    app.question().answer('skip');
    await close;
    assert.equal(signal.aborted, true);
    assert.equal(app.state.skipped, true);
    assert.equal(app.calls.at(-1), 'window_close_confirmed');
    gate.resolve(true);
    await turn();
    assert.deepEqual(app.removed, []);
  });
}

test('skipping a failed draft save cannot approve changes made since the question', async () => {
  const app = desktop();
  app.state.answer = null;
  app.deps.savePdfWorkspace = async () => false;
  const close = app.onCloseRequested(2);
  await turn();
  app.ws.docs[0].editVersion++;
  app.question().answer('skip');
  await turn();
  assert.ok(app.question().choices.some(choice => choice.id === 'save'));
  app.question().answer('cancel');
  await close;
  assert.equal(app.calls.at(-1), 'window_close_cancelled');
  assert.deepEqual(app.removed, []);
});

test('ordinary Ctrl+S and closing a saved window need no prompt and no timer tick', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = desktop();
  app.state.answer = null;
  app.state.keepSession = true;
  let writes = 0, prompts = 0;
  let stamp = { size: 8, modifiedMs: 3, revision: 'start' };
  const path = '/A/plan.pdf';
  const blocks = blockHost();
  globalThis.__TAURI__ = { core: { invoke: async (command, args, options) => {
    if (command === 'file_stamp') return stamp;
    const answer = await blocks.invoke(command, args, options);
    if (answer !== undefined) return answer;
    assert.equal(command, 'write_file');
    assert.equal(decodeURIComponent(options.headers['x-bergwork-path']), path);
    assert.deepEqual(JSON.parse(options.headers['x-bergwork-expected']), stamp);
    assert.equal(new TextDecoder().decode(blocks.contents(options)), 'newbytes');
    writes++;
    stamp = { size: 8, modifiedMs: writes + 3, revision: 'w' + writes };
    return stamp;
  } } };
  t.after(() => { delete globalThis.__TAURI__; });
  const native = await import('../../web/src/native-files.js?ordinary-close');
  native.setOverwritePrompt(() => { prompts++; return true; });
  const handle = native.fileHandle(path, stamp, true);
  const source = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const begin = source.indexOf('const onFileShortcut = useStableCallback');
  const shortcut = Function('shell', 'exportPdf', `
    const applyPictureCropRef = { current: null };
    const useStableCallback = fn => fn, activeDoc = {}, activeSessionOpening = false, closingDocId = null, documentLoadProgress = false, passwordSavePrompt = null, carriedPrompt = null;
    ${source.slice(begin, source.indexOf('  useEffect(', begin))}
    return onFileShortcut;
  `)({ desktop: app }, async () => {
    const out = await handle.createWritable();
    await out.write('newbytes');
    await out.close();
  });
  for (let i = 0; i < 20; i++) {
    shortcut({ key: 's', ctrlKey: true, preventDefault() {}, stopPropagation() {} });
    for (let wait = 0; wait < 50 && writes <= i; wait++) await turn();
    await turn();
  }
  assert.equal(writes, 20);
  assert.equal(prompts, 0);
  const close = app.onCloseRequested(9);
  await turn();
  assert.equal(app.calls.at(-1), 'window_close_confirmed');
  assert.equal(app.state.questions, 0);
  await close;
});
