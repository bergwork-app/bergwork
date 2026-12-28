import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineError } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { replyRemovalPlan } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

// deleted-annotation-lost-after-a-page-undo: open a file with a stamp or a comment, delete it, delete its page, Undo twice. The first Undo loads
// the copy from before the page went; PDFium's whole save had left the deleted annotation out of it, because it was in the opened file and
// nothing names it any more. The second Undo failed, and the editor paused editing and export. Here the whole way back and forth, and that
// no file of the user holds what was deleted.

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, executeEngineSessionRequest, engineSessions, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  const api = instance.exports;
  api.pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  api.pdfium.PDFiumExt_Init();
  return api;
}

const WORD = 'Vertraulich4711';
async function pages(objectStreams = false) {
  const pdf = await PDFDocument.create(), { context } = pdf;
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([400, 300]);
    page.drawRectangle({ x: 10, y: 10, width: 30, height: 30 });
    const N = context.register(context.flateStream('0 .5 .3 rg 0 0 100 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 40], Resources: {} }));
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Contents: PDFString.of(`Stamp ${index}`), Rect: [40, 200, 140, 240], F: 4, AP: { N } })));
    const note = context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Contents: PDFString.of(`${WORD} ${index}`), T: PDFString.of('A'), Rect: [200, 200, 220, 220], F: 4 }));
    const popup = context.register(context.obj({ Type: 'Annot', Subtype: 'Popup', Parent: note, Rect: [230, 150, 330, 220] }));
    context.lookup(note).set(PDFName.of('Popup'), popup);
    page.node.addAnnot(note); page.node.addAnnot(popup);
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Contents: PDFString.of(`Answer to ${WORD} ${index}`), IRT: note, Rect: [200, 200, 220, 220], F: 4 })));
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Square', Contents: PDFString.of(`Frame ${index}`), Rect: [40, 80, 140, 140], C: [1, 0, 0], F: 4 })));
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: objectStreams }));
}
/** The cross-reference table says nothing true any more: PDFium builds it anew. */
const damaged = bytes => new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replace(/startxref\n\d+/u, 'startxref\n7'), 'latin1'));

let counter = 0;
const uid = prefix => `${prefix}-${++counter}`;

async function openSession(api, bytes, pageIds, bindingSeeds = []) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    // As the worker's answer arrives in the editor: an error of the engine is a PdfEngineError there, and its code decides whether editing is paused.
    async request(request) {
      try { return (await api.executeEngineSessionRequest(api.pdfium, request)).response; } catch (error) { throw new PdfEngineError(error.code, error.message, error.details); }
    },
    close() {},
  } });
  const opened = await engine.open(bytes, { pageIds, bindingSeeds, warmFidelityBaseline: false });
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
  const session = {
    engine, kernel, pageIds: [...opened.pageIds],
    worker: api.engineSessions.get(engine.sessionId),
    inspect: index => engine.inspectPage({ pageId: session.pageIds[index], pageIndex: index }),
    async snapshot() {
      const checkpoint = await engine.checkpoint({ retainAsResource: true });
      const resource = { hash: checkpoint.hash, kind: 'pdf-snapshot', pageIds: [...checkpoint.pageIds],
        bytes: checkpoint.bytes, bindingsSidecar: checkpoint.bindingsSidecar,
        bindingsCount: checkpoint.bindingsCount, engineResidentSessionId: checkpoint.sessionId };
      await kernel.registerResource(resource);
      return resource;
    },
    restore: (prefix, resource) => createPdfCommand({ commandId: `${prefix}:restore`,
      type: CommandType.DOCUMENT_RESTORE_SNAPSHOT, targetId: 'doc',
      payload: { resourceHash: resource.hash, pageIds: [...resource.pageIds] } }),
    async execute(commands, inverseCommands) {
      const result = await kernel.execute({ commands, inverseCommands, label: 'edit' });
      if (Array.isArray(result.pageIds)) session.pageIds = [...result.pageIds];
      return result;
    },
    async topology(type, targetId, payload) {
      const before = await session.snapshot();
      const prefix = uid(type);
      return session.execute([createPdfCommand({ commandId: prefix, type, targetId,
        payload: { ...payload, rollbackResourceHash: before.hash } })], [session.restore(prefix, before)]);
    },
    async moveObject(pageIndex, object, dx, { pageLocator = true } = {}) {
      const m = object.matrix;
      const prefix = uid('move');
      // The shell's nudge and drag commands address the binding alone.
      const page = pageLocator ? { pageIndex } : {};
      return session.execute(
        [createPdfCommand({ commandId: prefix, type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId,
          payload: { ...page, matrix: [m.a, m.b, m.c, m.d, m.e + dx, m.f] } })],
        [createPdfCommand({ commandId: `${prefix}:inv`, type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId,
          payload: { ...page, matrix: [m.a, m.b, m.c, m.d, m.e, m.f] } })]);
    },
    async replayAll() {
      while (kernel.canUndo) await kernel.undo();
      let redone = 0;
      while (kernel.canRedo) {
        redone += 1;
        try {
          const result = await kernel.redo();
          if (Array.isArray(result?.pageIds)) session.pageIds = [...result.pageIds];
        } catch (error) {
          error.message = `redo #${redone}: ${error.message}`;
          throw error;
        }
      }
      return redone;
    },
  };
  return session;
}

