// Before switching on the PDFium text source: PDFium gives a Type 3 font no name (it has no /BaseFont), PDF.js names it
// by its FontDescriptor's /FontName, and without a name the editor finds no look-alike font when typing
// (e2e/pdf-text-edit-fidelity.spec.ts "a Chrome-style per-glyph line ..." with the PDFium text source). The worker reads
// the name after the inspection, only when it belongs to the object beyond doubt; otherwise it stays unknown.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { type3PerGlyphPdf } from '../../helpers/create-type1-subset-fixture.mjs';

let shared = null;
async function worker(t) {
  shared ||= await inspectionWorker({ extraExports: ['completeInspectionFontNames', 'unnamedFontNameFromCandidates', 'unnamedPageFontNameReads', 'putSessionResource'] });
  t.after(() => shared.closeSessions());
  return shared;
}
test.after(() => shared?.close());

async function inspectWithNames(w, bytes) {
  const session = w.open(bytes);
  // The PDFium text source asks for the names (`fontNames`); without the request they stay unknown (review ein, F2).
  const inspection = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, fontNames: true });
  const before = inspection.objects.find(object => object.typeName === 'text')?.font?.name;
  await w.api.completeInspectionFontNames(session, inspection);
  return { session, inspection, before };
}

const textFonts = inspection => inspection.objects.filter(object => object.typeName === 'text').map(object => object.font);
const lineFonts = inspection => (inspection.textLines || []).map(line => line.font);

test('a Type 3 font gets its FontDescriptor name, as PDF.js names it, on objects and lines', async t => {
  const w = await worker(t);
  const { session, inspection, before } = await inspectWithNames(w,
    await type3PerGlyphPdf({ text: 'ABC DEF', fontName: 'AAAAAA+Roboto-Bold' }));
  assert.equal(before, '', 'PDFium alone has no name for a Type 3 font');
  const fonts = textFonts(inspection);
  assert.ok(fonts.length >= 6);
  for (const font of fonts) {
    assert.equal(font.name, 'AAAAAA+Roboto-Bold');
    assert.equal(font.bold, true, 'bold by its name, as for PDF.js');
  }
  assert.ok(lineFonts(inspection).length >= 1);
  for (const font of lineFonts(inspection)) assert.equal(font.name, 'AAAAAA+Roboto-Bold');
  // The answer is kept for the page and its epoch: the next inspection names the font while describing it.
  const again = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, fontNames: true });
  assert.ok(textFonts(again).every(font => font.name === 'AAAAAA+Roboto-Bold'));
});

test('two unnamed fonts with different names, or one without a FontDescriptor: the name stays unknown', async t => {
  const w = await worker(t);
  // A second Type 3 font with another FontDescriptor name on the same page.
  const doc = await PDFDocument.load(await type3PerGlyphPdf({ text: 'ABC', fontName: 'AAAAAA+Roboto-Regular' }));
  const fonts = doc.getPage(0).node.Resources().lookup(PDFName.of('Font'));
  const first = doc.context.lookup(fonts.get(PDFName.of('T3')));
  const second = first.clone(doc.context);
  const descriptor = doc.context.lookup(first.get(PDFName.of('FontDescriptor'))).clone(doc.context);
  descriptor.set(PDFName.of('FontName'), PDFName.of('BBBBBB+Roboto-Italic'));
  second.set(PDFName.of('FontDescriptor'), doc.context.register(descriptor));
  fonts.set(PDFName.of('T4'), doc.context.register(second));
  const twoNames = await inspectWithNames(w, await doc.save({ useObjectStreams: false }));
  assert.ok(textFonts(twoNames.inspection).every(font => font.name === ''), 'which of the two is not known: no guess');

  // No FontDescriptor at all: nothing to read.
  const bare = await PDFDocument.load(await type3PerGlyphPdf({ text: 'ABC' }));
  const bareFonts = bare.getPage(0).node.Resources().lookup(PDFName.of('Font'));
  bare.context.lookup(bareFonts.get(PDFName.of('T3'))).delete(PDFName.of('FontDescriptor'));
  const none = await inspectWithNames(w, await bare.save({ useObjectStreams: false }));
  assert.ok(textFonts(none.inspection).every(font => font.name === ''));
});

