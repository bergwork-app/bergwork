import { t as tr, locale as pdfLocale, fmt } from '../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import test from 'node:test';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DocumentSaveCoordinator } from '../../../../packages/pdf-editor/src/pdf-editor/persistence/document-save-coordinator.js';
import { isInvoiceData } from '../../../../packages/pdf-editor/src/pdf-editor/model/carried-content.js';
import { redactedPartsOf, titleWithoutRedacted } from '../../../../packages/pdf-editor/src/pdf-editor/model/redacted-remains.js';
import { withSentFile } from '../../web/src/blocks.js';
import { desktop } from './desktop-fixture.mjs';

const shell = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const body = (from, to) => shell.slice(shell.indexOf(from), shell.indexOf(to, shell.indexOf(from)));
const noop = () => {};

/** `ask`: the document is redacted and carries a file; `ask(prompt)` gets the question of the real confirmCarriedContent.
 * `marks`: how many redactions of another program wait in it; `gone`: the words an export takes out. */
export function exportActions({ pick, settle, handles, host = {}, share, ask, marks = 0, gone = [], attached = !marks && !gone.length, bookmarks, nativeFile, pictures }) {
  const activeDoc = { id: 'a', name: 'a.pdf', editVersion: 1, pages: pictures ? [{ id: 'p1' }, { id: 'p2' }] : [], ...(bookmarks ? { bookmarks } : {}), ...(nativeFile ? { nativeFile } : {}) };
  const errors = [];
  const env = {
    tr, pdfLocale, fmt,
    activeDoc, useCallback: f => f, liveRuntimeSafetyState: () => ({}), livePdfRuntimeRef: { current: null },
    nativeSaveHandlesRef: { current: handles }, documentSaveCoordinator: new DocumentSaveCoordinator(),
    blockedSaveNotices: { current: new Map() }, unpackedExports: new WeakSet(),
    document: { documentElement: { lang: 'en' } }, window: { showSaveFilePicker: pick, setTimeout, clearTimeout },
    invoiceNoticeShown: { current: new Set() }, isInvoiceData, rootRef: {}, requireValidPdfPropertyInputs: noop,
    requireNoPendingText: noop, stripExt: s => s.slice(0, -4), shell: { desktop: host, share }, nextFrame: noop, waitForStyleInputs: noop,
    pageStructureTailRef: {}, requireLiveRuntimeReadyForDocument: noop, settleCommitsForFile: settle, settleQueuedFormValues: noop,
    workspaceSnapshotRef: { current: { activeDocId: activeDoc.id, docs: [activeDoc] } }, mayReturnOriginalPdf: async () => true,
    marksAgreed: { current: new Set() }, hasFormValueChanges: () => false, waitingMarksOfDocument: async () => marks, redactedFromDocument: async () => ({ texts: gone, pictures: [] }),
    redactedTextsOfBytes: { get: () => gone }, redactedTexts: () => [], rememberedRedactedTexts: () => [], redactedPartsOf, titleWithoutRedacted,
    getLatestWorkspaceDocument: id => env.workspaceSnapshotRef.current.docs.find(doc => doc.id === id), normalizeBookmarks: items => items, buildPdfOutlineItems: async () => [],
    buildEditedPdfExport: async () => ({ bytes: new Uint8Array([0]), ...(pictures ? { report: { summary: { samePictures: pictures } } } : {}) }), showToast: noop, nameChangesLeftOut: noop,
    setDocs: fn => { env.workspaceSnapshotRef.current.docs = fn(env.workspaceSnapshotRef.current.docs); },
    userFacingError: e => errors.push(e.message),
    confirmPasswordSave: async () => true, hasRedactionMarks: () => Boolean(ask), useStableCallback: f => f, carriedPrompt: null,
    carriedContentKept: { current: new Map() }, setCarriedPrompt: prompt => { if (prompt) ask(prompt); },
    carriedContentOfDocument: async doc => ({ attachments: doc.attachmentsRemovedOnExport || !attached ? [] : [{ key: 'k', name: 'factur-x.xml' }], properties: [], unread: false }),
    updateDoc: (id, change) => { env.setDocs(docs => docs.map(doc => (doc.id === id ? { ...change(doc), editVersion: doc.editVersion + 1 } : doc))); return true; },
  };
  const actions = Function(...Object.keys(env), [
    body('function nativeSavePickerAvailable()', '// The record without the refused entries'),
    body('  const confirmCarriedContent = useStableCallback', '  // Read ahead, so that Save'),
    body('  const performPdfExport = useCallback', '  // Prints the document as it is now'),
    body('  const savePdfAs = useCallback', '  // The same document in several browser tabs'),
    'return { savePdfAs, exportPdf };',
  ].join('\n'))(...Object.values(env));
  return { ...actions, errors, env };
}