const contentsOf = async (session, index) => (await session.engine.readAnnotations({ pageIndexes: [index] })).pages[0].annotations
  .map(item => String(item.contents ?? item.entries?.Contents ?? item.subtypeName ?? item.subtype));
const heldIn = async bytes => {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.context.enumerateIndirectObjects().some(([, object]) => String(object).includes(WORD) || Buffer.from(object.contents || []).includes(WORD)) || Buffer.from(bytes).includes(WORD);
};

for (const [name, bytes] of Object.entries({ 'a file': () => pages(), 'object streams': () => pages(true), 'a damaged table': async () => damaged(await pages()) })) {
  test(`${name}: a comment with its answer and a stamp deleted, then their page, and all of it undone and done again`, async t => {
    const api = await runtime(t), session = await openSession(api, await bytes(), ['a', 'b']);
    const { engine, kernel } = session;
    const remove = async (id, word) => {
      const { annotations } = (await engine.readAnnotations({ pageIndexes: [1] })).pages[0];
      const at = annotations.findIndex(item => String(item.contents ?? item.entries?.Contents).includes(word)), target = annotations[at];
      const taken = annotations.map((item, annotationIndex) => ({ objectNumber: item.objectNumber, annotationIndex, item }))
        .filter(({ item }) => item === target || word === WORD && (/Answer/u.test(String(item.contents ?? item.entries?.Contents)) || /popup/iu.test(String(item.subtypeName)) || item.subtype === 16));
      const set = payload => createPdfCommand({ commandId: uid('note'), type: CommandType.ANNOTATION_SET, targetId: id, payload: { pageIndex: 1, annotationObjectNumber: target.objectNumber, ...payload } });
      await session.execute([set({ deleted: true, removeObjectNumbers: taken.map(each => each.objectNumber) })],
        [set({ reattach: taken.map(({ objectNumber, annotationIndex }) => ({ objectNumber, annotationIndex })) })]);
    };
    const states = [await contentsOf(session, 1)];
    assert.equal(states[0].length, 5);
    await remove('comment', WORD);
    states.push(await contentsOf(session, 1));
    await remove('stamp', 'Stamp');
    states.push(await contentsOf(session, 1));
    assert.deepEqual(states[2], ['(Frame 1)'].map(text => (states[2][0].startsWith('(') ? text : text.slice(1, -1))));
    await session.topology(CommandType.PAGE_DELETE, 'b', {});
    assert.equal(session.pageIds.length, 1);
    for (let round = 0; round < 3; round += 1) {
      for (const at of [2, 1, 0]) {
        const result = await kernel.undo();
        if (Array.isArray(result?.pageIds)) session.pageIds = [...result.pageIds];
        assert.deepEqual(await contentsOf(session, 1), states[at], `round ${round}, back to ${at}`);
        assert.equal(engine.state, 'open');
        // Page 1 has a comment of its own with the word: only what page 2 says counts.
        const file = await PDFDocument.load((await engine.export()).bytes, { updateMetadata: false });
        const said = file.context.enumerateIndirectObjects().map(([, object]) => String(object)).join('\n');
        assert.equal(said.includes(`${WORD} 1`), at === 0, `round ${round}: the file at ${at}`);
      }
      for (const at of [1, 2]) { await kernel.redo(); assert.deepEqual(await contentsOf(session, 1), states[at], `round ${round}, forward to ${at}`); }
      await kernel.redo();
    }
    await engine.close();
  });
}

