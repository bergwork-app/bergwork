import assert from 'node:assert/strict';
import test from 'node:test';

import {
  pdfMetadataKeywords,
  pdfMetadataText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/metadata-values.js';

test('joins legitimate XMP creator arrays into readable author text', () => {
  assert.equal(pdfMetadataText(['Ada Lovelace', 'Grace Hopper']), 'Ada Lovelace, Grace Hopper');
  assert.equal(pdfMetadataText(['Ada Lovelace', ['', 'Grace Hopper']]), 'Ada Lovelace, Grace Hopper');
});

test('does not stringify unknown metadata dictionaries', () => {
  assert.equal(pdfMetadataText({ value: 'not a defined XMP scalar contract' }), '');
  assert.equal(pdfMetadataText([{}, 'Readable']), 'Readable');
});

test('normalizes string and array keywords for the PDF writer', () => {
  assert.deepEqual(pdfMetadataKeywords('draft, architecture,  review '), [
    'draft',
    'architecture',
    'review',
  ]);
  assert.deepEqual(pdfMetadataKeywords(['draft', 'architecture', 'review']), [
    'draft',
    'architecture',
    'review',
  ]);
});

// The shell's metadata helpers, run on real pdf-lib documents.
const { applyPdfLibMetadata: applyKeywordsProbe } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/metadata-values.js');

test('keywords keep their commas in /Keywords (N2)', async () => {
  const pdflib = await import('pdf-lib');
  const pdf = await pdflib.PDFDocument.create({ updateMetadata: false });
  pdf.addPage([100, 100]);
  applyKeywordsProbe(pdf, { keywords: 'draft,  architecture , review' });
  const saved = await pdflib.PDFDocument.load(await pdf.save(), { updateMetadata: false });
  assert.equal(saved.getKeywords(), 'draft, architecture, review');
});

const PDFLib = await import('pdf-lib');
const { readFile } = await import('node:fs/promises');
const metadataModule = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/metadata-values.js');
const shellSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

function shellMetadataHelpers() {
  const start = shellSource.indexOf('async function readPdfMetadata(bytes) {');
  const end = shellSource.indexOf('\nfunction stripMetadata(pdf) {', start);
  assert.ok(start >= 0 && end > start, 'readPdfMetadata/applyMetadata not found in the shell');
  return new Function('PDFLib', 'pdfMetadataText', 'pdfMetadataKeywords', 'readPdfLibMetadata', 'applyPdfLibMetadata',
    `${shellSource.slice(start, end)}\nreturn { readPdfMetadata, applyMetadata };`)(
    PDFLib, metadataModule.pdfMetadataText, metadataModule.pdfMetadataKeywords,
    metadataModule.readPdfLibMetadata, metadataModule.applyPdfLibMetadata,
  );
}

async function pdfWithMalformedCreationDate() {
  const pdf = await PDFLib.PDFDocument.create({ updateMetadata: false });
  pdf.addPage([200, 200]);
  pdf.setTitle('Annual report');
  pdf.setAuthor('Records office');
  pdf.setSubject('Budget');
  // An old writer's date: not a PDF date string, so pdf-lib's getter throws.
  pdf.getInfoDict().set(PDFLib.PDFName.of('CreationDate'), PDFLib.PDFString.of('Monday, July 30, 2001 9:48:59 AM'));
  return pdf.save({ useObjectStreams: false });
}

test('one malformed Info date does not blank the other metadata fields', async () => {
  const { readPdfMetadata } = shellMetadataHelpers();
  const metadata = await readPdfMetadata(await pdfWithMalformedCreationDate());
  assert.equal(metadata.title, 'Annual report');
  assert.equal(metadata.author, 'Records office');
  assert.equal(metadata.subject, 'Budget');
  assert.equal(metadata.creationDate, '');
});

test('reading metadata does not report pdf-lib as the producer', async () => {
  const { readPdfMetadata } = shellMetadataHelpers();
  const metadata = await readPdfMetadata(await pdfWithMalformedCreationDate());
  assert.equal(metadata.producer, '');
});

test('applying metadata against the original keeps fields that were not edited', async () => {
  const { readPdfMetadata, applyMetadata } = shellMetadataHelpers();
  const bytes = await pdfWithMalformedCreationDate();
  const pdf = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  // The editor could not read author/subject (an empty model) and only the title was edited.
  const original = { title: 'Annual report', author: '', subject: '' };
  applyMetadata(pdf, { ...original, title: 'Annual report 2001' }, original);
  const back = await readPdfMetadata(await pdf.save());
  assert.equal(back.title, 'Annual report 2001');
  assert.equal(back.author, 'Records office');
  assert.equal(back.subject, 'Budget');
});

test('applying metadata without an original writes every field', async () => {
  const { readPdfMetadata, applyMetadata } = shellMetadataHelpers();
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([100, 100]);
  applyMetadata(pdf, { title: 'New', author: 'Me', keywords: 'a, b' });
  const back = await readPdfMetadata(await pdf.save());
  assert.equal(back.title, 'New');
  assert.equal(back.author, 'Me');
  assert.equal(back.keywords, 'a, b');
});

// metadata-xmp-not-rewritten: after an edit /Info was new but the XMP packet
// (which PDF.js and Acrobat prefer) kept the old title, author, subject and keywords.
const PDFA_XMP = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:format>application/pdf</dc:format>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Old title</rdf:li></rdf:Alt></dc:title>
<dc:creator><rdf:Seq><rdf:li>Old author</rdf:li></rdf:Seq></dc:creator>
<dc:description><rdf:Alt><rdf:li xml:lang="x-default">Old subject</rdf:li></rdf:Alt></dc:description>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" pdf:Producer="Writer" xmp:CreatorTool="Old tool">
<pdf:Keywords>old, words</pdf:Keywords>
<xmp:ModifyDate>2020-01-01T00:00:00Z</xmp:ModifyDate>
<xmp:CreateDate>2020-01-01T00:00:00Z</xmp:CreateDate>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
${(' '.repeat(99) + '\n').repeat(20)}<?xpacket end="w"?>`;

async function pdfWithXmp(xmp) {
  const pdf = await PDFLib.PDFDocument.create({ updateMetadata: false });
  pdf.addPage([100, 100]);
  pdf.setTitle('Old title');
  pdf.setAuthor('Old author');
  pdf.setSubject('Old subject');
  pdf.setKeywords(['old, words']);
  const stream = pdf.context.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' });
  pdf.catalog.set(PDFLib.PDFName.of('Metadata'), pdf.context.register(stream));
  return pdf.save({ useObjectStreams: false });
}

function xmpText(pdf) {
  const stream = pdf.catalog.lookup(PDFLib.PDFName.of('Metadata'));
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(PDFLib.decodePDFRawStream(stream).decode());
}

const ORIGINAL_XMP_FIELDS = { title: 'Old title', author: 'Old author', subject: 'Old subject', keywords: 'old, words', creator: '', producer: '' };

test('an edited title, author, subject and keywords are rewritten in the XMP packet', async () => {
  const { applyMetadata } = shellMetadataHelpers();
  const pdf = await PDFLib.PDFDocument.load(await pdfWithXmp(PDFA_XMP), { updateMetadata: false });
  applyMetadata(pdf, { ...ORIGINAL_XMP_FIELDS, title: 'New <title> & more', author: 'New author', subject: 'New subject', keywords: 'new,words' }, ORIGINAL_XMP_FIELDS);
  const saved = await PDFLib.PDFDocument.load(await pdf.save(), { updateMetadata: false });
  const xmp = xmpText(saved);
  assert.match(xmp, /<dc:title><rdf:Alt><rdf:li xml:lang="x-default">New &lt;title&gt; &amp; more<\/rdf:li><\/rdf:Alt><\/dc:title>/);
  assert.match(xmp, /<dc:creator><rdf:Seq><rdf:li>New author<\/rdf:li><\/rdf:Seq><\/dc:creator>/);
  assert.match(xmp, /<dc:description><rdf:Alt><rdf:li xml:lang="x-default">New subject<\/rdf:li><\/rdf:Alt><\/dc:description>/);
  assert.match(xmp, /<pdf:Keywords>new, words<\/pdf:Keywords>/);
  assert.doesNotMatch(xmp, /Old (title|author|subject)|old, words/);
  // Untouched properties, the PDF/A identification and namespaces stay; the packet keeps its size.
  assert.match(xmp, /<pdfaid:part>2<\/pdfaid:part>\n<pdfaid:conformance>B<\/pdfaid:conformance>/);
  assert.match(xmp, /pdf:Producer="Writer" xmp:CreatorTool="Old tool"/);
  assert.match(xmp, /<xmp:CreateDate>2020-01-01T00:00:00Z<\/xmp:CreateDate>/);
  // xmp:ModifyDate follows the new Info /ModDate, as PDF/A requires.
  assert.doesNotMatch(xmp, /<xmp:ModifyDate>2020-01-01T00:00:00Z/);
  const modDate = saved.getModificationDate();
  assert.equal(new Date(/<xmp:ModifyDate>([^<]+)</.exec(xmp)[1]).getTime(), Math.floor(modDate.getTime() / 1000) * 1000);
  assert.equal(new TextEncoder().encode(xmp).length, new TextEncoder().encode(PDFA_XMP).length);
  assert.match(xmp, /^<\?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"\?>/);
  assert.match(xmp, /<\?xpacket end="w"\?>$/);
  assert.equal(saved.getTitle(), 'New <title> & more');
});

test('only the edited field changes in the XMP packet; attribute-form properties are rewritten', async () => {
  const { applyMetadata } = shellMetadataHelpers();
  const pdf = await PDFLib.PDFDocument.load(await pdfWithXmp(PDFA_XMP), { updateMetadata: false });
  applyMetadata(pdf, { ...ORIGINAL_XMP_FIELDS, creator: 'New "tool"' }, ORIGINAL_XMP_FIELDS);
  const xmp = xmpText(await PDFLib.PDFDocument.load(await pdf.save(), { updateMetadata: false }));
  assert.match(xmp, /xmp:CreatorTool="New &quot;tool&quot;"/);
  assert.match(xmp, /<rdf:li xml:lang="x-default">Old title<\/rdf:li>/);
  assert.match(xmp, /<pdf:Keywords>old, words<\/pdf:Keywords>/);
});

test('unchanged metadata leaves the XMP packet byte for byte', async () => {
  const { applyMetadata } = shellMetadataHelpers();
  const pdf = await PDFLib.PDFDocument.load(await pdfWithXmp(PDFA_XMP), { updateMetadata: false });
  applyMetadata(pdf, ORIGINAL_XMP_FIELDS, ORIGINAL_XMP_FIELDS);
  assert.equal(xmpText(await PDFLib.PDFDocument.load(await pdf.save(), { updateMetadata: false })), PDFA_XMP);
});

test('a property the packet lacks is added so Info and XMP agree', async () => {
  const { rewriteXmpPacket } = metadataModule;
  const bare = PDFA_XMP.replace(/<dc:title>.*<\/dc:title>\n/, '');
  const next = rewriteXmpPacket(bare, { title: 'Added' });
  assert.match(next, /<rdf:Description rdf:about="" xmlns:fwdc="http:\/\/purl.org\/dc\/elements\/1.1\/"><fwdc:title><rdf:Alt><rdf:li xml:lang="x-default">Added<\/rdf:li><\/rdf:Alt><\/fwdc:title><\/rdf:Description>\n<\/rdf:RDF>/);
  assert.equal(rewriteXmpPacket('<not-xmp/>', { title: 'x' }), null);
});
