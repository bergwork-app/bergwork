import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

// refused-change-is-taken-back: a change that failed after its first write locked the document ("Editing and export paused"):
// no Undo, no saving, only a reopened file. Every commit keeps a copy of the document; the failed one goes back to it.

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

const move = (object, dx, id = uid('move')) => {
  const m = object.matrix;
  return createPdfCommand({ commandId: id, type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId,
    payload: { pageIndex: 0, matrix: [m.a, m.b, m.c, m.d, m.e + dx, m.f] } });
};
const places = async session => (await session.inspect(0)).objects.map(object => [object.text, Math.round(object.matrix.e)]);

/** Lets the next page rewrite fail, after the objects were changed. */
function failNextWrite(pdfium) {
  const write = pdfium.FPDFPage_GenerateContent;
  let failed = 0;
  pdfium.FPDFPage_GenerateContent = (...args) => {
    failed += 1;
    pdfium.FPDFPage_GenerateContent = write;
    void args;
    return 0;
  };
  for (const name of ['EPDFPage_GenerateSplicedContent', 'EPDFPage_GenerateTransformOnlyContent']) {
    const own = pdfium[name];
    if (typeof own === 'function') pdfium[name] = (...args) => (failed ? own(...args) : 99);
  }
  return () => failed;
}

for (const when of ['the first change', 'a later change']) {
  test(`${when} fails while it is written: refused, the document stays open and is the one before`, async t => {
    const api = await runtime(t);
    const session = await openSession(api, await textPages(2), ['a', 'b']);
    try {
      const first = textOn(await session.inspect(0), 'Page 1 first'), second = textOn(await session.inspect(0), 'Page 1 second');
      if (when === 'a later change') await session.moveObject(0, second, 10);
      const before = await places(session), steps = session.worker.revision;
      const epochs = [...session.worker.pageEpochs];
      const failed = failNextWrite(api.pdfium);
      await assert.rejects(session.execute([move(first, 30)], [move(first, 0)]), error => {
        assert.equal(error.code, 'transaction-rejected');
        assert.equal(error.details?.takenBack, true);
        return true;
      });
      assert.equal(failed(), 1, 'it failed in the write');
      assert.equal(session.worker.tainted, false);
      assert.equal(session.worker.revision, steps);
      assert.deepEqual([...session.worker.pageEpochs], epochs, 'the pages keep their epochs: the editor goes on with what it knows');
      // The same change again, addressed as the editor does it, without looking at the page anew; then everything undone.
      await session.moveObject(0, first, 30, { pageLocator: false });
      assert.deepEqual(await places(session), before.map(([text, x]) => [text, text.includes('first') ? x + 30 : x]));
      while (session.kernel.canUndo) await session.kernel.undo();
      assert.deepEqual(await places(session), [['Page 1 first line', 40], ['Page 1 second line', 40]]);
      assert.ok((await session.engine.export()).bytes.length > 0, 'it can be saved');
    } finally {
      await session.engine.close();
    }
  });
}

// An Undo that brings the whole document back (text, style, delete) left its copy without a revision: the change after it,
// often the Redo, locked the document when it failed (take-back-after-undo; pdfjs_wikipedia.pdf, 1 of 10 rounds).
for (const what of ['the Redo', 'a new change']) {
  test(`${what} right after an Undo by snapshot fails, twice: taken back each time, then it is done`, async t => {
    const api = await runtime(t);
    const session = await openSession(api, await textPages(1), ['a']);
    try {
      const first = textOn(await session.inspect(0), 'Page 1 first'), start = await places(session);
      const before = await session.snapshot();
      await session.execute([move(first, 30)], [session.restore(uid('undo'), before)]);
      const done = await places(session);
      await session.kernel.undo();
      assert.deepEqual(await places(session), start);
      const steps = session.worker.revision, epochs = [...session.worker.pageEpochs];
      const again = async () => (what === 'the Redo' ? session.kernel.redo()
        : session.execute([move(textOn(await session.inspect(0), 'Page 1 first'), 30)], [move(first, 0)]));
      for (const time of [1, 2]) {
        const failed = failNextWrite(api.pdfium);
        await assert.rejects(again(), { code: 'transaction-rejected' }, `time ${time}`);
        assert.equal(failed(), 1, 'it failed in the write');
        assert.equal(session.worker.tainted, false);
        assert.equal(session.worker.revision, steps);
        assert.deepEqual([...session.worker.pageEpochs], epochs);
        assert.deepEqual(await places(session), start, 'the document is the one before');
      }
      await again();
      assert.deepEqual(await places(session), done);
      assert.ok((await session.engine.export()).bytes.length > 0, 'it can be saved');
    } finally {
      await session.engine.close();
    }
  });
}