// Turning a page keeps the document; a move and a copy of a page go back to a copy of it, like the deletion.
for (const [name, change] of Object.entries({
  'its page turned': session => session.execute([createPdfCommand({ commandId: uid('turn'), type: CommandType.PAGE_ROTATE, targetId: 'b', payload: { pageIndex: 1, rotation: 1 } })],
    [createPdfCommand({ commandId: uid('turn'), type: CommandType.PAGE_ROTATE, targetId: 'b', payload: { pageIndex: 1, rotation: 0 } })]),
  'its page moved': session => session.topology(CommandType.PAGE_MOVE, 'b', { destinationIndex: 0 }),
  'its page duplicated': session => session.topology(CommandType.PAGE_DUPLICATE, 'b', { pageIndex: 2, newPageId: 'c' }),
  'the other page deleted': session => session.topology(CommandType.PAGE_DELETE, 'a', {}),
})) test(`a comment deleted, then ${name}: both undone and done again, twice`, async t => {
  const api = await runtime(t), session = await openSession(api, await pages(), ['a', 'b']), { engine, kernel } = session;
  const all = async () => (await engine.readAnnotations({ pageIndexes: session.pageIds.map((_, index) => index) })).pages.map(page => page.annotations.map(item => String(item.contents ?? item.entries?.Contents ?? item.subtype)));
  const step = async run => { const result = await run(); if (Array.isArray(result?.pageIds)) session.pageIds = [...result.pageIds]; return all(); };
  const whole = await all(), annotations = (await engine.readAnnotations({ pageIndexes: [1] })).pages[0].annotations;
  const index = annotations.findIndex(item => String(item.contents ?? item.entries?.Contents).includes('Frame')), objectNumber = annotations[index].objectNumber;
  const set = payload => createPdfCommand({ commandId: uid('note'), type: CommandType.ANNOTATION_SET, targetId: 'frame', payload: { pageIndex: 1, annotationObjectNumber: objectNumber, ...payload } });
  await session.execute([set({ deleted: true, removeObjectNumbers: [objectNumber] })], [set({ reattach: [{ objectNumber, annotationIndex: index }] })]);
  const without = await all();
  await change(session);
  const changed = await all();
  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual(await step(() => kernel.undo()), without, `round ${round}: the page back`);
    assert.deepEqual(await step(() => kernel.undo()), whole, `round ${round}: the annotation back`);
    assert.equal(engine.state, 'open');
    await step(() => kernel.redo());
    assert.deepEqual(await step(() => kernel.redo()), changed, `round ${round}: done again`);
  }
  await engine.close();
});

test('an Undo that finds nothing to put back is refused, and the document stays open', async t => {
  const api = await runtime(t), session = await openSession(api, await pages(), ['a', 'b']);
  await assert.rejects(session.execute([createPdfCommand({ commandId: uid('gone'), type: CommandType.ANNOTATION_SET, targetId: 'gone',
    payload: { pageIndex: 0, annotationObjectNumber: 999_999, reattach: [{ objectNumber: 999_999, annotationIndex: 0 }] } })], []),
  error => /could not reattach annotation 999999/u.test(error.message));
  assert.equal(session.engine.state, 'open');
  assert.ok((await session.engine.export()).bytes.byteLength > 0);
  await session.engine.close();
});

