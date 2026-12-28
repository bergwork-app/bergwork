import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { addPageTransferCommands } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

// Undo/Redo replays commands without the page inspection that preceded the
// original edit, and the editor re-inspects only visible pages after a history
// step (planHistoryInspections). The corpus suite found Redo refused after a
// page-structure Redo ("Stable binding … is not live in the current Page
// Epoch", "Command target could not be rebound") and transparent-page inserts
// refused on Redo although the original edit was accepted. Each test replays
// Undo/Redo with no inspection between history steps.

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

async function textPages(count, { blankLast = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < count; index += 1) {
    const page = pdf.addPage([400, 300]);
    if (blankLast && index === count - 1) continue;
    page.drawText(`Page ${index + 1} first line`, { x: 40, y: 220, size: 16, font });
    page.drawText(`Page ${index + 1} second line`, { x: 40, y: 160, size: 16, font });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

let counter = 0;
const uid = prefix => `${prefix}-${++counter}`;

async function openSession(api, bytes, pageIds) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await api.executeEngineSessionRequest(api.pdfium, request)).response; },
    close() {},
  } });
  const opened = await engine.open(bytes, { pageIds, warmFidelityBaseline: false });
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

const textOn = (inspection, needle) => inspection.objects.find(object =>
  object.typeName === 'text' && String(object.text || '').includes(needle));

test('Redo of an object edit after a page-structure Redo rebinds its off-screen target', async t => {
  const api = await runtime(t);
  for (const structure of ['page.move', 'page.delete', 'page.duplicate']) {
    const session = await openSession(api, await textPages(4), ['a', 'b', 'c', 'd']);
    try {
      for (let index = 0; index < 4; index += 1) await session.inspect(index);
      if (structure === 'page.move') await session.topology(structure, 'a', { destinationIndex: 3 });
      if (structure === 'page.delete') await session.topology(structure, 'a', { pageIndex: 0 });
      if (structure === 'page.duplicate') await session.topology(structure, 'a', { pageIndex: 1, newPageId: 'a-copy' });
      // As in the editor: the user scrolls to page c, which is inspected and edited.
      const pageIndex = session.pageIds.indexOf('c');
      const target = textOn(await session.inspect(pageIndex), 'Page 3 second');
      await session.moveObject(pageIndex, target, 25);
      assert.equal(await session.replayAll(), 2, structure);
      const moved = textOn(await session.inspect(session.pageIds.indexOf('c')), 'Page 3 second');
      assert.equal(moved.stableId, target.stableId, structure);
      assert.ok(Math.abs(moved.matrix.e - (target.matrix.e + 25)) < 0.01, structure);
    } finally {
      await session.engine.close();
    }
  }
});

test('Redo after a page-structure Redo finds a target first inspected after the page change', async t => {
  // As in the editor: page c is first shown (inspected) after the page move,
  // so the pre-move snapshot that Undo restores has no binding for its
  // objects, and the nudge command carries no page locator.
  const api = await runtime(t);
  const session = await openSession(api, await textPages(4), ['a', 'b', 'c', 'd']);
  try {
    await session.inspect(0);
    await session.topology('page.move', 'a', { destinationIndex: 3 });
    const pageIndex = session.pageIds.indexOf('c');
    const target = textOn(await session.inspect(pageIndex), 'Page 3 first');
    await session.moveObject(pageIndex, target, 12, { pageLocator: false });
    assert.equal(await session.replayAll(), 2);
    const moved = textOn(await session.inspect(session.pageIds.indexOf('c')), 'Page 3 first');
    assert.equal(moved.stableId, target.stableId);
    assert.ok(Math.abs(moved.matrix.e - (target.matrix.e + 12)) < 0.01);
  } finally {
    await session.engine.close();
  }
});

test('a new object\'s Stable ID does not depend on its page\'s index at first inspection', async t => {
  const api = await runtime(t);
  const bytes = await textPages(3);
  const first = await openSession(api, bytes, ['a', 'b', 'c']);
  const second = await openSession(api, bytes, ['a', 'b', 'c']);
  try {
    const inPlace = textOn(await first.inspect(2), 'Page 3 first');
    await second.topology('page.move', 'c', { destinationIndex: 0 });
    const afterMove = textOn(await second.inspect(0), 'Page 3 first');
    assert.equal(afterMove.stableId, inPlace.stableId);
  } finally {
    await first.engine.close();
    await second.engine.close();
  }
});