// Every way the document of a session is exchanged or written has to leave a copy the next failure goes back to.
test('after every change of the document, Undo, Redo and page command a failure is taken back', async t => {
  const api = await runtime(t);
  const session = await openSession(api, await textPages(3), ['a', 'b', 'c']);
  const line = async () => textOn(await session.inspect(session.pageIds.indexOf('a')), 'Page 1 first');
  const shift = async (inverse, dx = 30) => {
    const object = await line(), { a, b, c, d, e, f } = object.matrix, pageIndex = session.pageIds.indexOf('a');
    const command = x => createPdfCommand({ commandId: uid('move'), type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId, payload: { pageIndex, matrix: [a, b, c, d, e + x, f] } });
    return session.execute([command(dx)], [inverse ? session.restore(uid('undo'), inverse) : command(0)]);
  };
  const history = async step => { const result = await session.kernel[step](); if (Array.isArray(result?.pageIds)) session.pageIds = [...result.pageIds]; };
  const rotate = rotation => session.execute([createPdfCommand({ commandId: uid('turn'), type: CommandType.PAGE_ROTATE, targetId: 'b', payload: { pageIndex: 1, rotation } })],
    [createPdfCommand({ commandId: uid('turn'), type: CommandType.PAGE_ROTATE, targetId: 'b', payload: { pageIndex: 1, rotation: 0 } })]);
  const WAYS = [
    ['the file opened', async () => {}], ['a change', () => shift()], ['its Undo', () => history('undo')], ['its Redo', () => history('redo')],
    ['a change with a snapshot', async () => shift(await session.snapshot())], ['its Undo by snapshot', () => history('undo')], ['its Redo', () => history('redo')],
    ['a page turned', () => rotate(1)], ['its Undo', () => history('undo')], ['its Redo', () => history('redo')],
    ['a page deleted', () => session.topology(CommandType.PAGE_DELETE, 'c', { pageIndex: 2 })], ['its Undo', () => history('undo')], ['its Redo', () => history('redo')],
    ['a page doubled', () => session.topology(CommandType.PAGE_DUPLICATE, 'b', { pageIndex: 1, newPageId: 'copy' })], ['its Undo', () => history('undo')],
    ['a page moved', () => session.topology(CommandType.PAGE_MOVE, 'a', { destinationIndex: 1 })], ['its Undo', () => history('undo')], ['its Redo', () => history('redo')],
  ];
  try {
    for (const [at, [name, act]] of WAYS.entries()) {
      const what = `${at}: ${name}`;
      await act();
      const steps = session.worker.revision, x = Math.round((await line()).matrix.e);
      for (const time of [1, 2]) {
        const failed = failNextWrite(api.pdfium);
        const object = await line(), { a, b, c, d, e, f } = object.matrix;
        await assert.rejects(session.engine.applyTransaction({ transactionId: uid('fails'), sessionId: session.engine.sessionId, baseRevision: steps, resourceHashes: [],
          commands: [createPdfCommand({ commandId: uid('fails'), type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId,
            payload: { pageIndex: session.pageIds.indexOf('a'), matrix: [a, b, c, d, e + 9, f] } })] }),
        error => error.code === 'transaction-rejected' && error.details?.takenBack === true, `${what}, failure ${time}`);
        assert.equal(failed(), 1, `${what}: it failed in the write`);
      }
      assert.equal(session.worker.revision, steps, what);
      assert.equal(Math.round((await line()).matrix.e), x, `${what}: the line stands where it stood`);
    }
    while (session.kernel.canUndo) await history('undo');
    assert.deepEqual(session.pageIds, ['a', 'b', 'c']);
    assert.equal(Math.round((await line()).matrix.e), 40, 'everything undone');
  } finally {
    await session.engine.close();
  }
});

test('without a copy of the document it is locked as before', async t => {
  const api = await runtime(t);
  const session = await openSession(api, await textPages(1), ['a']);
  try {
    const first = textOn(await session.inspect(0), 'Page 1 first');
    session.worker.committedSnapshotBytes = null;
    failNextWrite(api.pdfium);
    await assert.rejects(session.execute([move(first, 30)], [move(first, 0)]), { code: 'session-tainted' });
    assert.equal(session.worker.tainted, true);
  } finally {
    await session.engine.close().catch(() => {});
  }
});

