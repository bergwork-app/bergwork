import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream,
} from 'pdf-lib';
import { deriveTrueTypeCmap } from '../../../../../packages/pdf-editor/src/pdf-editor/text/derived-truetype-cmap.js';
import { initializeComplexTextShaper, shapeComplexText } from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';
import * as harfbuzz from '../../../tools/vendor/pdf-tools/harfbuzz/index.mjs';
import { createIdentityHFreeTextFixture } from '../../helpers/create-identity-h-freetext-fixture.mjs';

const workerSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const tokenizerStart = workerSource.indexOf('function pdfBinaryString(');
const tokenizerEnd = workerSource.indexOf('\nfunction pageContentStreams(', tokenizerStart);
const mappingStart = workerSource.indexOf('function cmapHexBytes(');
const mappingEnd = workerSource.indexOf('\nasync function verifiedFontUnicodeGlyphMappings(', mappingStart);
assert.ok(tokenizerStart >= 0 && tokenizerEnd > tokenizerStart && mappingStart >= 0 && mappingEnd > mappingStart);
const verifiedIdentityCidMappings = new Function(
  'pdfEngineError', 'EngineErrorCode',
  `${workerSource.slice(tokenizerStart, tokenizerEnd)}\n${workerSource.slice(mappingStart, mappingEnd)}\nreturn verifiedIdentityCidMappings;`,
)((_code, message) => new Error(message), { UNSUPPORTED_OPERATION: 'unsupported' });
const traversalStart = workerSource.indexOf('function fontProgramStreamFromPdfLib(');
const traversalEnd = workerSource.indexOf('\nasync function readOwnedEmptyComplexFramePrograms(', traversalStart);
const { verifiedFontUnicodeGlyphMappings, verifiedFontUnicodeGlyphMappingsFromBytes } = new Function(
  'PDFArray', 'PDFDict', 'PDFDocument', 'PDFName', 'PDFRawStream', 'decodePDFRawStream',
  'sha256Hex', 'canonicalSerialize', 'tokenizePdfContent', 'pdfBinaryString',
  `${workerSource.slice(traversalStart, traversalEnd)}; return { verifiedFontUnicodeGlyphMappings, verifiedFontUnicodeGlyphMappingsFromBytes };`,
)(PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream,
  async bytes => createHash('sha256').update(bytes).digest('hex'), JSON.stringify,
  new Function('pdfEngineError', 'EngineErrorCode',
    `${workerSource.slice(tokenizerStart, tokenizerEnd)}; return tokenizePdfContent;`)(
      (_code, message) => new Error(message), { UNSUPPORTED_OPERATION: 'unsupported' },
    ),
  bytes => String.fromCharCode(...bytes));

function fontProgram(fontValue, context) {
  const top = context.lookup(fontValue);
  const descendants = top.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
  const descendant = context.lookup(descendants.get(0));
  const descriptor = context.lookup(descendant.get(PDFName.of('FontDescriptor')));
  const stream = context.lookup(descriptor.get(PDFName.of('FontFile2')));
  return new Uint8Array(decodePDFRawStream(stream).decode());
}