test('Save as publishes a new handle only after the write succeeds', async () => {
  const writes = [];
  let fail = true;
  const handle = id => ({ createWritable: () => ({ write: noop, close: () => writes.push(id) }) });
  const handles = new Map([['a:pdf', handle('A')]]);
  const app = exportActions({ pick: () => handle('B'), settle: () => { if (fail) throw new Error('test'); }, handles });
  assert.equal((await app.savePdfAs()).saved, false);
  assert.deepEqual(app.errors, ['test']);
  fail = false;
  assert.equal((await app.exportPdf()).saved, true);
  await app.savePdfAs();
  await app.exportPdf();
  assert.deepEqual(writes, ['A', 'B', 'B']);
});

test('sharing and saving the same document can finish in either order', { timeout: 5000 }, async () => {
  for (const shareFirst of [true, false]) {
    const stalled = Promise.withResolvers();
    const started = Promise.withResolvers();
    const events = [];
    let first = true;
    const handle = { createWritable: () => ({ write: noop, close: () => events.push('saved') }) };
    const handles = new Map([['a:pdf', handle]]);
    const app = exportActions({
      pick: () => assert.fail('Unexpected picker'), handles,
      settle: () => { if (first) { first = false; started.resolve(); return stalled.promise; } },
      share: { send(name, pdf) { events.push([name, pdf.type]); } },
    });
    const slow = app.exportPdf({ share: shareFirst });
    // Save first waits for a picker. Make the intended operation reach the gate first.
    await started.promise;
    const fast = app.exportPdf({ share: !shareFirst });
    assert.notEqual(fast, slow);
    const quick = await fast;
    stalled.resolve();
    const late = await slow;
    const [shared, saved] = shareFirst ? [late, quick] : [quick, late];
    assert.deepEqual(events, shareFirst ? ['saved', ['a.pdf', 'application/pdf']] : [['a.pdf', 'application/pdf'], 'saved']);
    assert.equal(shared.shared, true);
    assert.equal(shared.saved, false);
    assert.equal(saved.saved, true);
    assert.equal(handles.get('a:pdf'), handle);
    assert.deepEqual(app.errors, []);
  }
});

test('Save PDF and close requires a verified Android write', async () => {
  const android = readFileSync(new URL('../../web/src/android-files.ts', import.meta.url), 'utf8');
  const source = stripTypeScriptTypes(android.slice(android.indexOf('interface Incoming')).replaceAll('export ', ''));
  for (const verified of [false, undefined, true, 'cancelled']) {
    const handle = Function('invoke', 'navigator', 'withSentFile', source + '\nreturn documentHandle("sample.pdf");')(
      async command => {
        if (command === 'begin_transfer') return 'test';
        if (command !== 'android_save') return;
        if (verified === 'cancelled') throw new Error('cancelled');
        return { uri: 'content://test/a', name: 'sample.pdf', stamp: '8:0:test', verified };
      }, { language: 'de' }, withSentFile);
    const removed = [], handles = new Map();
    const app = exportActions({ pick: () => handle, settle: noop, handles });
    const env = { ...app.env, exportPdf: app.exportPdf, closingDocId: 'a', closeAfterWrite: { current: null }, setCloseAction: noop,
      discardAndCloseDoc: id => removed.push(id) };
    const close = Function(...Object.keys(env), body('  const saveAndCloseDocument =', '  const confirmDownloadedDocumentClose =')
      + 'return saveAndCloseDocument;')(...Object.values(env));
    await close();
    assert.equal(env.closeAfterWrite.current, null);
    assert.deepEqual(removed, verified === true ? ['a'] : []);
    assert.equal(app.env.workspaceSnapshotRef.current.docs[0].savedEditVersion, verified === true ? 1 : undefined);
    assert.equal(handles.has('a:pdf'), verified === true);
    if (verified === 'cancelled') assert.deepEqual(app.errors, []);
    if (!verified) assert.match(app.errors[0], /nicht bestätigt/);
  }
});

