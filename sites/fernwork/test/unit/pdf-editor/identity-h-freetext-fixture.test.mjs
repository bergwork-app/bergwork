import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString,
} from 'pdf-lib';
import { encodeVerifiedIdentityCidText } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/annotation-appearance-text.js';
import { createIdentityHFreeTextFixture } from '../../helpers/create-identity-h-freetext-fixture.mjs';

const name = PDFName.of;
const decode = stream => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');

test('real FreeText fixture owns one exact embedded Identity-H font and unchanged vector sibling', async () => {
  const fixture = await createIdentityHFreeTextFixture({ appearanceMatrix: [1, 0, 0, 1, 0, 0] });
  const document = await PDFDocument.load(fixture.bytes);
  const annotation = document.context.lookup(document.getPage(0).node.lookup(name('Annots'), PDFArray).get(0), PDFDict);
  assert.equal(String(annotation.get(name('Subtype'))), '/FreeText');
  const defaultAppearance = annotation.get(name('DA'));
  assert.ok(defaultAppearance instanceof PDFString, 'FreeText /DA must be a PDF string, not a name');
  assert.equal(defaultAppearance.decodeText(), '/FIdentity 18 Tf 0 g');
  assert.equal(annotation.has(name('appearanceTextPreservable')), false,
    'the fixture must not fabricate the runtime capability');
  assert.deepEqual(annotation.lookup(name('Rect'), PDFArray).asArray().map(value => value.asNumber()), [72, 600, 312, 660]);
  const appearance = document.context.lookup(annotation.lookup(name('AP'), PDFDict).get(name('N')));
  assert.ok(appearance instanceof PDFRawStream);
  assert.deepEqual(appearance.dict.lookup(name('BBox'), PDFArray).asArray().map(value => value.asNumber()), [0, 0, 240, 60]);
  assert.deepEqual(appearance.dict.lookup(name('Matrix'), PDFArray).asArray().map(value => value.asNumber()), [1, 0, 0, 1, 0, 0]);
  const content = decode(appearance);
  assert.match(content, new RegExp(fixture.vectorOperator.replaceAll(' ', '\\s+')));

  const resources = appearance.dict.lookup(name('Resources'), PDFDict);
  const fonts = resources.lookup(name('Font'), PDFDict);
  assert.equal(fonts.entries().length, 1);
  const type0 = document.context.lookup(fonts.get(name('FIdentity')), PDFDict);
  assert.equal(String(type0.get(name('Subtype'))), '/Type0');
  assert.equal(String(type0.get(name('Encoding'))), '/Identity-H');
  const descendants = type0.lookup(name('DescendantFonts'), PDFArray);
  assert.equal(descendants.size(), 1);
  const descendant = document.context.lookup(descendants.get(0), PDFDict);
  assert.equal(String(descendant.get(name('Subtype'))), '/CIDFontType2');
  assert.equal(String(descendant.get(name('CIDToGIDMap'))), '/Identity');
  const descriptor = descendant.lookup(name('FontDescriptor'), PDFDict);
  const fontFile = document.context.lookup(descriptor.get(name('FontFile2')));
  assert.ok(fontFile instanceof PDFRawStream);
  const actualFont = decodePDFRawStream(fontFile).decode();
  assert.equal(createHash('sha256').update(actualFont).digest('hex'), fixture.fontProgramSha256);
  const toUnicode = document.context.lookup(type0.get(name('ToUnicode')));
  assert.ok(toUnicode instanceof PDFRawStream);
  const cmap = decode(toUnicode);
  for (const [scalar, gid] of fixture.mappings) {
    assert.match(cmap, new RegExp(`<${gid.toString(16).toUpperCase().padStart(4, '0')}>\\s+<${scalar.toString(16).toUpperCase().padStart(4, '0')}>`));
  }
});

test('fixture mappings accept exact ASCII and umlauts but reject unmapped and shaped text', async () => {
  const fixture = await createIdentityHFreeTextFixture();
  const byScalar = new Map(fixture.mappings);
  const options = { mappings: fixture.mappings, provenance: fixture.provenance, fontProgramSha256: fixture.fontProgramSha256 };
  const glyphIds = Array.from(fixture.text, character => byScalar.get(character.codePointAt(0)));
  assert.deepEqual([...encodeVerifiedIdentityCidText(fixture.text, { ...options, glyphIds })], glyphIds);
  assert.throws(() => encodeVerifiedIdentityCidText('Z', { ...options, glyphIds: [1] }), /no verified mapping/);
  assert.throws(() => encodeVerifiedIdentityCidText('fi', { ...options, glyphIds: [byScalar.get(0x41)] }), /one-to-one shaped glyph sequence/);
});