test('byte-scoped mapping proof binds only the exact appearance fragment and native font program', async () => {
  const fixture = await createIdentityHFreeTextFixture();
  const limits = { maxResourceBytes: 64 * 1024 * 1024 };
  // The annotation's fonts are not page-content resources. A parent-page
  // lookup must not accidentally claim to verify that appearance's mapping.
  assert.equal(await verifiedFontUnicodeGlyphMappingsFromBytes(
    fixture.bytes, 0, fixture.fontProgramSha256, limits,
  ), null);
  const fragment = await PDFDocument.load(fixture.bytes);
  const page = fragment.getPage(0);
  const annotation = page.node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const appearanceRef = annotation.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'));
  page.node.set(PDFName.of('Resources'), fragment.context.obj({ XObject: { Appearance: appearanceRef } }));
  page.node.set(PDFName.of('Contents'), fragment.context.register(fragment.context.flateStream('q /Appearance Do Q')));
  page.node.delete(PDFName.of('Annots'));
  const bytes = new Uint8Array(await fragment.save({ useObjectStreams: false }));
  const verified = await verifiedFontUnicodeGlyphMappingsFromBytes(bytes, 0, fixture.fontProgramSha256, limits);
  assert.ok(verified);
  assert.deepEqual(verified.mappings, [...fixture.mappings].sort((left, right) => left[0] - right[0]));
  assert.deepEqual(verified.proof, {
    kind: 'verified-identity-cid-map-v1', sourcePdfSha256: createHash('sha256').update(bytes).digest('hex'),
    fontProgramSha256: fixture.fontProgramSha256, pageIndex: 0,
    encoding: 'Identity-H', cidToGidMap: 'Identity', matchingFontDictionaries: 1,
  });
  assert.ok(Object.isFrozen(verified) && Object.isFrozen(verified.mappings) && Object.isFrozen(verified.proof));
  assert.equal(await verifiedFontUnicodeGlyphMappingsFromBytes(bytes, 0, 'f'.repeat(64), limits), null);
  assert.equal(await verifiedFontUnicodeGlyphMappingsFromBytes(bytes, 1, fixture.fontProgramSha256, limits), null);
  assert.equal(await verifiedFontUnicodeGlyphMappingsFromBytes(bytes, 0, fixture.fontProgramSha256, {}), null);
  assert.equal(await verifiedFontUnicodeGlyphMappingsFromBytes(bytes, 0, fixture.fontProgramSha256,
    { maxResourceBytes: fixture.fontBytes.length - 1 }), null);
  const malformed = await PDFDocument.load(bytes);
  const malformedForm = malformed.getPage(0).node.Resources().lookup(PDFName.of('XObject'), PDFDict)
    .lookup(PDFName.of('Appearance'), PDFRawStream);
  const malformedFont = malformedForm.dict.lookup(PDFName.of('Resources'), PDFDict)
    .lookup(PDFName.of('Font'), PDFDict).lookup(PDFName.of('FIdentity'), PDFDict);
  const descendant = malformedFont.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
  descendant.set(PDFName.of('Subtype'), PDFName.of('CIDFontType0'));
  assert.equal(await verifiedFontUnicodeGlyphMappingsFromBytes(await malformed.save(), 0,
    fixture.fontProgramSha256, limits), null, 'Identity CID-to-GID semantics require an actual CIDFontType2.');
});

test('actual embedded subset composes Identity-H ToUnicode scalars into a derived cmap', async () => {
  const encoded = await readFile(new URL('../../fixtures/pdf-edit-embedded-font.pdf.base64', import.meta.url), 'utf8');
  const pdf = await PDFDocument.load(Buffer.from(encoded, 'base64'));
  const fonts = pdf.getPage(0).node.Resources().lookupMaybe(PDFName.of('Font'), PDFDict);
  let source = null;
  let mappings = null;
  for (const [, value] of fonts.entries()) {
    const top = pdf.context.lookup(value);
    if (!(top instanceof PDFDict) || String(top.get(PDFName.of('Encoding'))) !== '/Identity-H') continue;
    const descendants = top.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
    assert.equal(descendants.size(), 1);
    const descendant = pdf.context.lookup(descendants.get(0));
    assert.equal(String(descendant.get(PDFName.of('CIDToGIDMap'))), '/Identity');
    const program = fontProgram(value, pdf.context);
    if (createHash('sha256').update(program).digest('hex') !==
        '030692f47eca921a22cddadfd43e6bda8232590a8f66741a1366827c441d0107') continue;
    const toUnicode = pdf.context.lookup(top.get(PDFName.of('ToUnicode')));
    assert.ok(toUnicode instanceof PDFRawStream);
    source = program;
    mappings = verifiedIdentityCidMappings(new Uint8Array(decodePDFRawStream(toUnicode).decode()));
  }
  assert.ok(source);
  assert.deepEqual(mappings, [
    [0x41, 13], [0x42, 3], [0x44, 4], [0x45, 1], [0x46, 6], [0x47, 12],
    [0x49, 11], [0x4c, 14], [0x4d, 2], [0x4e, 8], [0x4f, 7], [0x52, 10],
    [0x53, 15], [0x54, 9], [0x55, 16], [0x56, 17], [0x5f, 5],
  ]);
  const derived = deriveTrueTypeCmap(source, mappings);
  assert.notEqual(createHash('sha256').update(derived.bytes).digest('hex'),
    createHash('sha256').update(source).digest('hex'));
  await initializeComplexTextShaper(() => harfbuzz);
  const shaped = shapeComplexText({
    text: 'EMBEDDED_FONT_ORIGINAL', fontResources: [{ family: 'DejaVu Serif', bytes: derived.bytes }], fontSize: 12,
  });
  assert.equal(shaped.missingGlyphCount, 0);
  assert.ok(shaped.glyphs.every(glyph => glyph.glyphId > 0));
});