test('what a session goes back to may hold the deleted comment; what a user gets never does', async t => {
  const api = await runtime(t), session = await openSession(api, await pages(), ['a', 'b']);
  const { engine } = session, number = (await engine.readAnnotations({ pageIndexes: [1] })).pages[0].annotations.find(item => String(item.contents ?? item.entries?.Contents).includes(WORD)).objectNumber;
  const holds = async bytes => (await PDFDocument.load(bytes, { updateMetadata: false })).context.enumerateIndirectObjects().some(([, object]) => String(object).includes(`${WORD} 1`));
  await session.execute([createPdfCommand({ commandId: uid('note'), type: CommandType.ANNOTATION_SET, targetId: 'comment', payload: { pageIndex: 1, annotationObjectNumber: number, deleted: true } })], []);
  // The copies: for Undo and for the journal with it, the plain one (the editor's own source of the document) without.
  assert.equal(await holds((await engine.checkpoint({ retainAsResource: true })).bytes), true);
  assert.equal(await holds((await engine.checkpoint({ encodeBindings: true })).bytes), true);
  assert.equal(await holds((await engine.checkpoint({ keepDetached: true })).bytes), true);
  assert.equal(await holds((await engine.checkpoint()).bytes), false);
  // Ten times back to such a copy: what reopens after a crash, and what is exported, is clean each time.
  for (let at = 0; at < 10; at += 1) {
    const copy = await session.snapshot();
    await session.execute([session.restore(uid('back'), copy)], []);
    assert.equal(await holds((await engine.recoverySnapshot()).bytes), false);
    assert.equal(await holds((await engine.export()).bytes), false);
  }
  const journal = await engine.checkpoint({ encodeBindings: false, retainAsResource: false, keepDetached: true });
  await engine.close();
  const again = await openSession(api, journal.bytes, ['a', 'b'], journal.bindings);
  // Opened from such a copy (the journal, another tab and back): nothing it hands out has it, before the first change either.
  for (const read of [() => again.engine.checkpoint(), () => again.engine.recoverySnapshot(), () => again.engine.export()]) assert.equal(await holds((await read()).bytes), false);
  // A change that fails half way goes back to the same bytes: still not handed out.
  await again.execute([createPdfCommand({ commandId: uid('note'), type: CommandType.ANNOTATION_SET, targetId: 'own', payload: { pageIndex: 0, subtypeName: 'text',
    bounds: { left: 40, bottom: 100, right: 64, top: 124 }, contents: 'own', title: 'T', color: '#facc15', opacity: 1 } })], []);
  const copy = await again.snapshot();
  await again.execute([again.restore(uid('back'), copy)], []);
  const write = api.pdfium.FPDFPage_RemoveAnnot;
  api.pdfium.FPDFPage_RemoveAnnot = (...args) => { api.pdfium.FPDFPage_RemoveAnnot = write; write(...args); return 0; };
  const own = (await again.engine.readAnnotations({ pageIndexes: [0] })).pages[0].annotations.at(-1).objectNumber;
  await assert.rejects(again.execute([createPdfCommand({ commandId: uid('fails'), type: CommandType.ANNOTATION_SET, targetId: 'own', payload: { pageIndex: 0, annotationObjectNumber: own, deleted: true } })], []));
  assert.equal(again.engine.state, 'open');
  for (const read of [() => again.engine.checkpoint(), () => again.engine.recoverySnapshot(), () => again.engine.export()]) assert.equal(await holds((await read()).bytes), false);
  await again.engine.close();
});