test('a page range waits for Android and never marks the original as saved', async () => {
  for (const confirmed of [false, true]) {
    const handles = new Map(), dialog = Promise.withResolvers(), opened = Promise.withResolvers();
    const app = exportActions({ handles, settle: noop, pick: () => assert.fail('must not save the original') });
    app.env.shell.download = (blob, name) => { opened.resolve(name); return dialog.promise; };
    const exportDone = app.exportPdf({ pages: [{ id: 'p' }], suffix: 'pages' });
    assert.equal(await Promise.race([opened.promise, exportDone]), 'a-pages.pdf');
    dialog.resolve(confirmed);
    const result = await exportDone;
    assert.equal(result.downloaded, confirmed);
    assert.equal(result.cancelled, !confirmed);
    assert.equal(result.saved, false);
    assert.equal(handles.size, 0);
    assert.equal(app.env.workspaceSnapshotRef.current.docs[0].savedEditVersion, undefined);
    assert.deepEqual(app.errors, []);
  }
});

test('after the question about attached files, Save still writes to the chosen file, and Cancel to none', async () => {
  const writes = [], order = [];
  const handle = id => ({ name: `${id}.pdf`, createWritable: () => ({ write: noop, close: () => writes.push(id) }) });
  const handles = new Map([['a:pdf', handle('A')]]);
  let answer = 'cancel';
  const app = exportActions({ settle: noop, handles, pick: () => { order.push('picker'); return handle('B'); },
    ask: prompt => { order.push('question'); assert.equal(prompt.attachments[0].name, 'factur-x.xml'); queueMicrotask(() => prompt.resolve(answer)); } });
  assert.equal((await app.exportPdf()).cancelled, true);
  assert.equal((await app.savePdfAs()).cancelled, true);
  assert.deepEqual([writes, order], [[], ['question', 'question']]);
  answer = 'keep';
  assert.equal((await app.exportPdf()).saved, true);
  assert.deepEqual(writes, ['A']);
  answer = 'remove';
  app.env.carriedContentKept.current.clear();
  order.length = 0;
  assert.equal((await app.savePdfAs()).saved, true);
  assert.deepEqual([writes, order], [['A', 'B'], ['question', 'picker']]);
  assert.equal(app.env.workspaceSnapshotRef.current.docs[0].attachmentsRemovedOnExport, 'all');
  // Later saves go on in the file chosen after the question, without asking again.
  assert.equal((await app.exportPdf()).saved, true);
  assert.deepEqual([writes, order], [['A', 'B', 'B'], ['question', 'picker']]);
  assert.deepEqual(app.errors, []);
});