test('the rule: one name for all unnamed resource fonts, else unknown', async t => {
  const { unnamedFontNameFromCandidates: pick } = (await worker(t)).api;
  assert.equal(pick([]), '');
  assert.equal(pick([{ fontName: 'A' }, { fontName: 'A' }]), 'A');
  assert.equal(pick([{ fontName: 'A' }, { fontName: 'B' }]), '');
  assert.equal(pick([{ fontName: 'A' }, { fontName: '' }]), '');
  // Subsets of one font (Skia writes every Roboto weight so): the font's name without the subset tag.
  assert.equal(pick([{ fontName: 'AAAAAA+Roboto-Regular' }, { fontName: 'BAAAAA+Roboto-Regular' }]), 'Roboto-Regular');
  assert.equal(pick([{ fontName: 'AAAAAA+Roboto-Regular' }, { fontName: 'Roboto-Regular' }]), '');
  assert.equal(pick([{ fontName: 'AAAAAA+Roboto-Regular' }, { fontName: 'BAAAAA+Roboto-Italic' }]), '');
});

test('Type 3 subsets of one font (Skia Roboto weights) get the font name without the subset tag', async t => {
  const w = await worker(t);
  const doc = await PDFDocument.load(await type3PerGlyphPdf({ text: 'ABC', fontName: 'AAAAAA+Roboto-Regular' }));
  const fonts = doc.getPage(0).node.Resources().lookup(PDFName.of('Font'));
  const first = doc.context.lookup(fonts.get(PDFName.of('T3')));
  const second = first.clone(doc.context);
  const descriptor = doc.context.lookup(first.get(PDFName.of('FontDescriptor'))).clone(doc.context);
  descriptor.set(PDFName.of('FontName'), PDFName.of('BAAAAA+Roboto-Regular'));
  second.set(PDFName.of('FontDescriptor'), doc.context.register(descriptor));
  fonts.set(PDFName.of('T4'), doc.context.register(second));
  const { inspection } = await inspectWithNames(w, await doc.save({ useObjectStreams: false }));
  assert.ok(textFonts(inspection).length >= 3);
  assert.ok(textFonts(inspection).every(font => font.name === 'Roboto-Regular'));
  assert.ok(lineFonts(inspection).every(font => font.name === 'Roboto-Regular'));
});

// Review ein, F1: the name read for a page belongs to that page. Two pages with Type 3 fonts of different names; after
// the first page is deleted, or the pages swap places, each page shows its own name or none, never the other's.
async function twoNamedPages() {
  const doc = await PDFDocument.create();
  for (const fontName of ['AAAAAA+Alpha-Bold', 'BBBBBB+Beta-Regular']) {
    const source = await PDFDocument.load(await type3PerGlyphPdf({ text: 'ABC DEF', fontName }));
    const [page] = await doc.copyPages(source, [0]);
    doc.addPage(page);
  }
  return doc.save({ useObjectStreams: false });
}

async function inspectNamed(w, session, pageIndex) {
  const inspection = w.api.inspectSessionPage(w.pdfium, session, { pageIndex, fontNames: true });
  await w.api.completeInspectionFontNames(session, inspection);
  return [...new Set(textFonts(inspection).map(font => font.name))];
}

for (const [label, command] of [
  ['the first page deleted', session => ({ type: 'page.delete', targetId: session.pageIds[0], payload: { pageIndex: 0 } })],
  ['the pages swapped', session => ({ type: 'page.move', targetId: session.pageIds[1], payload: { pageIndex: 1, destinationIndex: 0 } })],
]) {
  test(`F1: after ${label}, each page has its own Type 3 name or none`, async t => {
    const w = await worker(t);
    const session = w.open(await twoNamedPages());
    const ids = [...session.pageIds];
    assert.deepEqual(await inspectNamed(w, session, 0), ['AAAAAA+Alpha-Bold']);
    assert.deepEqual(await inspectNamed(w, session, 1), ['BBBBBB+Beta-Regular']);
    // A page command keeps the state before it (its rollback snapshot), as the editor does.
    const bytes = w.api.saveDocument(w.pdfium, session.documentHandle);
    const hash = createHash('sha256').update(bytes).digest('hex');
    await w.api.putSessionResource(w.pdfium, session, { hash, kind: 'pdf-snapshot', bytes, pageIds: [...session.pageIds], bindings: [] });
    const { payload, ...rest } = command(session);
    const result = await w.api.applySessionTransaction(w.pdfium, session, { transactionId: 'pages', revision: session.revision,
      payload: { resourceHashes: [hash], commands: [{ commandId: 'pages', ...rest, payload: { ...payload, rollbackResourceHash: hash } }] } });
    assert.ok(result.committedRevision > 0, `${label}: committed`);
    for (let pageIndex = 0; pageIndex < session.pageIds.length; pageIndex += 1) {
      const own = session.pageIds[pageIndex] === ids[0] ? 'AAAAAA+Alpha-Bold' : 'BBBBBB+Beta-Regular';
      const names = await inspectNamed(w, session, pageIndex);
      assert.ok(names.length === 1 && (names[0] === own || names[0] === ''),
        `${label}: page ${session.pageIds[pageIndex]} at ${pageIndex} shows ${JSON.stringify(names)}, its own is ${own}`);
    }
  });
}

