// A bundled TrueType face as a pdf-lib font, for the writers that work with pdf-lib and Helvetica (watermark, headers and
// footers): the letters of `texts` as a subset, /Identity-H, searchable through /ToUnicode. It answers what a standard
// pdf-lib font is asked here: ref, encodeText, widthOfTextAtSize, heightAtSize.

import { createAdvanceMeasurer, glyphIdLookup, readTables, subsetTrueTypeFont, viewOf } from '../ocr/truetype-subset.js';
import { characterWithoutFontMessage } from './letters-outside-standard-faces.js';

/** The characters of `text` a face has no glyph for. */
export function lettersMissingIn(fontBytes, text) {
  const glyph = glyphIdLookup(fontBytes);
  return [...new Set(String(text))].filter(character => /[^\p{Cc}\p{Cf}\p{Zs}]/u.test(character) && !glyph(character.codePointAt(0)));
}

export function embedLetters(PDFLib, pdf, fontBytes, texts) {
  const letters = [...new Set(texts.join(''))];
  const missing = lettersMissingIn(fontBytes, letters.join(''));
  if (missing.length) throw new Error(characterWithoutFontMessage(missing));
  const { bytes, postScriptName } = subsetTrueTypeFont(fontBytes, letters.map(letter => letter.codePointAt(0)));
  const glyph = glyphIdLookup(bytes), advance = createAdvanceMeasurer(bytes);
  const tables = readTables(bytes), head = viewOf(tables.get('head')), hhea = viewOf(tables.get('hhea'));
  const em = value => Math.round(value * 1000 / (head.getUint16(18) || 1000));
  const { context } = pdf, { PDFName, PDFHexString } = PDFLib;
  const four = value => value.toString(16).toUpperCase().padStart(4, '0');
  const utf16 = letter => Array.from({ length: letter.length }, (_, index) => four(letter.charCodeAt(index))).join('');
  const used = letters.map(letter => [glyph(letter.codePointAt(0)), letter]).filter(([id]) => id > 0).sort((a, b) => a[0] - b[0]);
  const blocks = [];
  for (let start = 0; start < used.length; start += 100) {
    const part = used.slice(start, start + 100);
    blocks.push(`${part.length} beginbfchar\n${part.map(([id, letter]) => `<${four(id)}> <${utf16(letter)}>`).join('\n')}\nendbfchar`);
  }
  const toUnicode = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
    `${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: postScriptName, Flags: 4,
    FontBBox: [36, 38, 40, 42].map(offset => em(head.getInt16(offset))), ItalicAngle: 0,
    Ascent: em(hhea.getInt16(4)), Descent: em(hhea.getInt16(6)), CapHeight: 716, StemV: /bold/iu.test(postScriptName) ? 140 : 80,
    FontFile2: context.register(context.flateStream(bytes, { Length1: bytes.byteLength })) }));
  const descendant = context.register(context.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: postScriptName,
    CIDSystemInfo: { Registry: PDFLib.PDFString.of('Adobe'), Ordering: PDFLib.PDFString.of('Identity'), Supplement: 0 },
    FontDescriptor: descriptor, CIDToGIDMap: PDFName.of('Identity'), DW: 0,
    W: used.flatMap(([id, letter]) => [id, [Math.round(advance(letter) * 1000)]]) }));
  const ref = context.register(context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: postScriptName, Encoding: 'Identity-H',
    DescendantFonts: [descendant], ToUnicode: context.register(context.flateStream(toUnicode)) }));
  return {
    ref,
    encodeText: text => PDFHexString.of(Array.from(String(text), letter => four(glyph(letter.codePointAt(0)))).join('')),
    widthOfTextAtSize: (text, size) => advance(text) * size,
    heightAtSize: size => size * 0.718, // Helvetica's, so a stamp stands where the Helvetica one stands
  };
}
