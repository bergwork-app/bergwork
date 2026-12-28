// Redo All after deleting a page, adding a comment and a FreeText (the corpus run on pdfjs/vertical.pdf, seeds 1 and 2,
// ops page.delete, annot.comment, annot.freetext). Undo All detaches both annotations (their objects stay in that
// document for a Redo) and then restores the snapshot from before the page delete: a new document, in which those
// object numbers name nothing (or something else). The Redo of "Add comment" must add the comment again, not try to
// reattach the old object ("PDFium could not reattach annotation 26"), and the session must stay usable.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, putSessionResource, saveDocument, readSessionAnnotations, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return instance.exports;
}

async function threePages() {
  const pdf = await PDFDocument.create();
  for (const width of [301, 302, 303]) {
    const page = pdf.addPage([width, 400]);
    page.drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const comment = { subtypeName: 'text', bounds: { left: 40, bottom: 300, right: 64, top: 324 },
  contents: 'Comment äöü €', title: 'Test', color: '#facc15', opacity: 1 };
const freeText = { subtypeName: 'freetext', bounds: { left: 40, bottom: 100, right: 220, top: 136 },
  contents: 'Note ONE', opacity: 1, fontColor: '#111111', fontSize: 11, fontFamily: 4,
  backgroundColor: '#fffde7', borderColor: '#9e9e9e', borderWidth: 1 };

test('Redo All after page delete, comment and FreeText adds both annotations again; the session stays usable', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: await threePages(), pageIds: ['a', 'b', 'c'], requestedSessionId: 'redo-comment', warmFidelityBaseline: false,
  } });
  let sequence = 0;
  const retain = async () => {
    const bytes = api.saveDocument(pdfium, session.documentHandle);
    const hash = createHash('sha256').update(bytes).digest('hex');
    await api.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes, pageIds: [...session.pageIds], bindings: [] });
    return hash;
  };
  const transact = (command, resourceHashes = []) => {
    sequence += 1;
    return api.applySessionTransaction(pdfium, session, { transactionId: `tx-${sequence}`, revision: session.revision,
      payload: { resourceHashes, commands: [{ commandId: `c-${sequence}`, ...command }] } });
  };
  const deletePage = async () => {
    const rollbackResourceHash = await retain();
    await transact({ type: 'page.delete', targetId: 'b', payload: { rollbackResourceHash } }, [rollbackResourceHash]);
    return rollbackResourceHash;
  };
  const annotation = (targetId, payload) => transact({ type: 'annotation.set', targetId, payload: { pageIndex: 0, ...payload } });
  const contentsOnFirstPage = async () => (await api.readSessionAnnotations(pdfium, session, { pageIndexes: [0] }))
    .pages[0].annotations.map(item => item.entries?.Contents ?? item.contents).filter(Boolean).map(String);
  try {
    // Delete a page, add a comment, add a FreeText.
    const beforeDelete = await deletePage();
    assert.deepEqual(session.pageIds, ['a', 'c']);
    const added = await annotation('note', comment);
    const noteObject = added.effects[0].objectNumber;
    await annotation('box', freeText);
    assert.equal((await contentsOnFirstPage()).length, 2);

    // Undo All.
    await annotation('box', { deleted: true });
    await annotation('note', { deleted: true });
    await transact({ type: 'document.restore-snapshot', targetId: 'document',
      payload: { resourceHash: beforeDelete, pageIds: ['a', 'b', 'c'] } }, [beforeDelete]);
    assert.deepEqual(session.pageIds, ['a', 'b', 'c']);
    assert.equal((await contentsOnFirstPage()).length, 0);

    // Redo All: the page delete, then both annotations come back (as new objects: the old ones were in the document
    // the restore replaced).
    await deletePage();
    const redoneNote = await annotation('note', comment);
    assert.ok(Number.isSafeInteger(redoneNote.effects[0].objectNumber));
    await annotation('box', freeText);
    assert.ok(!session.tainted);
    const contents = await contentsOnFirstPage();
    assert.equal(contents.length, 2, `both annotations are back: ${JSON.stringify(contents)}`);

    // The session goes on: Undo and Redo of the comment again (reattaching the redone object), then a save.
    await annotation('note', { deleted: true });
    const again = await annotation('note', comment);
    assert.equal(again.effects[0].objectNumber, redoneNote.effects[0].objectNumber);
    assert.ok(api.saveDocument(pdfium, session.documentHandle).byteLength > 0);
    assert.ok(Number.isSafeInteger(noteObject));

    // A reattach that fails anyway (an object this document does not have) is a clean rejection, not a taint: the
    // revision stays, and the next change and a save go through.
    const revision = session.revision;
    await assert.rejects(annotation('gone', { reattach: [{ objectNumber: 999_999, annotationIndex: 0 }] }),
      error => error.code !== 'session-tainted' && /could not reattach annotation 999999/u.test(error.message));
    assert.ok(!session.tainted);
    assert.equal(session.revision, revision);
    await annotation('later', { ...comment, contents: 'Later' });
    assert.ok((await contentsOnFirstPage()).some(text => text.includes('Later')));
    assert.ok(api.saveDocument(pdfium, session.documentHandle).byteLength > 0);
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});