// Review ein, F2: the name is read only when the inspection asks for it (the PDFium text source), never for a hit
// inspection, and once per page while its fonts stay the same: a commit on the page does not read the file again.
test('F2: without the request no name is read; with it once per page, also across a commit', async t => {
  const w = await worker(t);
  const session = w.open(await type3PerGlyphPdf({ text: 'ABC DEF', fontName: 'AAAAAA+Roboto-Bold' }));
  // The worker's count of reads (shared by the tests of this file): those of this test.
  const start = w.api.unnamedPageFontNameReads();
  const count = () => w.api.unnamedPageFontNameReads() - start;
  const plain = w.inspect(session);
  await w.api.completeInspectionFontNames(session, plain);
  assert.ok(textFonts(plain).every(font => font.name === ''), 'not asked: unknown, as before');
  assert.equal(count(), 0, 'not asked: nothing read');
  const hit = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, fontNames: true, hitPoint: { x: 45, y: 95, tolerance: 2 } });
  await w.api.completeInspectionFontNames(session, hit);
  assert.equal(count(), 0, 'a hit inspection reads nothing');
  assert.deepEqual(await inspectNamed(w, session, 0), ['AAAAAA+Roboto-Bold']);
  assert.equal(count(), 1, 'asked: read once');
  // A commit on the page (an object moved): the same fonts, no second read, the name stays.
  const object = plain.objects.find(o => o.typeName === 'text');
  const m = object.matrix;
  const moved = await w.api.applySessionTransaction(w.pdfium, session, { transactionId: 'move', revision: session.revision,
    payload: { commands: [{ commandId: 'move', type: 'object.transform', targetId: object.stableId,
      payload: { matrix: [m.a, m.b, m.c, m.d, m.e + 5, m.f] } }] } });
  assert.ok(moved.committedRevision > 0);
  assert.deepEqual(await inspectNamed(w, session, 0), ['AAAAAA+Roboto-Bold']);
  assert.equal(count(), 1, 'no second read after the commit');
});

// Review ein, F3: the line list is the same before and after the name is known (the lines are formed from what PDFium
// gives, the name only fills in the line's font).
test('F3: the lines of the first and of a later inspection are the same', async t => {
  const w = await worker(t);
  const session = w.open(await type3PerGlyphPdf({ text: 'ABC DEF', fontName: 'AAAAAA+Roboto-Bold' }));
  const first = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, fontNames: true });
  await w.api.completeInspectionFontNames(session, first);
  const later = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, fontNames: true });
  const shape = inspection => inspection.textLines.map(line => [line.text, line.members.map(m => m.stableId), line.font?.name]);
  assert.deepEqual(shape(first), shape(later));
  assert.ok(later.textLines.every(line => line.font?.name === 'AAAAAA+Roboto-Bold'));
});

// Review ein-2 G3: the names are kept by the font handles of the open document. Where the session's document is
// replaced (restoreSessionDocumentSnapshot: Undo of a page command, exact Undo to a checkpoint, a failed page command's
// rollback) they are dropped and read again for the new document's fonts; none outlives its document.
test('G3: a document snapshot restore drops the names; the next inspection reads them again', async t => {
  const w = await worker(t);
  const session = w.open(await type3PerGlyphPdf({ text: 'ABC DEF', fontName: 'AAAAAA+Roboto-Bold' }));
  const start = w.api.unnamedPageFontNameReads();
  const count = () => w.api.unnamedPageFontNameReads() - start;
  const bytes = w.api.saveDocument(w.pdfium, session.documentHandle);
  const hash = createHash('sha256').update(bytes).digest('hex');
  await w.api.putSessionResource(w.pdfium, session, { hash, kind: 'pdf-snapshot', bytes, pageIds: [...session.pageIds], bindings: [] });
  assert.deepEqual(await inspectNamed(w, session, 0), ['AAAAAA+Roboto-Bold']);
  assert.equal(count(), 1, 'read once');
  assert.ok(session.unnamedFontNames?.size > 0, 'the name is kept for the page');
  const restored = await w.api.applySessionTransaction(w.pdfium, session, { transactionId: 'restore', revision: session.revision,
    payload: { resourceHashes: [hash], commands: [{ commandId: 'restore', type: 'document.restore-snapshot', targetId: 'document',
      payload: { resourceHash: hash } }] } });
  assert.ok(restored.committedRevision > 0, 'restored');
  assert.equal(session.unnamedFontNames?.size ?? 0, 0, 'the names of the closed document are dropped');
  assert.deepEqual(await inspectNamed(w, session, 0), ['AAAAAA+Roboto-Bold']);
  assert.equal(count(), 2, 'read again for the restored document');
});