async function savedPlaces(api, bytes) {
  const reopened = await openSession(api, bytes, ['a', 'b']);
  try {
    return await places(reopened);
  } finally {
    await reopened.engine.close();
  }
}

test('a refused page deletion leaves a copy for a failed write immediately afterwards', async t => {
  const api = await runtime(t);
  const session = await openSession(api, await textPages(2), ['a', 'b']);
  try {
    await session.moveObject(0, textOn(await session.inspect(0), 'first'), 30);
    const before = await places(session);
    const apply = api.pdfium.EPDFPageOps_Apply;
    let applied;
    api.pdfium.EPDFPageOps_Apply = (...args) => {
      applied = apply(...args);
      return 1;
    };
    await assert.rejects(session.topology(CommandType.PAGE_DELETE, 'b', { pageIndex: 1 }), /page/i);
    assert.equal(applied, 0, 'the page really was deleted before the rollback');
    assert.deepEqual(await places(session), before);
    const failed = failNextWrite(api.pdfium);
    await assert.rejects(session.moveObject(0, textOn(await session.inspect(0), 'first'), 10),
      error => error.code === 'transaction-rejected' && error.details?.takenBack === true);
    assert.equal(failed(), 1);
    assert.equal(session.worker.tainted, false);
    assert.equal(session.engine.revision, 1);
    assert.deepEqual(await savedPlaces(api, (await session.engine.export()).bytes), before);
    assert.deepEqual(await savedPlaces(api, (await session.engine.recoverySnapshot()).bytes), before);
    await session.kernel.undo();
    assert.deepEqual(await places(session), [['Page 1 first line', 40], ['Page 1 second line', 40]]);
  } finally {
    await session.engine.close();
  }
});

for (const preceding of [0, 1, 2]) {
  test(`a missing field after ${preceding} other commands leaves the whole step out of the export`, async t => {
    const api = await runtime(t);
    const session = await openSession(api, await textPages(2), ['a', 'b']);
    try {
      const before = await places(session);
      const first = textOn(await session.inspect(0), 'first'), second = textOn(await session.inspect(0), 'second');
      const edits = [
        createPdfCommand({ commandId: uid('delete'), type: CommandType.OBJECT_DELETE,
          targetId: first.stableId, payload: { pageIndex: 0 } }),
        move(second, 30),
      ].slice(0, preceding);
      const missing = createPdfCommand({ commandId: uid('missing'), type: CommandType.FORM_SET_VALUE, targetId: 'missing',
        payload: { pageIndex: 1, objectNumber: 500, kind: 'text', value: 'absent' } });
      await assert.rejects(session.execute([...edits, missing], []), error =>
        /no fillable form/i.test(error.details?.originalMessage || error.message));
      assert.equal(session.engine.revision, 0);
      assert.equal(session.worker.tainted, false);
      assert.deepEqual(await savedPlaces(api, (await session.engine.export()).bytes), before);
      assert.deepEqual(await savedPlaces(api, (await session.engine.checkpoint()).bytes), before);
      await session.moveObject(0, first, 20);
      await session.kernel.undo();
      assert.deepEqual(await places(session), before);
    } finally {
      await session.engine.close();
    }
  });
}

test('a refused batch does not leave a logical group behind', async t => {
  const api = await runtime(t);
  const session = await openSession(api, await textPages(2), ['a', 'b']);
  try {
    const memberIds = (await session.inspect(0)).objects.map(item => item.stableId);
    const group = createPdfCommand({ commandId: uid('group'), type: CommandType.GROUP_SET,
      targetId: 'selection', payload: { memberIds } });
    const missing = createPdfCommand({ commandId: uid('missing'), type: CommandType.FORM_SET_VALUE, targetId: 'missing',
      payload: { pageIndex: 1, objectNumber: 500, kind: 'text', value: 'absent' } });
    await assert.rejects(session.execute([group, missing], []), /no fillable form/i);
    assert.equal(session.worker.groups.has('selection'), false);
    assert.equal(session.engine.revision, 0);
    await session.execute([group], []);
    assert.deepEqual(session.worker.groups.get('selection'), memberIds);
  } finally {
    await session.engine.close();
  }
});