// With a redaction mark that has no area nothing is redacted, and the file takes the other way out.
for (const mark of [false, true]) test(`the saved file has nothing that was written and deleted, or written before, in the same session${mark ? ', with a mark that redacts nothing' : ''}`, async t => {
  const start = await PDFDocument.load(await pages());
  if (mark) start.getPage(0).node.addAnnot(start.context.register(start.context.obj({ Type: 'Annot', Subtype: 'Redact', Rect: [300, 20, 300, 20], F: 4 })));
  const api = await runtime(t), session = await openSession(api, new Uint8Array(await start.save({ useObjectStreams: false })), ['a', 'b']), { engine } = session;
  const holds = async word => { const { bytes } = await engine.export(), pdf = await PDFDocument.load(bytes, { updateMetadata: false }), hex = Buffer.from(word).toString('hex');
    return pdf.context.enumerateIndirectObjects().some(([, object]) => { let text = String(object); if (object instanceof PDFRawStream) { try { text += Buffer.from(decodePDFRawStream(object).decode()).toString('latin1'); } catch { /* a picture */ } }
      return text.includes(word) || text.toLowerCase().includes(hex); }); };
  const set = (id, payload) => session.execute([createPdfCommand({ commandId: uid('note'), type: CommandType.ANNOTATION_SET, targetId: id, payload: { pageIndex: 0, ...payload } })], []);
  const box = contents => set('box', { subtypeName: 'freetext', bounds: { left: 200, bottom: 60, right: 340, top: 90 }, contents, opacity: 1, fontColor: '#111111', fontSize: 11, fontFamily: 4 });
  await set('own', { subtypeName: 'text', bounds: { left: 40, bottom: 100, right: 64, top: 124 }, contents: 'Notizwort', title: 'T', color: '#facc15', opacity: 1 });
  await box('Kastenwort');
  assert.deepEqual([await holds('Notizwort'), await holds('Kastenwort')], [true, true]);
  await box('Anders');
  assert.deepEqual([await holds('Notizwort'), await holds('Kastenwort')], [true, false]);
  await set('own', { deleted: true });
  await set('box', { deleted: true });
  assert.deepEqual([await holds('Notizwort'), await holds('Kastenwort'), await holds('Anders')], [false, false, false]);
  await engine.close();
});

test('a reply deleted alone (redacting-a-reply-takes-its-comment): its comment stays, an answer to it answers the comment, undone and done again', async t => {
  const pdf = await PDFDocument.create(), { context } = pdf, sheet = pdf.addPage([400, 300]);
  const add = (Contents, more = {}) => { const ref = context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Contents: PDFString.of(Contents), Rect: [40, 200, 60, 220], C: [1, 0.8, 0.1], F: 4, ...more })); sheet.node.addAnnot(ref); return ref; };
  const comment = add('Please check'), reply = add(WORD, { IRT: comment });
  add('Thanks', { IRT: reply });
  add('Another');
  const api = await runtime(t), session = await openSession(api, new Uint8Array(await pdf.save({ useObjectStreams: false })), ['a']), { engine, kernel } = session;
  const read = async () => (await engine.readAnnotations({ pageIndexes: [0] })).pages[0];
  const state = async () => { const { annotations } = await read(), text = item => String(item.contents ?? item.entries?.Contents).replace(/^\(|\)$/gu, '');
    return annotations.map(item => [text(item), annotations.filter(other => other.objectNumber === item.inReplyToObjectNumber).map(text)[0] || '', item.entries?.C, item.rect]); };
  const before = await state(), page = await read();
  assert.deepEqual(before.map(item => item.slice(0, 2)), [['Please check', ''], [WORD, 'Please check'], ['Thanks', WORD], ['Another', '']]);
  const plan = replyRemovalPlan(page, [page.annotations[1].objectNumber]);
  const commands = list => list.map(({ targetId, payload }) => createPdfCommand({ commandId: uid('reply'), type: CommandType.ANNOTATION_SET, targetId, payload }));
  await session.execute(commands(plan.commands), commands(plan.inverseCommands));
  const after = [before[0], ['Thanks', 'Please check', ...before[2].slice(2)], before[3]];
  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual(await state(), after);
    assert.equal(await heldIn((await engine.export()).bytes), false);
    await kernel.undo();
    assert.deepEqual(await state(), before);
    await kernel.redo();
  }
  await engine.close();
});
