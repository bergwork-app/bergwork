import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import {
  attachmentsOfPdf, carriedAttachments, carriedProperties, isInvoiceData, readCarriedContent, removeAttachmentsFromPdf, searchAttachments, xmpPropertyNames,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/carried-content.js';
import { editableDocSnapshot } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const { PDFDocument, PDFName, PDFString } = PDFLib;
const utf8 = text => new TextEncoder().encode(text);
const INVOICE = '<?xml version="1.0"?><Invoice><Buyer>Erika Muster &amp; Co</Buyer><Total>1234.50</Total></Invoice>';

/** A page, the invoice data and a note attached to the document, a paperclip comment with its popup and its own file. */
async function carrying() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 300]);
  await pdf.attach(utf8(INVOICE), 'factur-x.xml', { mimeType: 'text/xml', afRelationship: PDFLib.AFRelationship.Alternative });
  await pdf.attach(utf8('nothing here'), 'note.txt');
  const file = pdf.context.register(pdf.context.flateStream(utf8('CLIPPED-7734'), { Type: 'EmbeddedFile' }));
  const spec = pdf.context.register(pdf.context.obj({ Type: 'Filespec', F: PDFString.of('clip.txt'), UF: PDFString.of('clip.txt'), EF: { F: file } }));
  const clip = pdf.context.nextRef(), popup = pdf.context.nextRef();
  pdf.context.assign(clip, pdf.context.obj({ Type: 'Annot', Subtype: 'FileAttachment', Rect: [10, 10, 30, 30], FS: spec, Popup: popup, Contents: PDFString.of('clip') }));
  pdf.context.assign(popup, pdf.context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [40, 10, 90, 60], Parent: clip }));
  const note = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 100, 120, 120], Contents: PDFString.of('stays') }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([clip, popup, note]));
  return PDFDocument.load(await pdf.save({ useObjectStreams: false }), { updateMetadata: false });
}

function withFile(bytes, use) {
  const folder = mkdtempSync(join(tmpdir(), 'carried-'));
  try {
    writeFileSync(join(folder, 'a.pdf'), bytes);
    return use(join(folder, 'a.pdf'));
  } finally { rmSync(folder, { recursive: true }); }
}

test('all attached files are found, also a paperclip comment\'s, and all of them leave with their content', async () => {
  const pdf = await carrying();
  assert.deepEqual(attachmentsOfPdf(PDFLib, pdf).map(file => file.name), ['clip.txt', 'factur-x.xml', 'note.txt']);
  assert.equal(removeAttachmentsFromPdf(PDFLib, pdf, 'all'), 3);
  const bytes = await pdf.save({ useObjectStreams: false });
  const again = await PDFDocument.load(bytes);
  assert.deepEqual(attachmentsOfPdf(PDFLib, again), []);
  assert.equal(again.catalog.get(PDFName.of('AF')), undefined);
  const annotations = again.getPage(0).node.Annots();
  assert.equal(annotations.size(), 1);
  assert.equal(String(annotations.lookup(0).get(PDFName.of('Subtype'))), '/Text');
  withFile(bytes, path => {
    assert.match(execFileSync('pdfdetach', ['-list', path], { encoding: 'utf8' }), /^0 embedded files/u);
    execFileSync('qpdf', ['--warning-exit-0', '--check', path], { stdio: 'pipe' });
    const plain = execFileSync('qpdf', ['--warning-exit-0', '--qdf', '--preserve-unreferenced', '--object-streams=disable', path, '-'], { encoding: 'latin1', stdio: 'pipe' });
    assert.doesNotMatch(plain, /Erika|CLIPPED|factur-x|clip\.txt/u);
  });
});

test('one attached file leaves, the others stay readable', async () => {
  const pdf = await carrying();
  const invoice = attachmentsOfPdf(PDFLib, pdf).find(isInvoiceData);
  assert.equal(removeAttachmentsFromPdf(PDFLib, pdf, [invoice.key]), 1);
  const again = await PDFDocument.load(await pdf.save());
  assert.deepEqual(attachmentsOfPdf(PDFLib, again).map(file => [file.name, new TextDecoder().decode(file.bytes)]),
    [['clip.txt', 'CLIPPED-7734'], ['note.txt', 'nothing here']]);
  assert.equal(removeAttachmentsFromPdf(PDFLib, again, ['unknown']), 0);
});

