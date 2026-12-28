import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import {
  initializeComplexTextShaper,
  shapeComplexText,
} from '../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';

const DEFAULT_FONT = new URL('../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf', import.meta.url);
const hex4 = value => Number(value).toString(16).toUpperCase().padStart(4, '0');
const utf16Hex = scalar => scalar <= 0xffff
  ? hex4(scalar)
  : `${hex4(0xd800 + ((scalar - 0x10000) >> 10))}${hex4(0xdc00 + ((scalar - 0x10000) & 0x3ff))}`;
const checksum = bytes => {
  let sum = 0;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    sum = (sum + (((bytes[offset] || 0) << 24) >>> 0) + ((bytes[offset + 1] || 0) << 16) +
      ((bytes[offset + 2] || 0) << 8) + (bytes[offset + 3] || 0)) >>> 0;
  }
  return sum;
};

/** A real, redistributable embedded TrueType FreeText AP with the exact
 * Identity-H/CIDToGID Identity/ToUnicode envelope accepted by the native path. */
export async function createIdentityHFreeTextFixture({
  text = 'ABÄé',
  fontPath = DEFAULT_FONT,
  annotationRect = [72, 600, 312, 660],
  appearanceMatrix = [1, 0, 0, 1, 0, 0],
} = {}) {
  await initializeComplexTextShaper();
  const fontBytes = new Uint8Array(await readFile(fontPath));
  const mappings = [];
  for (const character of Array.from(new Set(Array.from(text)))) {
    const shaped = shapeComplexText({ text: character, fontResources: [{ bytes: fontBytes }], fontSize: 18 });
    if (shaped.glyphs.length !== 1 || shaped.glyphs[0].cluster !== 0 || shaped.glyphs[0].glyphId <= 0) {
      throw new Error(`Fixture character ${JSON.stringify(character)} is not a one-to-one glyph mapping.`);
    }
    mappings.push([character.codePointAt(0), shaped.glyphs[0].glyphId]);
  }
  const byScalar = new Map(mappings);
  const charcodes = Array.from(text, character => byScalar.get(character.codePointAt(0)));
  if (new Set(charcodes).size !== charcodes.length) throw new Error('Fixture text must use unique identity CIDs.');
  const toUnicode = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def\n/CMapName /FWIdentity def /CMapType 2 def\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n${mappings.length} beginbfchar\n${mappings.map(([scalar, gid]) => `<${hex4(gid)}> <${utf16Hex(scalar)}>`).join('\n')}\nendbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end`;

  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const context = document.context;
  const fontFile = context.register(context.flateStream(fontBytes));
  const descriptor = context.register(context.obj({
    Type: 'FontDescriptor', FontName: 'LiberationSansFixture', Flags: 32,
    FontBBox: [-544, -303, 1301, 981], ItalicAngle: 0, Ascent: 905, Descent: -212,
    CapHeight: 687, StemV: 80, FontFile2: fontFile,
  }));
  const descendant = context.register(context.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'LiberationSansFixture',
    CIDSystemInfo: { Registry: PDFHexString.fromText('Adobe'), Ordering: PDFHexString.fromText('Identity'), Supplement: 0 },
    FontDescriptor: descriptor, CIDToGIDMap: 'Identity', DW: 1000,
  }));
  const unicodeStream = context.register(context.flateStream(toUnicode));
  const type0 = context.register(context.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'LiberationSansFixture', Encoding: 'Identity-H',
    DescendantFonts: [descendant], ToUnicode: unicodeStream,
  }));
  const appearance = context.flateStream(
    `q 0.2 0.4 0.8 RG 2 w 4 4 232 52 re S BT /FIdentity 18 Tf 1 0 0 1 12 24 Tm <${charcodes.map(hex4).join('')}> Tj ET Q`,
    { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 240, 60], Matrix: appearanceMatrix,
      Resources: { Font: { FIdentity: type0 } } },
  );
  const annotation = context.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: annotationRect,
    Contents: PDFHexString.fromText(text), DA: PDFString.of('/FIdentity 18 Tf 0 g'),
    AP: { N: context.register(appearance) }, F: 4,
  });
  page.node.set(PDFName.of('Annots'), context.obj([context.register(annotation)]));
  return {
    bytes: new Uint8Array(await document.save({ useObjectStreams: false })),
    fontBytes,
    fontProgramSha256: createHash('sha256').update(fontBytes).digest('hex'),
    mappings,
    provenance: Object.freeze({
      kind: 'verified-unicode-glyph-map-v1',
      sourceChecksum: checksum(fontBytes),
      mappings: mappings.length,
    }),
    text,
    vectorOperator: '4 4 232 52 re S',
  };
}