test('marks of another program: asked once, a copy leaves the file alone, and a picker closed without a choice asks again', async () => {
  for (const answer of ['copy', 'apply', 'cancel']) {
    const writes = [], order = [], suggested = [];
    const handle = id => ({ name: `${id}.pdf`, createWritable: () => ({ write: noop, close: () => writes.push(id) }) });
    let closed = answer === 'copy';
    const app = exportActions({ settle: noop, handles: new Map([['a:pdf', handle('A')]]), marks: 3,
      pick: options => { order.push('picker'); suggested.push(options.suggestedName); if (closed) { closed = false; throw Object.assign(new Error('closed'), { name: 'AbortError' }); } return handle('B'); },
      ask: prompt => { order.push('question'); assert.deepEqual([prompt.marks, prompt.inPlace], [3, true]); queueMicrotask(() => prompt.resolve(answer)); } });
    const first = await app.exportPdf();
    assert.equal(first.saved, answer === 'apply');
    assert.deepEqual(writes, answer === 'apply' ? ['A'] : []);
    await app.exportPdf();
    await app.exportPdf();
    assert.deepEqual([writes, order], {
      copy: [['B', 'B'], ['question', 'picker', 'question', 'picker']], apply: [['A', 'A', 'A'], ['question']], cancel: [[], ['question', 'question', 'question']],
    }[answer]);
    if (answer === 'copy') assert.deepEqual(suggested, ['a-redacted.pdf', 'a-redacted.pdf']);
    assert.deepEqual(app.errors, []);
  }
});

test('after marks were applied in a copy, Ctrl+S writes the copy and never the original: at once, after a closed dialog and after a restart', async () => {
  const writes = [], questions = [];
  const file = path => ({ name: path.split('/').pop(), nativeFile: { path }, createWritable: () => ({ write: noop, close: () => writes.push(path) }) });
  const host = { saveHandle: nativeFile => (nativeFile ? file(nativeFile.path) : null) };
  let picker = () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); };
  const open = nativeFile => exportActions({ settle: noop, handles: new Map(), host, marks: 2, nativeFile, pick: () => picker(),
    ask: prompt => { questions.push(prompt.inPlace); queueMicrotask(() => prompt.resolve('copy')); } });
  let app = open({ path: '/A/original.pdf' });
  assert.equal((await app.exportPdf()).cancelled, true);
  assert.equal((await app.exportPdf()).cancelled, true);
  assert.deepEqual([writes, questions], [[], [true, true]], 'a closed dialog writes nothing and leaves the question open');
  picker = () => file('/A/original-redacted.pdf');
  assert.equal((await app.exportPdf()).saved, true);
  app.env.updateDoc('a', doc => ({ ...doc }));
  assert.equal((await app.exportPdf()).saved, true);
  assert.deepEqual([writes, questions.length], [['/A/original-redacted.pdf', '/A/original-redacted.pdf'], 3]);
  // The next session knows the document only by what was stored with it.
  app = open(app.env.workspaceSnapshotRef.current.docs[0].nativeFile);
  await app.exportPdf();
  await app.exportPdf();
  assert.deepEqual([...new Set(writes)], ['/A/original-redacted.pdf']);
  assert.deepEqual(app.errors, []);
});

test('a bookmark with the redacted words is asked about before the file is written, and written without them', async () => {
  for (const answer of ['remove', 'keep', 'cancel']) {
    const writes = [], asked = [];
    const handles = new Map([['a:pdf', { name: 'a.pdf', createWritable: () => ({ write: noop, close: () => writes.push('A') }) }]]);
    const app = exportActions({ settle: noop, handles, gone: ['Hans Müller'], bookmarks: [{ id: '1', title: 'Akte Müller' }, { id: '2', title: 'Anhang' }],
      pick: () => assert.fail('no picker'), ask: prompt => { asked.push(prompt.bookmarks.map(item => item.title)); queueMicrotask(() => prompt.resolve(answer)); } });
    const result = await app.exportPdf();
    assert.equal(result.saved, answer !== 'cancel');
    assert.deepEqual([asked, writes], [[['Akte Müller']], answer === 'cancel' ? [] : ['A']]);
    assert.deepEqual(app.env.workspaceSnapshotRef.current.docs[0].bookmarks.map(item => item.title), [answer === 'remove' ? 'Akte' : 'Akte Müller', 'Anhang']);
    if (answer !== 'cancel') { await app.exportPdf(); assert.equal(asked.length, 1, 'not asked again'); }
    assert.deepEqual(app.errors, []);
  }
});