test('the search reads data files, also an amount in their spelling, and says what it cannot read', () => {
  const files = [{ key: 'a', name: 'factur-x.xml', bytes: utf8(INVOICE) }, { key: 'b', name: 'scan.pdf', bytes: utf8('%PDF-1.7 x') },
    { key: 'c', name: 'table.xlsx', bytes: new Uint8Array([0x50, 0x4b, 3, 4]) }, { key: 'd', name: 'unknown.bin', bytes: null }];
  const names = result => Object.fromEntries(Object.entries(result).map(([kind, list]) => [kind, list.map(file => file.name)]));
  const unsearchable = ['scan.pdf', 'table.xlsx', 'unknown.bin'];
  assert.deepEqual(names(searchAttachments(files, 'erika muster & co')), { found: ['factur-x.xml'], unsearchable, without: [] });
  assert.deepEqual(names(searchAttachments(files, '1.234,50 €')), { found: ['factur-x.xml'], unsearchable, without: [] });
  assert.deepEqual(names(searchAttachments(files, '234,50')), { found: [], unsearchable, without: ['factur-x.xml'] });
});

test('properties: what tells about the content counts, how the file was made does not', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.addPage();
  pdf.setProducer('Printer'); pdf.setCreator('Word');
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="r"><rdf:Description rdf:about="" xmlns:xmp="x" xmp:CreatorTool="Word" pdfaid:part="3">'
    + '<xmpMM:DocumentID>uuid:1</xmpMM:DocumentID></rdf:Description></rdf:RDF></x:xmpmeta>';
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(pdf.context.stream(xmp)));
  assert.deepEqual(carriedProperties([readCarriedContent(PDFLib, pdf)], { producer: 'Printer', creator: 'Word' }), []);

  pdf.context.lookup(pdf.context.trailerInfo.Info).set(PDFName.of('Case'), PDFString.of('A 12'));
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(pdf.context.stream(
    '<rdf:Description><dc:title><rdf:Alt><rdf:li xml:lang="x">Akte</rdf:li></rdf:Alt></dc:title><photoshop:City>Bonn</photoshop:City></rdf:Description>')));
  const read = [readCarriedContent(PDFLib, pdf)];
  assert.deepEqual(carriedProperties(read, { title: 'Akte' }, { title: 'Akte' }).map(item => [item.label, item.value]),
    [['Title', 'Akte'], ['Case', 'A 12'], ['XMP metadata', 'city']]);
  // A title only the XMP packet has is told, one emptied in the editor is not.
  assert.equal(carriedProperties(read, {}, {}).at(-1).value, 'title, city');
  assert.equal(carriedProperties(read, { title: '' }, { title: 'Akte' }).at(-1).value, 'city');
  assert.deepEqual(xmpPropertyNames(''), []);
});

test('files already left out are not asked about again, and Undo knows them', () => {
  const read = [{ attachments: [{ key: 'a', name: 'a' }, { key: 'b', name: 'b' }] }, { attachments: [{ key: 'a', name: 'a' }] }];
  assert.deepEqual(carriedAttachments(read).map(file => file.key), ['a', 'b']);
  assert.deepEqual(carriedAttachments(read, ['a']).map(file => file.key), ['b']);
  assert.deepEqual(carriedAttachments(read, 'all'), []);
  assert.equal(editableDocSnapshot({ attachmentsRemovedOnExport: 'all' }).attachmentsRemovedOnExport, 'all');
  assert.deepEqual(editableDocSnapshot({ attachmentsRemovedOnExport: ['a'] }).attachmentsRemovedOnExport, ['a']);
  assert.equal(editableDocSnapshot({}).attachmentsRemovedOnExport, undefined);
});
