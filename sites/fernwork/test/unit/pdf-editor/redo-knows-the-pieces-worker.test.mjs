// A line of several pieces (", Zweiter Name²") is changed as a whole because the worker learned its pieces from the click on
// it. Undo to before that click forgets them, and a click after an Undo can stand for more than the step was made for. The
// Redo was then refused, or it changed the first piece alone, or the text beside the line as well (pdfjs_wikipedia.pdf,
// "Nextcloud,"). A step remembers its pieces, Undo and Redo change exactly these. Real worker and history, no browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { importPortablePdfNativeState } from '../../../../../packages/pdf-editor/src/pdf-editor/model/portable-project-state.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

let api;
before(async () => {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const bundle = await build({ stdin: { contents: `${await readFile(url, 'utf8')}\nexport { init, initializeComplexTextShaper, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
    resolveDir: dirname(filename), sourcefile: filename },
  bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  api = instance.exports;
  await api.initializeComplexTextShaper(() => import('harfbuzzjs'));
  api.pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  api.pdfium.PDFiumExt_Init();
});
after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

let NAMED = true; // whether the command names the line's text
const HEIGHT = 300, LINE = ', Zweiter Name2', COLOUR = { r: 200, g: 0, b: 0, a: 255 };

/** Two names with raised numbers on one line, each piece an object of its own; a comma has no height in common with the raised 1. */
async function fixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([500, HEIGHT]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
  let x = 60;
  const pieces = [['Erster Name', 14, 0], ['1', 8, 3.5], [', ', 14, 0], ['Zweiter Name', 14, 0], ['2', 8, 3.5]].map(([text, size, raised]) => {
    const drawn = `BT /F1 ${size} Tf ${x} ${200 + raised} Td (${text}) Tj ET`;
    x += font.widthOfTextAtSize(text, size);
    return drawn;
  });
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(pieces.join('\n'))));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

let counter = 0;
const open = [];
test.afterEach(async () => { for (const engine of open.splice(0)) await engine.close(); });
const command = (type, targetId, payload) => createPdfCommand({ commandId: `c${counter += 1}`, type, targetId, payload });
async function openSession(bytes, store = new MemoryCommandJournalStore(), options = {}) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await api.executeEngineSessionRequest(api.pdfium, request)).response; }, close() {},
  } });
  const { pageIds: [pageId] } = await engine.open(bytes, { warmFidelityBaseline: false, ...options });
  open.push(engine);
  const seen = [];
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc', checkpointEvery: 0, onNativeCommit: (_result, step) => seen.push(step?.historyItem) });
  const inspect = () => engine.inspectPage({ pageId, pageIndex: 0 });
  return {
    engine, kernel, inspect, pageId, store, seen,
    /** A click on the line that has this object: the worker learns the line's pieces. */
    async click(stableId) {
      const { textLines } = await inspect();
      const line = textLines.find(item => stableId ? item.members.some(member => member.stableId === stableId) : item.text === LINE);
      const bound = await engine.bindSemanticText({ pageId, pageIndex: 0, memberStableIds: line.members.map(member => member.stableId), carrierStableId: line.stableId });
      return { line, object: bound.descriptor };
    },
    /** One Undo step that brings the document back as it was, like the editor's. */
    async run(edit) {
      const checkpoint = await engine.checkpoint({ retainAsResource: true });
      const resource = { hash: checkpoint.hash, kind: 'pdf-snapshot', pageIds: [...checkpoint.pageIds], bytes: checkpoint.bytes,
        bindingsSidecar: checkpoint.bindingsSidecar, bindingsCount: checkpoint.bindingsCount, engineResidentSessionId: checkpoint.sessionId };
      await kernel.registerResource(resource);
      await kernel.execute({ label: 'edit', commands: [edit], inverseCommands: [
        command(CommandType.DOCUMENT_RESTORE_SNAPSHOT, 'doc', { resourceHash: resource.hash, pageIds: [...resource.pageIds] })] });
    },
  };
}

/** Every piece in the file: text, place and colour, left to right. */
async function pieces(bytes) {
  const session = await openSession(new Uint8Array(bytes));
  const { objects } = await session.inspect();
  await open.splice(open.indexOf(session.engine), 1)[0].close();
  return objects.filter(object => object.typeName === 'text')
    .map(({ text, matrix, fillColor }) => ({ text: text.trim(), x: Math.round(matrix.e), y: Math.round(matrix.f * 10) / 10, red: fillColor.r }))
    .sort((a, b) => a.x - b.x);
}

const EDITS = {
  'deleting it': ({ stableId }) => command(CommandType.OBJECT_DELETE, stableId, { pageIndex: 0, ...(NAMED ? { semanticText: true, sourceText: LINE } : {}) }),
  'moving it': ({ stableId, matrix: m }) => command(CommandType.OBJECT_TRANSFORM, stableId, { pageIndex: 0, ...(NAMED ? { semanticText: true, sourceText: LINE } : {}), matrix: [m.a, m.b, m.c, m.d, m.e + 40, m.f - 60] }),
  'colouring it': ({ stableId }) => command(CommandType.OBJECT_SET_PROPERTIES, stableId, { pageIndex: 0, ...(NAMED ? { semanticText: true, sourceText: LINE } : {}), fillColor: COLOUR }),
  'more text': ({ stableId, bounds }) => command(CommandType.TEXT_REPLACE, stableId, { pageIndex: 0, text: `${LINE} neu`, sourceText: LINE, semanticText: true,
    fontOverride: false, allowNaturalWidth: true, sourceX: bounds.left, sourceY: HEIGHT - bounds.top, sourceW: bounds.right - bounds.left, sourceH: bounds.top - bounds.bottom }),
};


for (const named of [true, false]) for (const [name, edit] of Object.entries(EDITS)) {
  if (!named && name === 'more text') continue;
  test(`${name}${named ? '' : ' by its object alone'}: Undo to before the first click, then Redo everything`, async () => {
    NAMED = named;
    const bytes = await fixture();
    const session = await openSession(bytes);
    const file = async () => pieces((await session.engine.checkpoint()).bytes);
    const start = await pieces(bytes);
    // A change to something else, before the line is clicked for the first time.
    const first = (await session.inspect()).objects.find(object => object.text.trim() === 'Erster Name');
    await session.run(command(CommandType.OBJECT_SET_PROPERTIES, first.stableId, { pageIndex: 0, fillColor: { r: 90, g: 0, b: 0, a: 255 } }));
    const { line, object } = await session.click();
    assert.equal(line.members.length, 3);
    await session.run(edit({ ...object, stableId: line.stableId }));
    const done = await file();
    await session.kernel.undo();
    await session.kernel.undo();
    assert.deepEqual(await file(), start);
    await session.kernel.redo();
    await session.kernel.redo();
    assert.deepEqual(await file(), done, 'every piece of the line, and nothing else');
  });
}

// The random walks of 26 December 2026: "Currency" deleted, "EUR (€)" moved by a pixel, and Undo was refused ("This text
// line's object 2 of 6 is not bound to exactly one PDF object"). The deleted pieces' Stable IDs still named an index; the
// move bound them to the pieces that stand there now, and those lost their own.
test('a line moved after another was deleted: its pieces keep their Stable IDs, Undo and Redo work', async () => {
  NAMED = true;
  const bytes = await fixture();
  const session = await openSession(bytes);
  const file = async () => pieces((await session.engine.checkpoint()).bytes);
  const start = await pieces(bytes);
  const name = (await session.inspect()).objects.find(object => object.text.trim() === 'Erster Name');
  const gone = (await session.click(name.stableId)).line;
  assert.equal(gone.members.length, 2);
  await session.run(command(CommandType.OBJECT_DELETE, gone.stableId, { pageIndex: 0, semanticText: true, sourceText: gone.text }));
  const deleted = await file();
  assert.equal(deleted.length, 3);
  const { line, object } = await session.click();
  const ids = line.members.map(member => member.stableId);
  const { a, b, c, d, e, f } = object.matrix, matrix = x => ({ pageIndex: 0, matrix: [a, b, c, d, e + x, f] });
  await session.kernel.execute({ label: 'move', commands: [command(CommandType.OBJECT_TRANSFORM, line.stableId, matrix(-1))],
    inverseCommands: [command(CommandType.OBJECT_TRANSFORM, line.stableId, matrix(0))] });
  assert.deepEqual((await session.inspect()).objects.map(item => item.stableId).sort(), [...ids].sort(), 'no piece got another ID');
  const moved = await file();
  assert.notDeepEqual(moved, deleted);
  for (const [step, wanted] of [['undo', deleted], ['undo', start], ['redo', deleted], ['redo', moved], ['undo', deleted]]) {
    await session.kernel[step]();
    await session.inspect();
    assert.deepEqual(await file(), wanted, step);
  }
});

test('a click that stands for more than the step: Undo and Redo of the move leave the text beside it alone', async () => {
  NAMED = false;
  const bytes = await fixture();
  const session = await openSession(bytes);
  const file = async () => pieces((await session.engine.checkpoint()).bytes);
  const start = await pieces(bytes);
  const { line, object } = await session.click();
  const { a, b, c, d, e, f } = object.matrix, matrix = (x, y) => ({ pageIndex: 0, matrix: [a, b, c, d, e + x, f + y] });
  await session.kernel.execute({ label: 'move', commands: [command(CommandType.OBJECT_TRANSFORM, line.stableId, matrix(4, -2))],
    inverseCommands: [command(CommandType.OBJECT_TRANSFORM, line.stableId, matrix(0, 0))] });
  const done = await file();
  const everything = async () => {
    const { objects } = await session.inspect();
    const ids = objects.filter(item => item.typeName === 'text').sort((one, other) => one.matrix.e - other.matrix.e).map(item => item.stableId);
    await session.engine.bindSemanticText({ pageIndex: 0, memberStableIds: ids, carrierStableId: line.stableId });
  };
  await everything();
  await session.kernel.undo();
  assert.deepEqual(await file(), start, 'undone');
  await everything();
  await session.kernel.redo();
  assert.deepEqual(await file(), done, 'done again');
});

// "Slack," made shorter moves the "[20]" after it along, each piece by a command of its own. A click on "[20]" after the
// Undo put its four pieces together: the Redo for "[" alone did not find it any more and was refused each time, or moved
// all of them (pdfjs_wikipedia.pdf, 10 of 24 rounds).
test('a step for single pieces, Undo, a click that puts them together, Redo: each piece goes where it went', async () => {
  NAMED = false;
  const bytes = await fixture();
  const session = await openSession(bytes);
  const file = async () => pieces((await session.engine.checkpoint()).bytes);
  const start = await pieces(bytes);
  const texts = (await session.inspect()).objects.filter(item => item.typeName === 'text').sort((one, other) => one.matrix.e - other.matrix.e);
  const [, , ...three] = texts;
  const moves = (list, x) => list.map(({ stableId, matrix: m }) => command(CommandType.OBJECT_TRANSFORM, stableId, { pageIndex: 0, matrix: [m.a, m.b, m.c, m.d, m.e + x, m.f] }));
  for (const [what, list] of [['one piece', three.slice(0, 1)], ['all three, one by one', three]]) {
    await session.kernel.execute({ label: what, commands: moves(list, -7), inverseCommands: moves(list, 0) });
    const done = await file();
    assert.notDeepEqual(done, start);
    await session.kernel.undo();
    assert.deepEqual(await file(), start);
    await session.engine.bindSemanticText({ pageIndex: 0, memberStableIds: three.map(item => item.stableId), carrierStableId: three[0].stableId });
    await session.kernel.redo();
    assert.deepEqual(await file(), done, `${what}: done again`);
    await session.engine.bindSemanticText({ pageIndex: 0, memberStableIds: three.map(item => item.stableId), carrierStableId: three[0].stableId });
    await session.kernel.undo();
    assert.deepEqual(await file(), start, `${what}: undone again`);
  }
});

// What survives a restart is the store alone. Read the actual export in a third session: a successful recovery and
// even the right revision count used to mean just the comma had been changed.
const exported = async session => pieces((await session.engine.export()).bytes);

async function restart(original, bytes, store = original.store) {
  const record = await store.load('doc');
  const current = await openSession(record.checkpointBytes?.length ? record.checkpointBytes : bytes, store, {
    pageIds: [original.pageId], bindingSeeds: record.checkpointBindings, initialRevision: record.checkpointRevision,
    restoredCheckpoint: !!record.checkpointRevision,
  });
  const result = await current.kernel.recover({ fromCheckpointRevision: record.checkpointRevision, record });
  return { ...current, result };
}

for (const named of [false, true]) for (const [name, edit] of Object.entries(EDITS)) {
  if (!named && name === 'more text') continue;
  test(`journal: ${name}${named ? ' with the source text' : ''} survives a restart, Undo and Redo`, async () => {
    NAMED = named;
    const bytes = await fixture();
    const session = await openSession(bytes);
    const { line, object } = await session.click();
    await session.run(edit({ ...object, stableId: line.stableId }));
    const done = await exported(session);
    const recovered = await restart(session, bytes);
    assert.equal(recovered.result.recoveredTransactions, 1);
    assert.deepEqual(await exported(recovered), done);
    await recovered.kernel.undo();
    assert.deepEqual(await exported(recovered), await pieces(bytes));
    await recovered.kernel.redo();
    assert.deepEqual(await exported(recovered), done);
    const again = await restart(recovered, bytes);
    assert.equal(again.result.recoveredTransactions, 3);
    assert.deepEqual(await exported(again), done);
  });
}

test('journal: an object on page two before a text edit on page one survives opening on page one', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([500, HEIGHT]).drawText('First', { x: 40, y: 120 });
  pdf.addPage([500, HEIGHT]).drawRectangle({ x: 40, y: 80, width: 40, height: 30 });
  const bytes = await pdf.save({ useObjectStreams: false });
  const pageIds = ['first', 'second'];
  const session = await openSession(bytes, new MemoryCommandJournalStore(), { pageIds });
  const second = async current => (await current.engine.inspectPage({ pageId: pageIds[1], pageIndex: 1 }))
    .objects.find(item => item.typeName === 'path');
  const object = await second(session);
  const { a, b, c, d, e, f } = object.matrix;
  await session.run(command(CommandType.OBJECT_TRANSFORM, object.stableId, { matrix: [a, b, c, d, e + 30, f] }));
  const first = (await session.inspect()).objects.find(item => item.text === 'First');
  await session.run(command(CommandType.OBJECT_SET_PROPERTIES, first.stableId, { pageIndex: 0, fillColor: COLOUR }));

  const restored = await openSession(bytes, session.store, { pageIds });
  await restored.inspect();
  const recovery = await restored.kernel.recover();
  assert.equal(recovery.recoveredTransactions, 2);
  assert.equal((await session.store.load('doc')).entries.length, 2);
  const file = await openSession((await restored.engine.export()).bytes, new MemoryCommandJournalStore(), { pageIds });
  assert.equal((await second(file)).matrix.e, e + 30);
  assert.equal((await file.inspect()).objects.find(item => item.text === 'First').fillColor.r, COLOUR.r);
});

test('journal: a move with no page locator, Undo, then Redo from a portable checkpoint', async () => {
  const bytes = await fixture();
  const session = await openSession(bytes);
  const { line, object } = await session.click();
  const { a, b, c, d, e, f } = object.matrix;
  const move = x => command(CommandType.OBJECT_TRANSFORM, line.stableId, { matrix: [a, b, c, d, e + x, f] });
  await session.kernel.execute({ commands: [move(12)], inverseCommands: [move(0)] });
  const done = await exported(session);
  const recovered = await restart(session, bytes);
  assert.deepEqual(await exported(recovered), done);
  await recovered.kernel.undo();
  const undone = await restart(recovered, bytes);
  assert.deepEqual(await exported(undone), await pieces(bytes));
  const store = new MemoryCommandJournalStore();
  await importPortablePdfNativeState({ store, documentKey: 'doc', state: await undone.kernel.exportPortableState() });
  const project = await restart(undone, bytes, store);
  assert.equal(project.result.checkpointedTransactions, 2);
  // A click after reopening can stand for a different set of pieces.
  const ids = (await project.inspect()).objects.map(item => item.stableId);
  await project.engine.bindSemanticText({ pageIndex: 0, memberStableIds: ids, carrierStableId: line.stableId });
  await project.kernel.redo();
  assert.deepEqual(await exported(project), done);
  const record = await store.load('doc');
  assert.equal(record.entries[0].targetPageIds[line.stableId], session.pageId);
  assert.equal(record.entries[0].linePieces[line.stableId].length, 3);
  assert.equal(record.entries[0].linePieces, record.entries[2].linePieces, 'equal recipes shared in storage');
});

test('journal: an ambiguous old step stops before the write and leaves the saved journal intact', async () => {
  NAMED = false;
  const bytes = await fixture();
  const session = await openSession(bytes);
  const { line } = await session.click();
  await session.run(EDITS['deleting it'](line));
  const record = await session.store.load('doc');
  delete record.entries[0].linePieces;
  delete record.entries[0].targetPageIds;
  await session.store.save('doc', record);
  const current = await openSession(bytes, session.store, { pageIds: [session.pageId] });
  await current.inspect();
  await assert.rejects(current.kernel.recover(), /pieces of (?:this|the) text/i);
  assert.equal(current.engine.revision, 0);
  assert.deepEqual(await exported(current), await pieces(bytes));
  assert.deepEqual((await session.store.load('doc')).entries, record.entries);
});

for (const checkpoint of [false, true]) {
  test(`journal: a native group's page and members survive ${checkpoint ? 'a checkpoint' : 'a restart before inspection'}`, async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([500, HEIGHT]);
    for (const x of [80, 140]) page.drawRectangle({ x, y: 120, width: 40, height: 60 });
    const bytes = await pdf.save({ useObjectStreams: false });
    const session = await openSession(bytes);
    const memberIds = (await session.inspect()).objects.filter(item => item.typeName === 'path').map(item => item.stableId);
    assert.equal(memberIds.length, 2);
    const group = command(CommandType.GROUP_SET, 'group', { memberIds, materializeAsForm: true });
    const ungroup = command(CommandType.GROUP_SET, 'group', { ungroup: true });
    await session.kernel.execute({ commands: [group], inverseCommands: [ungroup] });
    if (checkpoint) await session.kernel.checkpoint();
    const current = await restart(session, bytes);
    const undone = await current.kernel.undo();
    assert.deepEqual(undone.effects[0].memberIds, memberIds);
    await current.kernel.redo();
  });
}

test('journal: a line moved through a logical group keeps its pieces without the click', async () => {
  const bytes = await fixture();
  const session = await openSession(bytes);
  const { line, object } = await session.click();
  const { a, b, c, d, e, f } = object.matrix;
  await session.kernel.execute({ commands: [command(CommandType.GROUP_SET, 'selection',
    { memberIds: [line.stableId], matrix: [a, b, c, d, e + 40, f - 60] })] });
  const done = await exported(session);
  assert.notDeepEqual(done, await pieces(bytes));
  const recovered = await restart(session, bytes);
  assert.equal(recovered.result.recoveredTransactions, 1);
  assert.deepEqual(await exported(recovered), done);
});

test('journal: an old step with verified source text still works, an ambiguous one after it leaves it alone', async () => {
  const bytes = await fixture();
  const session = await openSession(bytes);
  const first = (await session.inspect()).objects.find(item => item.text === 'Erster Name');
  await session.run(command(CommandType.OBJECT_SET_PROPERTIES, first.stableId, {
    pageIndex: 0, semanticText: true, sourceText: first.text, fillColor: COLOUR,
  }));
  const before = await exported(session);
  const { line } = await session.click();
  await session.run(command(CommandType.OBJECT_DELETE, line.stableId, { pageIndex: 0 }));
  const record = await session.store.load('doc');
  for (const entry of record.entries) {
    delete entry.linePieces;
    delete entry.targetPageIds;
  }
  await session.store.save('doc', record);
  const current = await openSession(bytes, session.store, { pageIds: [session.pageId] });
  await assert.rejects(current.kernel.recover(), /pieces of (?:this|the) text/i);
  assert.equal(current.engine.revision, 1);
  assert.deepEqual(await exported(current), before);
  assert.deepEqual((await session.store.load('doc')).entries, record.entries);
});

test('journal: Undo after a restart can remove a text object inserted by the very same step', async () => {
  const bytes = await fixture();
  const session = await openSession(bytes);
  await session.inspect();
  const id = 'added-text';
  const insert = command(CommandType.OBJECT_INSERT, id, {
    pageIndex: 0, bounds: { left: 30, bottom: 60, right: 200, top: 85 },
    kind: 'text', text: 'New text', fontName: 'Helvetica', fontSize: 12, fillColor: COLOUR,
  });
  await session.kernel.execute({ commands: [insert], inverseCommands: [
    command(CommandType.OBJECT_DELETE, id, { pageIndex: 0 }),
  ] });
  const current = await restart(session, bytes);
  assert.ok((await exported(current)).some(object => object.text === 'New text'));
  await current.kernel.undo();
  assert.deepEqual(await exported(current), await pieces(bytes));
});

test('journal: a legacy checkpoint is safe to open, its ambiguous Redo is refused before writing', async () => {
  const bytes = await fixture();
  const session = await openSession(bytes);
  const { line } = await session.click();
  await session.run(command(CommandType.OBJECT_DELETE, line.stableId, { pageIndex: 0 }));
  await session.kernel.undo();
  await session.kernel.checkpoint();
  const record = await session.store.load('doc');
  delete record.entries[0].linePieces;
  delete record.entries[0].targetPageIds;
  await session.store.save('doc', record);
  const current = await restart(session, bytes);
  assert.equal(current.result.checkpointedTransactions, 2);
  await assert.rejects(current.kernel.redo(), /pieces of the text/i);
  assert.equal(current.engine.revision, 2);
  assert.deepEqual(await exported(current), await pieces(bytes));
});

test('journal: the only object of a page is an unambiguous old target even without a text hint', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([500, HEIGHT]).drawText('A single object', { x: 50, y: 120 });
  const bytes = await pdf.save({ useObjectStreams: false });
  const session = await openSession(bytes);
  const { objects } = await session.inspect();
  assert.equal(objects.length, 1);
  await session.run(command(CommandType.OBJECT_DELETE, objects[0].stableId, { pageIndex: 0 }));
  const record = await session.store.load('doc');
  delete record.entries[0].linePieces;
  delete record.entries[0].targetPageIds;
  await session.store.save('doc', record);
  const current = await restart(session, bytes);
  assert.equal(current.result.recoveredTransactions, 1);
  assert.deepEqual(await exported(current), []);
});

async function oldMove({ single = false, offset = 0, named = false, edited = false } = {}) {
  const bytes = await fixture();
  const session = await openSession(bytes);
  const target = single ? (await session.inspect()).objects.find(item => item.text === 'Erster Name')
    : (await session.click()).object;
  const { stableId, text, matrix: m } = target;
  const pageId = session.pageId;
  const sourceId = pageId + ':txt:native:' + stableId;
  await session.run(command(CommandType.OBJECT_TRANSFORM, stableId, {
    matrix: [m.a, m.b, m.c, m.d, m.e + 40, m.f - 60],
    ...(named ? { semanticText: true, sourceText: text, semanticSourceId: sourceId } : {}),
  }));
  const record = await session.store.load('doc');
  const [entry] = record.entries;
  delete entry.linePieces;
  delete entry.targetPageIds;
  const pages = [{ id: pageId, height: HEIGHT }];
  const edit = { pageId, sourceId, sourceText: text, sourceBaselineX: m.e + offset, sourceBaselineY: HEIGHT - m.f };
  entry.uiTransition = {
    before: { pages, textEdits: edited ? { [sourceId]: { ...edit, currentText: text, sourceText: 'old',
      targetSourceBaselineX: m.e + offset, targetSourceBaselineY: HEIGHT - m.f } } : {} },
    after: { pages, textEdits: { [sourceId]: { ...edit, targetSourceBaselineX: m.e + 40, targetSourceBaselineY: HEIGHT - m.f + 60 } } },
  };
  await session.store.save('doc', record);
  return { bytes, session, stableId, record };
}

for (const options of [{ single: true }, { named: true }, {}, { edited: true }]) {
  test('old journal finds the exact line from the saved editor state ' + JSON.stringify(options), async () => {
    const { bytes, session, stableId } = await oldMove(options);
    const expected = await exported(session);
    const restored = await restart(session, bytes);
    assert.deepEqual(await exported(restored), expected);
    await restored.kernel.undo();
    await restored.kernel.redo();
    assert.deepEqual(await exported(restored), expected);
    const [entry] = (await restored.store.load('doc')).entries;
    assert.equal(entry.linePieces[stableId].length, options.single ? 1 : 3);
    assert.equal(entry.targetPageIds[stableId], session.pageId);
  });
}

test('old journal never picks the nearest line, even with its text and its carrier', async () => {
  const { bytes, session, record } = await oldMove({ offset: 0.1 });
  await assert.rejects(restart(session, bytes), /pieces of (?:this|the) text/i);
  assert.deepEqual((await session.store.load('doc')).entries, record.entries);
});

test('trying the old interpretation requires the user to select that exact ambiguous step', async () => {
  const { bytes, session, record } = await oldMove({ single: true, offset: 0.1 });
  const fresh = () => openSession(bytes, session.store, { pageIds: [session.pageId] });
  const first = await fresh();
  await assert.rejects(first.kernel.recover(), /pieces of (?:this|the) text/i);
  const step = first.kernel.interruptedReplay;
  assert.equal(step.canTryLegacy, true);
  const other = await fresh();
  await assert.rejects(other.kernel.recover({ tryLegacyFrom: { ...step, transactionId: 'another' } }), /pieces of (?:this|the) text/i);
  const preview = await fresh();
  const choice = await preview.kernel.recover({ stopBefore: step });
  assert.equal(choice.missing.canTryLegacy, true);
  assert.match(choice.missing.description, /Moved text “Erster Name” on page 1/u);
  assert.deepEqual((await session.store.load('doc')).entries, record.entries);
  const reviewed = await fresh();
  const result = await reviewed.kernel.recover({ tryLegacyFrom: step });
  assert.deepEqual(result.review, [choice.missing.description]);
  assert.deepEqual(await exported(reviewed), await exported(session));
});

// An Undo that is refused stayed on top of the history, and no step before it could be undone either. It goes back with the
// steps before it to a whole copy of the document, or to the opened file; Redo brings those back one by one.
for (const kind of ['a copy before the last two', 'only the opened file', 'only the opened file, the same line twice', 'only the opened file, one step']) {
  test(`a refused Undo leaves the steps before it in reach: ${kind}, also after a restart`, async () => {
    NAMED = true;
    const bytes = await fixture(), start = { targetId: 'doc', resource: { hash: createHash('sha256').update(bytes).digest('hex'), kind: 'pdf-snapshot', pageIds: null, bindings: [], bytes } };
    let session = await openSession(bytes);
    start.resource.pageIds = [session.pageId];
    const file = async () => pieces((await session.engine.checkpoint()).bytes);
    const states = [await file()];
    const move = async (stableId, x) => {
      const { line, object } = await session.click(stableId);
      const { a, b, c, d, e, f } = object.matrix, matrix = by => ({ pageIndex: 0, matrix: [a, b, c, d, e + by, f] });
      await session.kernel.execute({ label: 'text-drop', commands: [command(CommandType.OBJECT_TRANSFORM, line.stableId, { ...matrix(x), sourceText: line.text })],
        inverseCommands: [command(CommandType.OBJECT_TRANSFORM, line.stableId, matrix(0))] });
      states.push(await file());
    };
    const name = (await session.inspect()).objects.find(object => object.text.trim() === 'Erster Name').stableId;
    if (!kind.endsWith('one step')) await move(name, -20);
    if (kind.startsWith('a copy')) {
      const { line, object } = await session.click(name);
      await session.run(EDITS['colouring it']({ ...object, stableId: line.stableId }));
      states.push(await file());
    }
    await move(kind.endsWith('twice') ? name : null, 30);
    const steps = states.length - 1, back = kind.startsWith('a copy') ? 2 : steps, fromStart = !kind.startsWith('a copy');
    assert.equal(session.kernel.wayPastBlockedStep, null, 'nothing refused yet');

    const apply = session.engine.applyTransaction;
    session.engine.applyTransaction = async () => { throw new Error('refused'); };
    await assert.rejects(session.kernel.undo(), /refused/);
    session.engine.applyTransaction = apply;
    assert.match(session.kernel.blockedEntry.description, /^Moved text “.*(Erster Name|Zweiter Name).*” on page 1$/u);
    assert.deepEqual(session.kernel.wayPastBlockedStep, { together: back, fromStart });
    await assert.rejects(session.kernel.undo({ together: back + 1 }), /cannot be undone together/);
    await assert.rejects(session.kernel.undo({ together: back, start: fromStart ? null : start }), /cannot be undone together/);
    await session.kernel.undo({ together: back, start: fromStart ? start : null });
    assert.equal(session.seen.slice(0, -1).includes(session.seen.at(-1)), false, 'for the pictures it is none of the steps before');
    let at = steps - back;
    assert.deepEqual(await file(), states[at], 'gone back');
    assert.equal(session.kernel.undoDepth, at);
    for (let round = 0; round < 3; round += 1) {
      if (round) {
        await session.kernel.idle();
        session = await restart(session, bytes);
        assert.deepEqual(await file(), states[at], 'the reopened document');
        assert.equal(session.kernel.undoDepth, at);
      }
      const walk = round === 1 ? [...Array(at).fill('undo'), ...Array(steps).fill('redo')] : [...Array(steps - at).fill('redo'), ...Array(steps).fill('undo'), 'redo'];
      for (const step of walk) {
        await session.kernel[step]();
        await session.inspect();
        at += step === 'undo' ? -1 : 1;
        assert.deepEqual(await file(), states[at], `round ${round}: ${step} to step ${at}`);
      }
    }
  });
}