test('a redacted picture another page still shows is told before the file is written, once', async () => {
  for (const answer of ['keep', 'cancel']) {
    const writes = [], asked = [];
    const handles = new Map([['a:pdf', { name: 'a.pdf', createWritable: () => ({ write: noop, close: () => writes.push('A') }) }]]);
    const app = exportActions({ settle: noop, handles, pictures: [1], attached: false, pick: () => assert.fail('no picker'),
      ask: prompt => { asked.push(prompt.pictures); queueMicrotask(() => prompt.resolve(answer)); } });
    const first = await app.exportPdf();
    assert.deepEqual([first.saved, app.errors], [answer === 'keep', []]);
    await app.exportPdf();
    assert.deepEqual([asked, writes], answer === 'keep' ? [[[1]], ['A', 'A']] : [[[1], [1]], []]);
    assert.deepEqual(app.errors, []);
  }
});

for (const answer of ['cancel', 'remove']) {
  test(`closing the window while the question about attached files is open loses nothing: ${answer}`, async () => {
    const writes = [], asked = Promise.withResolvers();
    const handles = new Map([['a:pdf', { name: 'a.pdf', createWritable: () => ({ write: noop, close: () => writes.push('A') }) }]]);
    const save = exportActions({ pick: () => assert.fail('Unexpected picker'), settle: noop, handles, ask: asked.resolve });
    const app = desktop();
    app.ws.docs = [{ ...save.env.activeDoc, nativeFile: app.ws.docs[0].nativeFile }];
    save.env.workspaceSnapshotRef.current = app.ws;
    app.deps.documentSaveCoordinator = save.env.documentSaveCoordinator;
    app.deps.exportRef = { current: { documentId: 'a', exportPdf: save.exportPdf } };
    // Ctrl+S, the question is open; then the window is closed and "Save" chosen there.
    const saving = save.exportPdf();
    const prompt = await asked.promise;
    const closing = app.onCloseRequested();
    await new Promise(resolve => setImmediate(resolve));
    assert.notEqual(app.calls.at(-1), 'window_close_confirmed', 'the window waits for the answer');
    assert.deepEqual([writes, app.removed, app.ws.docs.length], [[], [], 1]);
    prompt.resolve(answer);
    const result = await saving;
    await closing;
    if (answer === 'cancel') {
      assert.equal(result.cancelled, true);
      assert.deepEqual([writes, app.removed, app.ws.docs.length], [[], [], 1]);
      assert.equal(app.calls.at(-1), 'window_close_cancelled');
    } else {
      assert.ok(writes.length >= 1 && writes.every(id => id === 'A'));
      assert.equal(app.calls.at(-1), 'window_close_confirmed');
    }
  });
}

test('a redacted copy targeting the open original never gets its overwrite permission', async () => {
  const nativeFile = { path: '/A/original.pdf', bindingVersion: 1 };
  let owner, writes = 0;
  const app = exportActions({
    nativeFile, handles: new Map(), settle: noop, marks: 2,
    host: { saveHandle: () => ({ nativeFile }) },
    ask: prompt => queueMicrotask(() => prompt.resolve('copy')),
    pick: options => {
      owner = options.nativeFile;
      if (owner?.path !== nativeFile.path) throw new DOMException('Closed after the open-file warning', 'AbortError');
      return { createWritable: () => ({ write: () => writes++, close: noop }) };
    },
  });
  assert.equal((await app.exportPdf()).cancelled, true);
  assert.equal(owner, null);
  assert.equal(writes, 0);
});

test('Save as identifies only its own bound PDF to the picker', async () => {
  const nativeFile = { path: '/A/plan.pdf', bindingVersion: 1 };
  let owner;
  const app = exportActions({
    nativeFile, handles: new Map(), settle: noop,
    pick: options => { owner = options.nativeFile; return { createWritable: () => ({ write: noop, close: noop }) }; },
  });
  assert.equal((await app.savePdfAs()).saved, true);
  assert.equal(owner, nativeFile);
});
