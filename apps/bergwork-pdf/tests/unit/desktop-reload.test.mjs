import test from 'node:test';
import assert from 'node:assert/strict';
import { queueFormValue } from '../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';
import { keepRefusedText } from '../../../../packages/pdf-editor/src/pdf-editor/model/refused-changes.js';
import { changed, desktop, file } from './desktop-fixture.mjs';

for (const [label, change] of [
  ['a committed change', ({ ws }) => { ws.docs[0].editVersion++; }],
  ['typing in the focused field', ({ deps }) => { deps.hasPendingInput = () => true; }],
  ['a queued commit', ({ deps }) => { deps.livePdfRuntimeRef.current.pendingCommits = new Set([1]); }],
  ['a pending object edit', ({ deps }) => { deps.livePdfRuntimeRef.current.pendingObjectEdits = new Map([['x', 1]]); }],
  ['a running save', ({ deps }) => { deps.documentSaveCoordinator.isPending = () => true; }],
]) {
  test('reload keeps the original and journal after ' + label + ' during parsing', async () => {
    const app = desktop();
    const { done } = await app.start();
    change(app);
    app.finish();
    await done;
    assert.deepEqual(app.removed, []);
    assert.deepEqual(app.ws.docs.map(doc => doc.id), ['a']);
    assert.equal(app.notices.at(-1)?.text, 'changed');
    assert.ok(app.notices.at(-1)?.reload);
  });
}

for (const [label, change] of [
  ['the document was closed', ({ ws }) => { ws.docs = []; }],
  ['Save as changed the path', ({ ws }) => { ws.docs[0].nativeFile = { path: '/B/a.pdf', stamp: changed }; }],
  ['the file changed again', ({ state }) => { state.disk = { ...changed, modifiedMs: 3 }; }],
]) {
  test('reload stops when ' + label, async () => {
    const app = desktop();
    const { done } = await app.start();
    change(app);
    app.finish();
    await done;
    assert.deepEqual(app.removed, []);
    assert.ok(!app.ws.docs.some(doc => doc.id === 'b'));
    assert.ok(!app.notices.some(notice => notice.text === 'reloaded'));
  });
}

test('overlapping checks replace once, preserving the current tab and the exact native binding', async () => {
  const app = desktop();
  const { done } = await app.start();
  app.ws.docs.unshift({ id: 'other', editVersion: 0 });
  app.ws.activeDocId = 'other';
  await app.checkFiles();
  app.finish();
  await done;
  assert.deepEqual(app.removed, ['a']);
  assert.deepEqual(app.ws.docs.map(doc => doc.id), ['other', 'b']);
  assert.equal(app.ws.docs[1].nativeFile, file);
  assert.equal(app.ws.activeDocId, 'other');
  assert.equal(app.notices.at(-1)?.text, 'reloaded');
});

test('explicit reload authorizes only the edits shown before confirmation', async () => {
  const app = desktop();
  app.ws.docs[0].editVersion = 2;
  app.state.answer = 'reload';
  await app.checkFiles();
  await app.checkFiles();
  const question = app.notices.at(-1);
  const done = question.reload();
  await app.opening;
  app.ws.docs[0].editVersion++;
  app.finish();
  await done;
  assert.deepEqual(app.removed, []);
  assert.equal(app.notices.at(-1)?.text, 'changed');
  await app.notices.at(-1).reload();
  assert.deepEqual(app.removed, ['a']);
});

for (const kind of ['queued form', 'kept text']) {
  function change(app, value) {
    const doc = app.ws.docs[0];
    if (kind === 'queued form') {
      app.ws.docs = [{ ...doc, pendingFormValues: queueFormValue(doc.pendingFormValues, { name: 'field' }, value) }];
    } else {
      const entries = keepRefusedText(app.deps.heldText('a'), { key: 'line', documentId: 'a', draftText: value, retry: {} });
      app.deps.heldText = () => entries;
    }
    assert.equal(app.ws.docs[0].editVersion, 0);
  }

  test('explicit reload asks again after new ' + kind + ' without an edit version change', async () => {
    const app = desktop();
    change(app, 'before');
    app.state.answer = 'reload';
    await app.checkFiles();
    await app.checkFiles();
    const done = app.notices.at(-1).reload();
    await app.opening;
    change(app, 'after');
    app.finish();
    await done;
    assert.deepEqual(app.removed, []);
    assert.equal(app.notices.at(-1)?.text, 'changed');
    await app.notices.at(-1).reload();
    assert.deepEqual(app.removed, ['a']);
  });

  test('close asks again after new ' + kind + ' without an edit version change', async () => {
    const app = desktop();
    change(app, 'before');
    app.state.answer = null;
    const closing = app.onCloseRequested();
    await new Promise(resolve => setImmediate(resolve));
    change(app, 'after');
    app.state.answer = 'cancel';
    app.question().answer('discard');
    await closing;
    assert.equal(app.state.questions, 2);
    assert.deepEqual(app.removed, []);
    assert.equal(app.calls.at(-1), 'window_close_cancelled');
  });
}

test('Keep after a failed reload suppresses only that disk version', async () => {
  const app = desktop();
  let attempts = 0;
  app.deps.loadPdfFile = async () => { attempts++; throw new Error('test'); };
  await app.checkFiles();
  await app.checkFiles();
  assert.equal(app.notices.at(-1)?.text, 'reloadFailed');
  app.notices.at(-1).keep();
  await app.checkFiles();
  await app.checkFiles();
  assert.equal(attempts, 1);
  app.state.disk = { ...changed, modifiedMs: 99 };
  app.ws.docs[0].editVersion++;
  await app.checkFiles();
  await app.checkFiles();
  assert.equal(app.notices.at(-1)?.text, 'changed');
});

test('two checks between writing the file and accepting its stamp are not an outside change', async () => {
  const app = desktop();
  app.ws.docs[0].editVersion = 2;
  app.deps.documentSaveCoordinator.isPending = () => true;
  await app.checkFiles();
  await app.checkFiles();
  assert.deepEqual(app.notices, []);
  app.ws.docs[0].nativeFile = file;
  app.deps.documentSaveCoordinator.isPending = () => false;
  await app.checkFiles();
  assert.deepEqual(app.notices, []);
  // A later outside write still needs the ordinary warning, also with the same size.
  app.state.disk = { ...changed, modifiedMs: 3 };
  await app.checkFiles();
  await app.checkFiles();
  assert.deepEqual(app.notices.map(item => item.text), ['changed']);
});
