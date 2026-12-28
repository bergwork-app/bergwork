import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { donorWithPopup, minimalTarget } from '../../helpers/pdf-import-duplicate-probe.mjs';

// Corpus findings F2 and F16: page operations that left the PDFium session
// unusable. A refused or rolled-back page change must leave a writable,
// exportable session; a page imported from another PDF must not corrupt the
// WASM heap for later page operations; an Undo must not be refused because one
// FreeText object is listed on two pages.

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

let counter = 0;
const uid = prefix => `${prefix}-${++counter}`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function openSession(api, bytes, pageIds) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await api.executeEngineSessionRequest(api.pdfium, request)).response; },
    close() {},
  } });
  const opened = await engine.open(bytes, { pageIds, warmFidelityBaseline: false });
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
  const session = {
    engine, kernel, pageIds: [...opened.pageIds],
    inspect: index => engine.inspectPage({ pageId: session.pageIds[index], pageIndex: index }),
    async topology(type, targetId, payload) {
      const checkpoint = await engine.checkpoint({ retainAsResource: true });
      const before = { hash: checkpoint.hash, kind: 'pdf-snapshot', pageIds: [...checkpoint.pageIds],
        bytes: checkpoint.bytes, bindingsSidecar: checkpoint.bindingsSidecar,
        bindingsCount: checkpoint.bindingsCount, engineResidentSessionId: checkpoint.sessionId };
      await kernel.registerResource(before);
      const prefix = uid(type);
      const result = await kernel.execute({ label: type,
        commands: [createPdfCommand({ commandId: prefix, type, targetId, payload: { ...payload, rollbackResourceHash: before.hash } })],
        inverseCommands: [createPdfCommand({ commandId: `${prefix}:restore`, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
          targetId: 'doc', payload: { resourceHash: before.hash, pageIds: [...before.pageIds] } })] });
      session.pageIds = [...result.pageIds];
      return result;
    },
    async moveFirstObject(pageIndex) {
      const object = (await session.inspect(pageIndex)).objects.find(item => !item.nested && item.stableId);
      const m = object.matrix;
      const prefix = uid('move');
      return kernel.execute({ label: 'move',
        commands: [createPdfCommand({ commandId: prefix, type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId,
          payload: { pageIndex, matrix: [m.a, m.b, m.c, m.d, m.e + 5, m.f] } })],
        inverseCommands: [createPdfCommand({ commandId: `${prefix}:inv`, type: CommandType.OBJECT_TRANSFORM, targetId: object.stableId,
          payload: { pageIndex, matrix: [m.a, m.b, m.c, m.d, m.e, m.f] } })] });
    },
    render: index => engine.render({ pageId: session.pageIds[index], pageIndex: index, scale: 0.25, jobId: uid('render') }),
  };
  return session;
}

test('duplicating a page imported from another PDF does not corrupt the PDFium heap', async t => {
  const api = await runtime(t);
  const session = await openSession(api, minimalTarget(), ['target']);
  try {
    await session.inspect(0);
    const donor = await donorWithPopup();
    const hash = sha256(donor);
    await session.kernel.registerResource({ hash, kind: 'pdf-snapshot', bytes: donor, bindings: [] });
    await session.topology(CommandType.PAGE_IMPORT, 'doc', { pageIndex: 1, resourceHash: hash, sourcePageIndices: [0], pageIds: ['imported'] });
    await session.inspect(1);
    // Before the fix this save trapped with "memory access out of bounds".
    await session.topology(CommandType.PAGE_DUPLICATE, 'imported', { pageIndex: 2, newPageId: 'copy' });
    assert.deepEqual(session.pageIds, ['target', 'imported', 'copy']);
    await session.moveFirstObject(2);
    const saved = await PDFDocument.load((await session.engine.checkpoint()).bytes);
    assert.equal(saved.getPageCount(), 3);
    assert.equal(saved.getPage(2).node.Annots()?.size(), 2);
    assert.notEqual(session.engine.state, 'tainted');
  } finally {
    await session.engine.close();
  }
});

