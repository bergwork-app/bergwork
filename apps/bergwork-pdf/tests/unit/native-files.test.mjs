import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openMemoryNotice } from '../../web/src/memory.js';
import { BLOCK, blockHost } from './block-host.mjs';

const shell = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const sameFile = Function('asUint8Array', shell.slice(shell.indexOf('function sameBytes('),
  shell.indexOf('async function loadPdfFile(')) + '\nreturn openDocumentWithSameFile;')(bytes => bytes);
const restoredFile = Function('asUint8Array', shell.slice(shell.indexOf('function sameBytes('),
  shell.indexOf('async function loadPdfFile(')) + '\nreturn restoredDocumentOfFile;')(bytes => bytes);
const paths = ['/A/plan.pdf', '/B/plan.pdf'];
const stamps = paths.map((_, i) => ({ modifiedMs: i + 1, size: 6 }));

// The native side and DOM are local to this test process. Make DataTransfer return fresh Files.
async function host(t, { launch = [], reverse = false, readOnly = false, changeInQueue = false, missingStamp = false, writeError, savePaths, openTarget } = {}) {
  const events = {}, writes = [], opened = [], saveDialogs = [];
  const disk = stamps.slice();
  const delivered = Promise.withResolvers();
  const first = Promise.withResolvers();
  const contents = ['AAAAAA', 'BBBBBB'];
  const blocks = blockHost(), written = [];
  const invoke = async (command, args, options) => {
    const index = paths.indexOf(args?.path);
    switch (command) {
      case 'file_stamp': return disk[index];
      case 'read_file':
        if (index === Number(reverse)) first.resolve();
        else if (!opened.length) await first.promise;
        return blocks.offer(new TextEncoder().encode(contents[index]));
      case 'write_file': {
        const path = decodeURIComponent(options.headers['x-bergwork-path']);
        const bytes = blocks.contents(options);
        if (changeInQueue) {
          if (disk[0] === stamps[0]) disk[0] = stamps[1];
          if (options.headers['x-bergwork-expected'] !== JSON.stringify(disk[0])) throw 'target-changed';
        }
        if (readOnly && path === paths[0]) throw 'target-read-only';
        if (writeError) throw writeError;
        if (openTarget === path && options.headers['x-bergwork-save-as'] === '1') throw 'target-open';
        writes.push(path);
        written.push(new TextDecoder().decode(bytes));
        if (missingStamp) return null;
        return stamps[paths.indexOf(path)];
      }
      case 'choose_save_path': saveDialogs.push(args.document); return savePaths ? savePaths.shift() : paths[1];
      case 'take_launch_files': return launch;
      case 'choose_open_paths': return paths;
      default: {
        const answer = await blocks.invoke(command, args, options);
        if (answer === undefined) throw new Error(command);
        return answer;
      }
    }
  };
  Object.assign(globalThis, {
    __TAURI__: { core: { invoke }, webviewWindow: { getCurrentWebviewWindow: () => ({
      listen: (name, handler) => { events[name] = handler; },
    }) } },
    devicePixelRatio: 1, window: globalThis, requestAnimationFrame: callback => callback(),
    Element: class { closest() { return this.href ? this : null; } },
    HTMLInputElement: class { type = 'file'; accept = '.pdf,.bwpdf' },
    DataTransfer: class {
      files = [];
      items = { add: file => this.files.push(new File([file], file.name)) };
    },
    DragEvent: class { constructor(type, options) { Object.assign(this, { type }, options); } },
    document: {
      querySelector: () => ({}), querySelectorAll: () => [],
      addEventListener: (type, handler) => {
        const before = events[type];
        events[type] = before ? event => { before(event); handler(event); } : handler;
      },
      elementFromPoint: () => ({ dispatchEvent: event => delivered.resolve(event) }),
      dispatchEvent: ({ detail }) => {
        opened.push(detail.file);
        detail.opened();
        if (opened.length === 2) delivered.resolve(opened);
      },
    },
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = await import('../../web/src/native-files.js?' + encodeURIComponent(t.name));
  await api.openDocumentsFromSystem();
  return { api, events, writes, written, blocks, disk, saveDialogs, delivered: delivered.promise };
}

// Reading a Blob takes turns of the event loop.
const settled = async () => { for (let turn = 0; turn < 50; turn++) await new Promise(resolve => setImmediate(resolve)); };

test('external changes warn only once per PDF in a session, even with matching file names', async t => {
  const { api, disk } = await host(t);
  const notices = [];
  let free = 4e9;
  const startSession = () => api.setSizeNotice(openMemoryNotice(() => free, name => notices.push(name)));
  const reload = async index => {
    disk[index] = { modifiedMs: disk[index].modifiedMs + 1, size: 100_000_000 };
    await api.readFile(paths[index]);
    await settled();
  };
  startSession();
  await reload(0);
  assert.deepEqual(notices, []);
  free = 500_000_000;
  await reload(0);
  await reload(0);
  await reload(0);
  assert.deepEqual(notices, ['plan.pdf']);
  await reload(1);
  assert.deepEqual(notices, ['plan.pdf', 'plan.pdf']);
  startSession();
  await reload(0);
  assert.deepEqual(notices, ['plan.pdf', 'plan.pdf', 'plan.pdf']);
});

for (const reverse of [false, true]) {
  test('a drop keeps both originals across DataTransfer and slow parsing, reverse reads = ' + reverse, async t => {
    const { api, events, delivered, writes } = await host(t, { reverse });
    events['bergwork://dropped-files']({ payload: [paths, 0, 0] });
    const drop = await delivered;
    const files = api.filesForDrop?.(drop) ?? drop.dataTransfer.files;
    const expected = paths.map((path, i) => ({ path, stamp: stamps[i], bindingVersion: 1 }));
    assert.deepEqual(files.map(api.nativeFileOf), expected);
    t.mock.timers.tick(61_000);
    assert.deepEqual(files.map(api.nativeFileOf), expected);
    assert.equal(api.nativeFileOf(new File([files[0]], files[0].name)), null);
    const { path, stamp } = api.nativeFileOf(files[0]);
    const writable = await api.fileHandle(path, stamp).createWritable();
    await writable.write('edited');
    await writable.close();
    assert.deepEqual(writes, [paths[0]]);
  });
}

for (const launch of [false, true]) {
  test((launch ? 'launch' : 'open dialog') + ' keeps both paths even for byte-identical copies', async t => {
    const { api, events, delivered } = await host(t, { launch: launch ? paths.map(path => [path, null]) : [] });
    if (!launch) {
      api.installNativeFiles({ openDialogDescription: 'PDF' });
      events.click({ target: new HTMLInputElement(), preventDefault() {} });
    }
    const files = await delivered;
    const doc = { name: files[0].name, bytes: new Uint8Array(await files[1].arrayBuffer()), nativeFile: { path: paths[0] } };
    assert.equal(await sameFile([doc], files[1], api.nativeFileOf(files[1])), null);
    assert.equal(await sameFile([doc], files[0], api.nativeFileOf(files[0])), doc);
    assert.equal(await sameFile([doc], files[1]), null);
    assert.deepEqual(files.map(file => api.nativeFileOf(file)?.path), paths);
  });
}

async function restoreSession(docs) {
  const versions = await import('../../../../packages/pdf-editor/src/pdf-editor/persistence/workspace-version.js');
  const restore = Function('env', `return (async () => { const {
    splitWorkspaceDocsByVersion, unstampWorkspaceDoc, readSharedWorkspace, tabDocuments, unreadableWorkspaceNotice
  } = env;
  let sharedWorkspaceMark, sharedDocumentVersions, heldNewerWorkspaceDocs, pendingUnreadableWorkspaceNotice;
  const durableWorkspaceDocs = { readRecord() {} }, openPdfWorkspaceDb = () => ({}), PDF_WORKSPACE_STORE = '',
    PDF_WORKSPACE_ID = '', WORKSPACE_READ_LIMIT_MS = 1000, rehydratePdfDoc = d => d, withFormValueTail = list => list;
  ${shell.slice(shell.indexOf('async function loadPdfWorkspace()'), shell.indexOf('function pdfPointToLib('))}
  return loadPdfWorkspace();
  })()`);
  return restore({ ...versions, readSharedWorkspace: () => ({ record: structuredClone({ docs }) }),
    tabDocuments: { acquire: () => true, claim() {}, release() {}, isElsewhere: () => false } });
}

test('restoring equal names preserves distinct paths even with a null neighbour on either side', async () => {
  const { stampWorkspaceDoc } = await import('../../../../packages/pdf-editor/src/pdf-editor/persistence/workspace-version.js');
  const docs = paths.map((path, i) => stampWorkspaceDoc({
    id: String(i), name: 'plan.pdf', nativeFile: { path, stamp: stamps[i], bindingVersion: 1 },
  }));
  for (const entries of [[null, ...docs], [...docs, null]]) {
    assert.deepEqual((await restoreSession(entries))?.docs.map(doc => doc.nativeFile.path), paths);
  }
  docs[0].nativeFile = docs[1].nativeFile;
  assert.ok((await restoreSession(docs)).docs.every(doc => !doc.nativeFile));
});

test('one surviving legacy binding still requires a new destination', async () => {
  const { stampWorkspaceDoc } = await import('../../../../packages/pdf-editor/src/pdf-editor/persistence/workspace-version.js');
  const old = stampWorkspaceDoc({ id: 'a', name: 'plan.pdf', nativeFile: { path: paths[1], stamp: stamps[1] } });
  const [doc] = (await restoreSession([old])).docs;
  assert.equal(doc.nativeFile, undefined);
  assert.deepEqual(doc.unconfirmedFile, { path: paths[1], stamp: stamps[1] });
});

// After the update from 0.1.2 its session has paths without a bindingVersion. The document must come forward when its file is opened
// (the updater starts the new version with that file), but only its own content makes the path a save destination again.
const text = value => new TextEncoder().encode(value);
const restoredDoc = async (...docs) => {
  const { stampWorkspaceDoc } = await import('../../../../packages/pdf-editor/src/pdf-editor/persistence/workspace-version.js');
  return (await restoreSession(docs.map((doc, i) => stampWorkspaceDoc({ id: String(i), name: 'plan.pdf',
    nativeFile: { path: paths[0], stamp: { modifiedMs: 1, size: 6 } }, ...doc })))).docs;
};
const onDisk = (content, path = paths[0], stamp = { modifiedMs: 1, size: content.length }) =>
  [new File([content], 'plan.pdf'), { path, stamp, bindingVersion: 1 }];
const unsaved = doc => doc.editVersion > 0;

for (const editVersion of [0, 3]) test('a session of 0.1.2 brings its document forward and binds it to the unchanged file, edits = ' + editVersion, async () => {
  const [doc] = await restoredDoc({ editVersion, sources: [{ bytes: text('AAAAAA') }] });
  assert.equal(doc.nativeFile, undefined);
  const [file, nativeFile] = onDisk('AAAAAA');
  assert.deepEqual(await restoredFile([doc], file, nativeFile, unsaved), { doc, bind: true, changed: false });
});

test('a file saved by 0.1.2 differs from what was opened: forward, but Save asks for the target once', async () => {
  const [doc] = await restoredDoc({ nativeFile: { path: paths[0], stamp: { modifiedMs: 5, size: 9 } }, sources: [{ bytes: text('AAAAAA') }] });
  const [file, nativeFile] = onDisk('SAVEDFILE', paths[0], { modifiedMs: 5, size: 9 });
  assert.deepEqual(await restoredFile([doc], file, nativeFile, unsaved), { doc, bind: false, changed: false });
});

test('a file changed from outside since: forward with its unsaved changes, never bound, and it says so', async () => {
  const [doc] = await restoredDoc({ editVersion: 2, sources: [{ bytes: text('AAAAAA') }] });
  const [file, nativeFile] = onDisk('OUTSIDE!', paths[0], { modifiedMs: 8, size: 8 });
  assert.deepEqual(await restoredFile([doc], file, nativeFile, unsaved), { doc, bind: false, changed: true });
});

test('a path 0.1.2 gave to the wrong one of two equally named drops does not hide the real file', async () => {
  const [doc] = await restoredDoc({ sources: [{ bytes: text('BBBBBB') }] }); // path of A, content of B, same size
  const [file, nativeFile] = onDisk('AAAAAA');
  assert.equal(await restoredFile([doc], file, nativeFile, unsaved), null);
});

test('two restored documents of one old path: none is bound, the one with unsaved changes comes forward', async () => {
  const docs = await restoredDoc({ sources: [{ bytes: text('AAAAAA') }] }, { editVersion: 1, sources: [{ bytes: text('AAAAAA') }] });
  const [file, nativeFile] = onDisk('AAAAAA');
  assert.deepEqual(await restoredFile(docs, file, nativeFile, unsaved), { doc: docs[1], bind: false, changed: false });
});

test('equal names in two folders stay two documents, and a bound document needs no look at the old paths', async () => {
  const docs = await restoredDoc({ sources: [{ bytes: text('AAAAAA') }] },
    { nativeFile: { path: paths[1], stamp: stamps[1] }, sources: [{ bytes: text('BBBBBB') }] });
  assert.equal((await restoredFile(docs, ...onDisk('BBBBBB', paths[1]), unsaved)).doc, docs[1]);
  assert.equal(await restoredFile(docs, ...onDisk('AAAAAA', '/C/plan.pdf'), unsaved), null);
  const [bound] = await restoredDoc({ nativeFile: { path: paths[0], stamp: stamps[0], bindingVersion: 1 } });
  assert.equal(bound.unconfirmedFile, undefined);
  assert.equal(await sameFile([bound], ...onDisk('AAAAAA')), bound);
});

test('without a path (Android, a browser) nothing is taken from an old session path', async () => {
  const docs = await restoredDoc({ sources: [{ bytes: text('AAAAAA') }] });
  assert.equal(await restoredFile(docs, new File(['AAAAAA'], 'plan.pdf'), null, unsaved), null);
});

test('an old path stays known after another restart and never travels in a project file', async () => {
  const [first] = await restoredDoc({ sources: [{ bytes: text('AAAAAA') }] });
  const { nativeFile, ...kept } = first;
  const [again] = await restoredDoc({ ...kept, nativeFile: undefined });
  assert.deepEqual(again.unconfirmedFile, { path: paths[0], stamp: { modifiedMs: 1, size: 6 } });
  const write = Function('serializePdfDoc', 'trueEditImplementationPlan', 'buildPdfEditExportPlan', 'projectSourceRecord', 'PDF_PROJECT_FILE_VERSION',
    shell.slice(shell.indexOf('function serializePdfProjectDoc('), shell.indexOf('function serializePdfProjectEntries(')) + '\nreturn serializePdfProjectDoc;')(
    doc => doc, () => null, () => null, source => source, 1);
  assert.equal(JSON.stringify(write(again)).includes(paths[0]), false);
});

test('read-only: cancelling leaves the binding untouched, Save as updates it after success', async t => {
  const { api, writes, written, blocks } = await host(t, { readOnly: true });
  const handle = api.fileHandle(paths[0], stamps[0]);
  const save = async () => {
    const out = await handle.createWritable();
    await out.write('new');
    await out.close();
  };
  await assert.rejects(save, { name: 'AbortError' });
  assert.equal(handle.nativeFile.path, paths[0]);
  api.setReadOnlyPrompt(async (name, isNew) => { assert.deepEqual([name, isNew], ['plan.pdf', false]); return true; });
  await save();
  assert.equal(handle.nativeFile.path, paths[1]);
  assert.equal(handle.nativeFile.bindingVersion, 1);
  await save();
  assert.deepEqual(writes, [paths[1], paths[1]]);
  assert.deepEqual(written, ['new', 'new'], 'the contents are sent once and written after the question');
  assert.equal(blocks.open.size, 0, 'no transfer stays open, also after the cancelled save');
});

test('a change while queued needs permission for the new stamp before retrying', async t => {
  const { api, writes } = await host(t, { changeInQueue: true });
  const handle = api.fileHandle(paths[0], stamps[0]);
  const out = await handle.createWritable();
  await out.write('new');
  let prompts = 0;
  api.setOverwritePrompt(async () => { prompts++; return true; });
  await out.close();
  assert.equal(prompts, 1);
  assert.deepEqual(writes, [paths[0]]);
});

test('imported projects cannot supply their own local save binding', () => {
  const parse = Function('asUint8Array', shell.slice(shell.indexOf('function projectDocRecordFromJson('),
    shell.indexOf('function projectRecordHasKernelHistory(')) + '\nreturn projectDocRecordFromJson;')(bytes => bytes);
  const { record } = parse({ nativeFile: { path: paths[1], bindingVersion: 1 }, unconfirmedFile: { path: paths[1] }, sources: [{ bytes: [1] }] });
  assert.equal(record.nativeFile, undefined);
  assert.equal(record.unconfirmedFile, undefined);
});

test('publication with no final stamp keeps the new target and requires consent on reuse', async t => {
  const { api, writes } = await host(t, { missingStamp: true, readOnly: true });
  const notices = [];
  api.setUnknownStampNotice?.(name => notices.push(name));
  api.setReadOnlyPrompt(async () => true);
  const handle = api.fileHandle(paths[0], stamps[0]);
  const save = async () => {
    const out = await handle.createWritable();
    await out.write('new');
    await out.close();
  };
  await save();
  assert.equal(handle.nativeFile.path, paths[1]);
  assert.equal(handle.nativeFile.stamp, null);
  assert.deepEqual(notices, ['plan.pdf']);
  await assert.rejects(save, { name: 'AbortError' });
  assert.deepEqual(writes, [paths[1]]);
});

test('a folder that cannot be written: a new file is not called one that cannot be replaced', async t => {
  const { api } = await host(t, { readOnly: true });
  const invoke = __TAURI__.core.invoke;
  __TAURI__.core.invoke = async (command, args, options) => command === 'file_stamp' ? null : invoke(command, args, options);
  const fresh = await import('../../web/src/native-files.js?new-file');
  const asked = [];
  fresh.setReadOnlyPrompt(async (name, isNew) => { asked.push([name, isNew]); return false; });
  const out = await fresh.fileHandle(paths[0]).createWritable();
  await assert.rejects(out.close(), { name: 'AbortError' });
  assert.deepEqual(asked, [['plan.pdf', true]]);
  assert.ok(api);
});

test('a save dialog is told which document it is about: the one in front, or the read-only one being saved', async t => {
  const { api, events, saveDialogs } = await host(t, { readOnly: true });
  api.installNativeFiles({ openDialogDescription: 'PDF' });
  await window.showSaveFilePicker({ suggestedName: 'new.pdf' });
  api.setDocumentPath(paths[1]);
  await window.showSaveFilePicker({ suggestedName: 'plan.pdf' });
  // Exports are downloads of blob URLs.
  const link = Object.assign(new Element(), { href: URL.createObjectURL(new Blob(['page'])), download: 'plan-p1.pdf' });
  events.click({ target: link, preventDefault() {} });
  await settled();
  api.setReadOnlyPrompt(async () => true);
  const out = await api.fileHandle(paths[0], stamps[0]).createWritable();
  await out.close();
  assert.deepEqual(saveDialogs, [null, paths[1], paths[1], paths[0]]);
});

test('a failed download reports the chosen name and cause, a cancelled picker stays quiet', async t => {
  const { api, events, saveDialogs } = await host(t, { writeError: 'No space left on device', savePaths: [null, 'C:\\Test\\chosen.pdf'] });
  const errors = [];
  api.installNativeFiles({ openDialogDescription: 'PDF', reportDownloadError: (...args) => errors.push(args) });
  const click = async () => {
    const link = Object.assign(new Element(), { href: URL.createObjectURL(new Blob(['page'])), download: 'suggested.pdf' });
    events.click({ target: link, preventDefault() {} });
    URL.revokeObjectURL(link.href);
    await settled();
  };
  await click();
  assert.deepEqual(errors, []);
  await click();
  assert.deepEqual(errors, [['chosen.pdf', 'No space left on device']]);
  assert.equal(saveDialogs.length, 2);
});

test('Save as asks for a different name when the target is open, including a late conflict', async t => {
  const { api, writes, saveDialogs } = await host(t, { openTarget: paths[1], savePaths: [paths[1], null, paths[1], paths[0], paths[1]] });
  api.installNativeFiles({ openDialogDescription: 'PDF' });
  const prompts = [];
  api.setReadOnlyPrompt(async (name, isNew, open) => { prompts.push([name, isNew, open]); return true; });
  const save = async options => {
    const chosen = await window.showSaveFilePicker(options);
    const copy = await chosen.createWritable();
    await copy.write('new');
    await copy.close();
    return chosen.nativeFile;
  };
  await assert.rejects(save(), { name: 'AbortError' });
  assert.deepEqual(writes, []);
  assert.equal((await save()).path, paths[0]);
  assert.deepEqual(writes, [paths[0]]);
  const own = { path: paths[1], stamp: stamps[1], bindingVersion: 1 };
  assert.equal((await save({ nativeFile: own })).path, paths[1]);
  assert.deepEqual(writes, [paths[0], paths[1]]);
  assert.equal(saveDialogs.length, 5);
  assert.deepEqual(prompts, [['plan.pdf', false, true], ['plan.pdf', false, true]]);
});

// WebView2 keeps several copies of every message: 100 MB in one call never came back (Windows, 0.1.3).
test('a large file crosses in blocks of 1 MiB, both ways and unchanged', async t => {
  const { api } = await host(t);
  const large = new Uint8Array(BLOCK * 2 + 12345).map((_, at) => (at * 7 + (at >> 13)) % 251);
  const blocks = blockHost(), sizes = [];
  let saved;
  __TAURI__.core.invoke = async (command, args, options) => {
    if (ArrayBuffer.isView(args)) sizes.push(args.byteLength);
    if (command === 'file_stamp') return { modifiedMs: 1, size: large.length };
    if (command === 'read_file') return blocks.offer(large);
    if (command === 'write_file') { saved = blocks.contents(options).slice(); return { modifiedMs: 2, size: saved.length }; }
    const answer = await blocks.invoke(command, args, options);
    if (command === 'receive_block') sizes.push(answer.byteLength);
    return answer;
  };
  const fresh = await import('../../web/src/native-files.js?blocks');
  const file = await fresh.readFile(paths[0]);
  assert.deepEqual(Buffer.compare(Buffer.from(await file.arrayBuffer()), Buffer.from(large)), 0);
  const handle = fresh.fileHandle(paths[0], { modifiedMs: 1, size: large.length }, true);
  const out = await handle.createWritable();
  await out.write(file);
  await out.close();
  assert.equal(Buffer.compare(Buffer.from(saved), Buffer.from(large)), 0);
  assert.equal(handle.nativeFile.stamp.modifiedMs, 2);
  assert.ok(Math.max(...sizes) <= BLOCK, 'largest message ' + Math.max(...sizes));
  assert.equal(blocks.open.size, 0);
  assert.ok(api);
});

// A save may fail, but it says so, keeps the document unsaved (the error reaches the editor) and leaves nothing open.
for (const fail of ['begin_transfer', 'send_block', 'write_file']) {
  for (const how of ['an error', 'no answer']) test(`${how} from ${fail} ends the save with a message`, async t => {
    const { api } = await host(t);
    const blocks = blockHost();
    let asked = 0;
    __TAURI__.core.invoke = async (command, args, options) => {
      if (command === fail) return how === 'an error' ? Promise.reject('No space left on device') : new Promise(() => {});
      if (command === 'transfer_busy') return ++asked < 4; // at work for a while, then the answer is lost
      if (command === 'file_stamp') return stamps[0];
      return blocks.invoke(command, args, options);
    };
    const fresh = await import('../../web/src/native-files.js?fail-' + encodeURIComponent(t.name));
    const handle = fresh.fileHandle(paths[0], stamps[0], true);
    const out = await handle.createWritable();
    await out.write('new');
    let error = null;
    out.close().then(() => assert.fail('saved'), reason => { error = reason; });
    for (let minute = 0; minute < 10 && !error; minute++) {
      await settled();
      if (!error) t.mock.timers.tick(how === 'an error' ? 0 : 60_000);
    }
    assert.match(String(error?.message), /plan\.pdf/u);
    assert.notEqual(error.name, 'AbortError');
    if (how === 'an error') assert.match(error.message, /No space left/u);
    if (fail === 'write_file' && how === 'no answer') assert.ok(asked >= 5, 'a slow drive is not given up while the host writes');
    assert.deepEqual(handle.nativeFile.stamp, stamps[0]);
    assert.equal(blocks.open.size, 0);
    assert.ok(api);
  });
}

test('a computer that slept during a save: the timers are due before the answer, and the save goes on', async t => {
  const { api } = await host(t);
  const blocks = blockHost(), sent = Promise.withResolvers(), wake = Promise.withResolvers();
  let saved = '';
  __TAURI__.core.invoke = async (command, args, options) => {
    if (command === 'file_stamp') return stamps[0];
    if (command === 'write_file') { saved = new TextDecoder().decode(blocks.contents(options)); return stamps[1]; }
    if (command === 'send_block') { sent.resolve(); await wake.promise; }
    return blocks.invoke(command, args, options);
  };
  const fresh = await import('../../web/src/native-files.js?slept');
  const handle = fresh.fileHandle(paths[0], stamps[0], true);
  const out = await handle.createWritable();
  await out.write('new');
  const closed = out.close();
  await sent.promise;
  t.mock.timers.tick(60_000);
  await settled();
  wake.resolve();
  await closed;
  assert.equal(saved, 'new');
  assert.deepEqual(handle.nativeFile.stamp, stamps[1]);
  assert.ok(api);
});

test('a form export reports a completed write only after the selected file is written', async t => {
  const { api, writes, written } = await host(t, { savePaths: [null, paths[1], paths[0]], readOnly: true });
  const errors = [];
  api.setReadOnlyPrompt(async () => false);
  const save = () => api.saveDownload(new Blob(['form value']), 'copy.pdf', (...args) => errors.push(args));
  assert.equal(await save(), false);
  assert.deepEqual(writes, []);
  assert.equal(await save(), true);
  assert.deepEqual(written, ['form value']);
  assert.equal(await save(), false);
  assert.deepEqual(writes, [paths[1]]);
  assert.deepEqual(errors, []);
});