test('whole worker mapping verifier accepts only the exact matching font program and bounded traversal', async () => {
  const encoded = await readFile(new URL('../../fixtures/pdf-edit-embedded-font.pdf.base64', import.meta.url), 'utf8');
  const bytes = new Uint8Array(Buffer.from(encoded, 'base64'));
  const session = { committedSnapshotBytes: bytes, limits: { maxResourceBytes: 64 * 1024 * 1024 } };
  const expected = await verifiedFontUnicodeGlyphMappings(
    session, 0, '030692f47eca921a22cddadfd43e6bda8232590a8f66741a1366827c441d0107',
  );
  assert.equal(expected.length, 17);
  assert.equal(await verifiedFontUnicodeGlyphMappings(session, 0, 'f'.repeat(64)), null);

  const conflicting = await PDFDocument.load(bytes);
  const conflictingFonts = conflicting.getPage(0).node.Resources().lookupMaybe(PDFName.of('Font'), PDFDict);
  for (const [, value] of conflictingFonts.entries()) {
    const top = conflicting.context.lookup(value);
    if (!(top instanceof PDFDict) || String(top.get(PDFName.of('Encoding'))) !== '/Identity-H') continue;
    if (createHash('sha256').update(fontProgram(value, conflicting.context)).digest('hex') !==
        '030692f47eca921a22cddadfd43e6bda8232590a8f66741a1366827c441d0107') continue;
    const originalMap = conflicting.context.lookup(top.get(PDFName.of('ToUnicode')));
    const source = Buffer.from(decodePDFRawStream(originalMap).decode()).toString('latin1');
    const changedSource = source.replace('<0045>', '<005A>');
    assert.notEqual(changedSource, source);
    const changedMap = conflicting.context.flateStream(changedSource);
    const changedFont = top.clone(conflicting.context);
    changedFont.set(PDFName.of('ToUnicode'), conflicting.context.register(changedMap));
    conflictingFonts.set(PDFName.of('Conflict'), conflicting.context.register(changedFont));
    break;
  }
  const conflictingBytes = await conflicting.save({ useObjectStreams: false });
  assert.equal(await verifiedFontUnicodeGlyphMappings(
    { ...session, committedSnapshotBytes: conflictingBytes }, 0,
    '030692f47eca921a22cddadfd43e6bda8232590a8f66741a1366827c441d0107',
  ), null);

  const document = await PDFDocument.load(bytes);
  const pageResources = document.getPage(0).node.Resources();
  let nestedResources = pageResources;
  for (let depth = 0; depth < 6; depth += 1) {
    const form = document.context.flateStream('', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: nestedResources,
    });
    const reference = document.context.register(form);
    nestedResources = document.context.obj({ XObject: { [`N${depth}`]: reference } });
  }
  pageResources.set(PDFName.of('XObject'), nestedResources.lookup(PDFName.of('XObject')));
  const deepBytes = await document.save({ useObjectStreams: false });
  assert.equal(await verifiedFontUnicodeGlyphMappings(
    { ...session, committedSnapshotBytes: deepBytes }, 0,
    '030692f47eca921a22cddadfd43e6bda8232590a8f66741a1366827c441d0107',
  ), null);
});

test('ToUnicode parser rejects conflicts, inherited maps and incomplete blocks', () => {
  const bytes = value => new TextEncoder().encode(value);
  const header = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange ';
  assert.equal(verifiedIdentityCidMappings(bytes(`${header}2 beginbfchar <0001> <0041> <0001> <0042> endbfchar endcmap`)), null);
  assert.equal(verifiedIdentityCidMappings(bytes(`${header}1 beginbfchar <0001> <0041> endcmap`)), null);
  assert.equal(verifiedIdentityCidMappings(bytes(`${header}/Adobe-Identity-UCS usecmap 1 beginbfchar <0001> <0041> endbfchar endcmap`)), null);
  assert.equal(verifiedIdentityCidMappings(bytes(`${header}beginbfchar <0001> <0041> endbfchar endcmap`)), null);
  assert.equal(verifiedIdentityCidMappings(bytes(`begincmap 1 beginbfchar <0001> <0041> endbfchar endcmap`)), null);
});