async function sharedPageFixture() {
  // The page tree lists one page dictionary twice (as qpdf's page_api_2.pdf).
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([300, 200]).drawText('First', { x: 20, y: 100, size: 14, font });
  const shared = pdf.addPage([300, 200]);
  shared.drawText('Shared', { x: 20, y: 100, size: 14, font });
  const pages = pdf.catalog.Pages();
  pages.Kids().push(shared.ref);
  pages.set(PDFName.of('Count'), pdf.context.obj(3));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('a page change refused before mutation leaves the session writable', async t => {
  const api = await runtime(t);
  const session = await openSession(api, await sharedPageFixture());
  try {
    assert.equal(session.pageIds.length, 3);
    await assert.rejects(session.topology(CommandType.PAGE_DELETE, session.pageIds[0], { pageIndex: 0 }),
      error => error.code === 'unsupported-operation' && /same page at more than one position/u.test(error.message));
    assert.notEqual(session.engine.state, 'tainted');
    await session.moveFirstObject(0);
    assert.ok((await session.engine.checkpoint()).bytes.byteLength > 0);
  } finally {
    await session.engine.close();
  }
});

test('a page change rolled back after a failed native validation leaves the session writable', async t => {
  const api = await runtime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const label of ['One', 'Two', 'Three']) pdf.addPage([300, 200]).drawText(label, { x: 20, y: 100, size: 14, font });
  const session = await openSession(api, new Uint8Array(await pdf.save()), ['a', 'b', 'c']);
  const apply = api.pdfium.EPDFPageOps_Apply;
  try {
    for (let index = 0; index < 3; index += 1) {
      await session.inspect(index);
      await session.render(index);
    }
    // EPDFPageOps_Apply reports VALIDATION_FAILED (as on veraPDF and Internet
    // Archive files: "validation-failed:internal-invariant").
    api.pdfium.EPDFPageOps_Apply = () => 6;
    await assert.rejects(session.topology(CommandType.PAGE_MOVE, 'a', { destinationIndex: 2 }), error =>
      error.code === 'transaction-rejected' && error.details?.rolledBack === true &&
      /did not pass structural validation and was rolled back/u.test(error.message));
    api.pdfium.EPDFPageOps_Apply = apply;
    assert.notEqual(session.engine.state, 'tainted');
    assert.deepEqual(session.pageIds, ['a', 'b', 'c']);
    // The client's page epochs still match: renders and edits continue.
    for (let index = 0; index < 3; index += 1) await session.render(index);
    await session.moveFirstObject(1);
    await session.topology(CommandType.PAGE_MOVE, 'a', { destinationIndex: 2 });
    assert.deepEqual(session.pageIds, ['b', 'c', 'a']);
  } finally {
    api.pdfium.EPDFPageOps_Apply = apply;
    await session.engine.close();
  }
});

test('a FreeText object listed on two pages is restored untrusted instead of refusing Undo', () => {
  const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
  const start = source.indexOf('function validateTrustedSnapshotFreeTextOwners(');
  const end = source.indexOf('function restoreSessionDocumentSnapshot(', start);
  const validate = new Function('pdfEngineError', 'EngineErrorCode', `${source.slice(start, end)}; return validateTrustedSnapshotFreeTextOwners;`)(
    (_code, message) => new Error(message), { TRANSACTION_REJECTED: 'transaction-rejected' });
  // Pages 0 and 1 share one /Annots array holding FreeText 7; page 2 holds FreeText 9.
  const annots = [[7], [7], [9]];
  const pdfium = {
    FPDF_LoadPage: (_document, pageIndex) => ({ pageIndex }),
    FPDF_ClosePage() {},
    FPDFPage_GetAnnotCount: page => annots[page.pageIndex].length,
    FPDFPage_GetAnnot: (page, index) => ({ objectNumber: annots[page.pageIndex][index] }),
    FPDFPage_CloseAnnot() {},
    EPDFAnnot_GetObjectNumber: annotation => annotation.objectNumber,
    FPDFAnnot_GetSubtype: () => 3,
  };
  assert.deepEqual(validate(pdfium, 1, 3, [7, 9]), [9]);
  assert.throws(() => validate(pdfium, 1, 3, [11]), /owner is missing/u);
});
