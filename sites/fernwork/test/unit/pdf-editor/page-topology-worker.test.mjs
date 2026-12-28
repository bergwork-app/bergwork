import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, inspectionAsDelta, putSessionResource, checkpointBindingRecords, readSessionAnnotations, saveDocument, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return instance.exports;
}

async function fixture(widths) {
  const pdf = await PDFDocument.create();
  for (const width of widths) {
    const page = pdf.addPage([width, 100]);
    page.drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

async function formFixture() {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([200, 200]);
  pdf.addPage([200, 200]);
  pdf.getForm().createTextField('owner.name').addToPage(first, { x: 20, y: 20, width: 100, height: 20 });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

function pageWidths(pdfium, session) {
  return Array.from({ length: session.pageCount }, (_, pageIndex) => {
    const page = pdfium.FPDF_LoadPage(session.documentHandle, pageIndex);
    try { return Number(pdfium.FPDF_GetPageWidthF(page)); }
    finally { pdfium.FPDF_ClosePage(page); }
  });
}

test('native move/new/delete/duplicate/import remap stable page IDs and survive snapshots', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: await fixture([101, 202, 303]), pageIds: ['a', 'b', 'c'], requestedSessionId: 'topology',
  } });
  session.pageEpochs = new Map([[0, 7], [1, 8], [2, 9]]);
  const firstAnswer = api.inspectionAsDelta(session, {}, api.inspectSessionPage(pdfium, session, { pageIndex: 0 }));
  const originalStableId = firstAnswer.objects[0].stableId;
  const cachedObjectIds = pageIndex => [...session.descriptorCache.get(pageIndex).byIndex.values()]
    .flat().map(descriptor => descriptor.objectId);
  assert.deepEqual(cachedObjectIds(0), ['p0:o0']);
  const retain = async () => {
    const bytes = api.saveDocument(pdfium, session.documentHandle);
    const hash = createHash('sha256').update(bytes).digest('hex');
    await api.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes,
      pageIds: [...session.pageIds], bindings: [] });
    return hash;
  };
  const apply = async (type, targetId, payload) => {
    const rollbackResourceHash = await retain();
    return api.applySessionTransaction(pdfium, session, { transactionId: `${type}-${session.revision}`,
      revision: session.revision, payload: { resourceHashes: [rollbackResourceHash, payload.resourceHash].filter(Boolean),
        commands: [{ commandId: `${type}-command`, type, targetId,
          payload: { ...payload, rollbackResourceHash } }] } });
  };
  try {
    const moved = await apply('page.move', 'a', { destinationIndex: 2 });
    assert.deepEqual(session.pageIds, ['b', 'c', 'a']);
    assert.deepEqual(pageWidths(pdfium, session), [202, 303, 101]);
    assert.deepEqual([...session.pageEpochs.values()], [8, 9, 7]);
    // PDF-F15: the moved page's descriptions and binding go with it, at its new index and its epoch, unchanged (their
    // object IDs keep the old index; the worker compares page-local IDs): inspecting it again describes nothing anew
    // and keeps its Stable IDs.
    assert.deepEqual([...session.descriptorCache.keys()], [2]);
    assert.deepEqual(cachedObjectIds(2), ['p0:o0']);
    const binding = session.bindings.get(originalStableId);
    assert.equal(binding.pageIndex, 2);
    assert.equal(binding.pageEpoch, 7);
    assert.equal(binding.locator.objectIndex, 0);
    const reinspected = api.inspectSessionPage(pdfium, session, { pageIndex: 2 });
    assert.equal(reinspected.objects[0].stableId, originalStableId);
    assert.equal(session.lastInspectStats.misses, 0);
    assert.equal(session.lastInspectStats.searchedBindings || 0, 0);
    // The shell's answer stays valid: the next one is a delta that changes no object, so the shell keeps all.
    const delta = api.inspectionAsDelta(session, { knownInspectionToken: firstAnswer.inspectionToken }, reinspected);
    assert.equal(delta.deltaOf, firstAnswer.inspectionToken);
    assert.deepEqual(delta.objects, [0]);
    assert.equal(new Set(moved.pageObjectNumbers).size, 3);
    assert.deepEqual(moved.dirtyPages, []);
    assert.deepEqual(moved.preservedPages, ['b', 'c', 'a']);

    const inserted = await apply('page.new', 'blank', { pageIndex: 1, width: 404, height: 100 });
    assert.deepEqual(session.pageIds, ['b', 'blank', 'c', 'a']);
    assert.deepEqual(pageWidths(pdfium, session), [202, 404, 303, 101]);
    assert.deepEqual([...session.pageEpochs.values()], [8, 0, 9, 7]);
    assert.deepEqual(inserted.dirtyPages, ['blank']);

    const deleted = await apply('page.delete', 'c', {});
    assert.deepEqual(session.pageIds, ['b', 'blank', 'a']);
    assert.deepEqual(pageWidths(pdfium, session), [202, 404, 101]);
    assert.deepEqual([...session.pageEpochs.values()], [8, 0, 7]);
    assert.deepEqual(deleted.dirtyPages, []);
    assert.deepEqual(deleted.removedPages, ['c']);

    await apply('page.duplicate', 'b', { pageIndex: 1, newPageId: 'b-copy' });
    assert.deepEqual(session.pageIds, ['b', 'b-copy', 'blank', 'a']);
    assert.deepEqual(pageWidths(pdfium, session), [202, 202, 404, 101]);

    const donor = await fixture([505, 606]);
    const donorHash = createHash('sha256').update(donor).digest('hex');
    await api.putSessionResource(pdfium, session, { hash: donorHash, kind: 'pdf-snapshot', bytes: donor,
      pageIds: ['donor-0', 'donor-1'], bindings: [] });
    await apply('page.import', 'document', { pageIndex: 2, resourceHash: donorHash,
      sourcePageIndices: [1], pageIds: ['imported'] });
    assert.deepEqual(session.pageIds, ['b', 'b-copy', 'imported', 'blank', 'a']);
    assert.deepEqual(pageWidths(pdfium, session), [202, 202, 606, 404, 101]);

    const beforeUndo = await retain();
    const restoreBytes = await fixture([77, 88]);
    const restoreHash = createHash('sha256').update(restoreBytes).digest('hex');
    await api.putSessionResource(pdfium, session, { hash: restoreHash, kind: 'pdf-snapshot', bytes: restoreBytes,
      pageIds: ['restored-a', 'restored-b'], bindings: [] });
    await api.applySessionTransaction(pdfium, session, { transactionId: 'restore-count', revision: session.revision,
      payload: { resourceHashes: [beforeUndo, restoreHash], commands: [{ commandId: 'restore-count-command',
        type: 'document.restore-snapshot', targetId: 'document',
        payload: { resourceHash: restoreHash, pageIds: ['restored-a', 'restored-b'] } }] } });
    assert.deepEqual(session.pageIds, ['restored-a', 'restored-b']);
    assert.deepEqual(pageWidths(pdfium, session), [77, 88]);
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('native topology repairs form delete and duplicate but rejects structured cross-document import', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const bytes = await formFixture();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes, pageIds: ['form-page', 'plain-page'], requestedSessionId: 'form-topology',
  } });
  const hash = createHash('sha256').update(bytes).digest('hex');
  await api.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes,
    pageIds: [...session.pageIds], bindings: [] });
  const apply = async (type, targetId, payload) => {
    const rollbackBytes = api.saveDocument(pdfium, session.documentHandle);
    const rollbackResourceHash = createHash('sha256').update(rollbackBytes).digest('hex');
    await api.putSessionResource(pdfium, session, { hash: rollbackResourceHash, kind: 'pdf-snapshot',
      bytes: rollbackBytes, pageIds: [...session.pageIds], bindings: [] });
    return api.applySessionTransaction(pdfium, session, {
      transactionId: `${type}-${session.revision}`,
      revision: session.revision,
      payload: { resourceHashes: [rollbackResourceHash, payload.resourceHash].filter(Boolean),
        commands: [{ commandId: `${type}-command`, type, targetId,
          payload: { ...payload, rollbackResourceHash } }] },
    });
  };
  try {
    await apply('page.duplicate', 'form-page', { pageIndex: 1, newPageId: 'form-copy' });
    assert.deepEqual(session.pageIds, ['form-page', 'form-copy', 'plain-page']);
    let saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
    let names = saved.getForm().getFields().map(field => field.getName());
    assert.equal(names.length, 2);
    assert.equal(new Set(names).size, 2);

    await apply('page.delete', 'form-page', {});
    assert.deepEqual(session.pageIds, ['form-copy', 'plain-page']);
    saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
    names = saved.getForm().getFields().map(field => field.getName());
    assert.equal(names.length, 1);

    await assert.rejects(
      apply('page.import', 'document', { pageIndex: 2, resourceHash: hash,
        sourcePageIndices: [0], pageIds: ['form-import'] }),
      error => error?.code === 'unsupported-operation',
    );
    assert.deepEqual(session.pageIds, ['form-copy', 'plain-page']);
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('Undo of the page command committed last keeps the surviving pages described (PDF-F15)', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: await fixture([101, 202]), pageIds: ['cover', 'map'], requestedSessionId: 'topology-undo',
  } });
  session.pageEpochs = new Map([[0, 3], [1, 4]]);
  const retain = async () => {
    const bytes = api.saveDocument(pdfium, session.documentHandle);
    const hash = createHash('sha256').update(bytes).digest('hex');
    await api.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes,
      pageIds: [...session.pageIds], bindings: [] });
    return hash;
  };
  const transact = (id, resourceHashes, command) => api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision: session.revision, payload: { resourceHashes, commands: [command] } });
  const restore = (id, hash, pageIds) => transact(id, [hash], { commandId: `${id}-command`,
    type: 'document.restore-snapshot', targetId: 'document', payload: { resourceHash: hash, pageIds } });
  try {
    const stableId = api.inspectSessionPage(pdfium, session, { pageIndex: 1 }).objects[0].stableId;
    const beforeDelete = await retain();
    await transact('delete', [beforeDelete], { commandId: 'delete-command', type: 'page.delete', targetId: 'cover',
      payload: { rollbackResourceHash: beforeDelete } });
    assert.equal(session.bindings.get(stableId).pageIndex, 0);

    const undone = await restore('undo-delete', beforeDelete, ['cover', 'map']);
    assert.deepEqual(session.pageIds, ['cover', 'map']);
    assert.deepEqual(pageWidths(pdfium, session), [101, 202]);
    // The map kept its epoch, its description and its binding at its restored index; only the cover is new.
    assert.deepEqual(undone.preservedPages, ['map']);
    assert.deepEqual(undone.dirtyPages, ['cover']);
    assert.equal(undone.pageEpochs.map, 4);
    assert.ok(undone.pageEpochs.cover > 4);
    const binding = session.bindings.get(stableId);
    assert.equal(binding.pageIndex, 1);
    assert.equal(binding.pageEpoch, 4);
    const reinspected = api.inspectSessionPage(pdfium, session, { pageIndex: 1 });
    assert.equal(reinspected.objects[0].stableId, stableId);
    assert.equal(session.lastInspectStats.misses, 0);
    assert.equal(session.lastInspectStats.searchedBindings || 0, 0);

    // Any other restore (here: the same snapshot once more, after the Undo) re-describes every page.
    const again = await restore('restore-again', beforeDelete, ['cover', 'map']);
    assert.equal(again.preservedPages, undefined);
    assert.deepEqual(again.dirtyPages, ['cover', 'map']);
    assert.equal(session.descriptorCache.size, 0);
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('copied annotations keep their targets with direct dictionaries, popups and widgets', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  t.after(() => pdfium.FPDF_DestroyLibrary?.());
  for (const kind of ['direct', 'popup', 'widget', 'missing']) await t.test(kind, async () => {
    const pdf = await PDFDocument.create(), sheet = pdf.addPage([580, 360]);
    if (kind === 'widget') pdf.getForm().createTextField('owner').addToPage(sheet, { x: 20, y: 20, width: 100, height: 20 });
    const entries = [...(sheet.node.Annots()?.asArray() || [])];
    const add = dict => entries.push(kind === 'direct' ? dict : pdf.context.register(dict));
    const note = pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [310, 190, 334, 214], Contents: PDFString.of('Note') });
    add(note);
    if (kind === 'popup') {
      add(pdf.context.obj({ Type: 'Annot', Subtype: 'Popup', Parent: entries[0], Rect: [350, 190, 480, 250] }));
      note.set(PDFName.of('Popup'), entries[1]);
    }
    add(pdf.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [50, 180, 125, 240], C: [1, 0, 0] }));
    sheet.node.set(PDFName.of('Annots'), pdf.context.obj(entries));
    const bytes = await pdf.save({ useObjectStreams: false });
    if (kind === 'direct') assert.ok((await PDFDocument.load(bytes)).getPage(0).node.Annots().asArray().every(a => a instanceof PDFDict));
    const session = api.openEngineSession(pdfium, { payload: { bytes, pageIds: ['source'], requestedSessionId: kind } });
    try {
      const hash = createHash('sha256').update(bytes).digest('hex');
      await api.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes, pageIds: ['source'], bindings: [] });
      const apply = (type, targetId, payload) => api.applySessionTransaction(pdfium, session, {
        transactionId: `${kind}-${session.revision}`, revision: session.revision,
        payload: { resourceHashes: [payload.resourceHash || hash], commands: [{ commandId: targetId, type, targetId, payload }] },
      });
      const [source] = (await api.readSessionAnnotations(pdfium, session)).pages;
      const annotationCopies = source.annotations.filter(a => [1, 5].includes(a.subtype))
        .map(({ index, objectNumber, subtype }) => ({ stableId: subtype === 1 ? 'note' : 'square', index, objectNumber }));
      if (kind === 'direct') assert.ok(annotationCopies.every(item => !item.objectNumber));
      if (kind === 'missing') annotationCopies[0].objectNumber = 99999;
      const { effects } = await apply('page.duplicate', 'source', {
        newPageId: 'copy', pageIndex: 1, rollbackResourceHash: hash, annotationCopies,
      });
      if (kind === 'direct') assert.deepEqual(effects[0].annotationCopies, [
        { stableId: 'note', annotationIndex: 0 }, { stableId: 'square', annotationIndex: 1 },
      ]);
      const edit = (id, changes) => {
        const target = effects[0].annotationCopies.find(a => a.stableId === id);
        return apply('annotation.set', id, { pageIndex: 1, annotationIndex: target?.annotationIndex,
          annotationObjectNumber: target?.objectNumber, ...changes });
      };
      if (kind === 'missing') {
        assert.equal(session.annotationBindings.has('note'), false);
        await assert.rejects(edit('note', { contents: 'Changed' }), error => error.code === 'transaction-rejected');
        const snapshot = api.saveDocument(pdfium, session.documentHandle);
        const resourceHash = createHash('sha256').update(snapshot).digest('hex');
        await api.putSessionResource(pdfium, session, { hash: resourceHash, kind: 'pdf-snapshot', bytes: snapshot,
          pageIds: [...session.pageIds], bindings: api.checkpointBindingRecords(session) });
        await apply('document.restore-snapshot', 'document', { resourceHash, pageIds: [...session.pageIds] });
        await assert.rejects(edit('note', { deleted: true, annotationIndex: 1 }), error => error.code === 'transaction-rejected');
      } else await edit('note', { deleted: true });
      await edit('square', { translate: { dx: 25, dy: 0 } });
      const saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
      const [original, copy] = saved.getPages().map(p => p.node.Annots().asArray().map(a => saved.context.lookup(a, PDFDict)));
      assert.equal(original.length, entries.length);
      assert.equal(original.at(-1).get(PDFName.of('Rect')).toString(), '[ 50 180 125 240 ]');
      const subtypes = list => list.map(a => a.get(PDFName.of('Subtype')).toString());
      assert.deepEqual(subtypes(copy), kind === 'widget' ? ['/Widget', '/Square']
        : kind === 'missing' ? ['/Text', '/Square'] : ['/Square']);
      assert.equal(copy.at(-1).get(PDFName.of('Rect')).toString(), '[ 75 180 150 240 ]');
      if (kind === 'widget') assert.equal(saved.getForm().getFields().length, 2);
    } finally {
      api.closeEngineSession(pdfium, session);
    }
  });
});