test('Redo identifies an object that only the inspection after a snapshot step bound', async t => {
  const api = await runtime(t);
  const bytes = await textPages(3, { blankLast: true });
  const session = await openSession(api, bytes, ['a', 'b', 'c']);
  try {
    for (let index = 0; index < 3; index += 1) await session.inspect(index);
    // A stamp-like snapshot step: new page content, bindings of the state before.
    const before = await session.snapshot();
    const stamped = await PDFDocument.load(before.bytes);
    const font = await stamped.embedFont(StandardFonts.Helvetica);
    for (const page of stamped.getPages()) page.drawText('STAMP', { x: 300, y: 20, size: 10, font, opacity: 0.9 });
    const stampedBytes = new Uint8Array(await stamped.save({ useObjectStreams: false }));
    const { createHash } = await import('node:crypto');
    const after = { hash: createHash('sha256').update(stampedBytes).digest('hex'), kind: 'pdf-snapshot',
      pageIds: [...before.pageIds], bytes: stampedBytes,
      bindings: JSON.parse(new TextDecoder().decode(before.bindingsSidecar)) };
    await session.kernel.registerResource(after);
    await session.execute([session.restore(uid('stamp'), after)], [session.restore(uid('unstamp'), before)]);

    // Move the stamp on page b (bound only by this inspection).
    const stamp = textOn(await session.inspect(1), 'STAMP');
    assert.ok(stamp?.stableId);
    await session.moveObject(1, stamp, -30);
    // Insert text on page c, blank before the stamp: its only content is the
    // transparent stamp, so the regeneration probe needs that stamp bound as
    // its sentinel, and the pre-stamp bindings have none on this page.
    await session.inspect(2);
    const textId = uid('text');
    await session.execute([createPdfCommand({ commandId: uid('insert'), type: CommandType.OBJECT_INSERT, targetId: textId,
      payload: { pageIndex: 2, bounds: { left: 200, bottom: 100, right: 360, top: 130 }, kind: 'text', text: 'Inserted',
        fontName: 'Helvetica', fontSize: 12, fillColor: { r: 17, g: 17, b: 17, a: 255 }, textBlock: true,
        block: { width: 160, height: 30, fontSize: 12, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' } } })],
    [createPdfCommand({ commandId: uid('remove'), type: CommandType.OBJECT_DELETE, targetId: textId, payload: {} })]);

    assert.equal(await session.replayAll(), 3);
    const moved = textOn(await session.inspect(1), 'STAMP');
    assert.equal(moved.stableId, stamp.stableId);
    assert.ok(Math.abs(moved.matrix.e - (stamp.matrix.e - 30)) < 0.01);
    assert.ok(textOn(await session.inspect(2), 'Inserted'));
  } finally {
    await session.engine.close();
  }
});

test('a page command keeps the moved page\'s bindings live: the next edit needs no inspection (PDF-F15)', async t => {
  const api = await runtime(t);
  const session = await openSession(api, await textPages(2), ['a', 'b']);
  try {
    await session.inspect(0);
    const target = textOn(await session.inspect(1), 'Page 2 first');
    await session.topology('page.move', 'b', { destinationIndex: 0 });
    // The page's content did not change: its binding moved to index 0 at the page's epoch, and the edit checks the
    // object at the binding's locator against its fingerprint (locatePageObjectForEdit) instead of a new inspection.
    const binding = session.worker.bindings.get(target.stableId);
    assert.equal(binding.pageIndex, 0);
    assert.equal(binding.locator.objectIndex, target.objectIndex);
    await session.moveObject(0, target, 10);
    const moved = textOn(await session.inspect(0), 'Page 2 first');
    assert.equal(moved.stableId, target.stableId);
    assert.ok(Math.abs(moved.matrix.e - (target.matrix.e + 10)) < 0.01);
  } finally {
    await session.engine.close();
  }
});

// undo-stuck-before-a-page-with-transparency: an object put on another page left its own page without a refusal, but every
// put on a page with transparency was refused, so the Undo of the move stayed at the top of the history for good and
// everything before it was out of reach.
async function pagesWithTransparency(transparent) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([400, 300]);
    if (transparent.includes(index)) page.drawRectangle({ x: 20, y: 20, width: 200, height: 60, color: rgb(0.2, 0.5, 0.9), opacity: 0.4 });
    page.drawText(`Page ${index + 1} first line`, { x: 40, y: 220, size: 16, font });
    page.drawText(`Page ${index + 1} second line`, { x: 40, y: 160, size: 16, font });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

/** The commands the editor sends for a drag to another page. */
async function toOtherPage(session, object, from, to, dy) {
  const commands = [], inverse = [], prefix = uid('transfer'), m = object.matrix;
  const page = index => ({ id: session.pageIds[index], sourceIndex: index });
  addPageTransferCommands((type, payload, inversePayload, inverseType) => {
    commands.push(createPdfCommand({ commandId: `${prefix}:${commands.length}`, type, targetId: object.stableId, payload }));
    inverse.unshift(createPdfCommand({ commandId: `${prefix}:inv${commands.length}`, type: inverseType, targetId: object.stableId, payload: inversePayload }));
  }, { currentObject: object, matrix: [m.a, m.b, m.c, m.d, m.e, m.f + dy], previous: {}, sourcePage: page(from), page: page(to),
    liveBeforeSemanticLocator: { sourceText: object.text }, liveAfterSemanticLocator: { sourceText: object.text } });
  return session.execute(commands, inverse);
}

for (const [name, transparent] of [['its own page', [0]], ['the other page', [1]], ['both pages', [0, 1]]]) {
  test(`an object moves to another page and every step before it can be undone, transparency on ${name}`, async t => {
    const api = await runtime(t);
    const session = await openSession(api, await pagesWithTransparency(transparent), ['a', 'b']);
    const texts = async index => (await session.inspect(index)).objects.filter(object => object.typeName === 'text').map(object => object.text);
    try {
      const start = [await texts(0), await texts(1)];
      await session.moveObject(0, textOn(await session.inspect(0), 'Page 1 second'), 10);
      await toOtherPage(session, textOn(await session.inspect(0), 'Page 1 first'), 0, 1, 40);
      // Later edits on both pages: the bindings the move left behind are of an older state of each page.
      await session.moveObject(1, textOn(await session.inspect(1), 'Page 2 second'), 15);
      await toOtherPage(session, textOn(await session.inspect(0), 'Page 1 second'), 0, 1, 25);
      const moved = [await texts(0), await texts(1)];
      assert.deepEqual(moved, [[], ['Page 2 first line', 'Page 2 second line', 'Page 1 first line', 'Page 1 second line']]);
      let undone = 0;
      while (session.kernel.canUndo) {
        await session.kernel.undo();
        undone += 1;
      }
      assert.equal(undone, 4);
      assert.deepEqual([await texts(0), await texts(1)], start, 'the start, in its order');
      while (session.kernel.canRedo) await session.kernel.redo();
      assert.deepEqual([await texts(0), await texts(1)], moved);
    } finally {
      await session.engine.close();
    }
  });
}
