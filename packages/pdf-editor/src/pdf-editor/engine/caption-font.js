// The font of a measurement's caption with "m²" or "m³": PDFium draws ² and ³ of its own Helvetica much heavier than the letters around them
// (drawnTooHeavy). The caption stays written as it always was (/Helv, WinAnsi codes), so every version of the editor reads it back
// (drawnCaption); only what /Helv stands for is embedded: the caption's letters of the twin, about 2 KB.

import { createAdvanceMeasurer, glyphLocations, readTables, subsetTrueTypeFont, viewOf, writeFont } from '../ocr/truetype-subset.js';

/** What a drawn-only font needs; hinting (most of a small subset) and layout tables stay out. */
const KEPT_TABLES = ['cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'post'];
const WE_HAVE_INSTRUCTIONS = 0x0100, MORE_COMPONENTS = 0x0020;

/** A glyph without its hinting instructions; its outline stays as it is. */
function plainGlyph(data) {
  if (data.byteLength < 10) return data;
  const out = new Uint8Array(data), view = viewOf(out), contours = view.getInt16(0);
  if (contours >= 0) {
    const at = 10 + contours * 2, length = view.getUint16(at);
    view.setUint16(at, 0);
    const plain = new Uint8Array(out.byteLength - length);
    plain.set(out.subarray(0, at + 2));
    plain.set(out.subarray(at + 2 + length), at + 2);
    return plain;
  }
  for (let offset = 10; ;) {
    const flags = view.getUint16(offset);
    view.setUint16(offset, flags & ~WE_HAVE_INSTRUCTIONS);
    offset += 4 + (flags & 1 ? 4 : 2) + (flags & 0x08 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
    if (!(flags & MORE_COMPONENTS)) return out.subarray(0, offset);
  }
}

function withoutHinting(fontBytes) {
  const tables = readTables(fontBytes), count = viewOf(tables.get('maxp')).getUint16(4), at = glyphLocations(tables, count);
  const glyphs = Array.from({ length: count }, (_, id) => plainGlyph(tables.get('glyf').subarray(at[id], Math.max(at[id], at[id + 1]))));
  const padded = length => (length + 3) & ~3;
  const glyf = new Uint8Array(glyphs.reduce((sum, data) => sum + padded(data.byteLength), 0)), loca = new Uint8Array((count + 1) * 4);
  let cursor = 0;
  glyphs.forEach((data, id) => { viewOf(loca).setUint32(id * 4, cursor); glyf.set(data, cursor); cursor += padded(data.byteLength); });
  viewOf(loca).setUint32(count * 4, cursor);
  const head = new Uint8Array(tables.get('head'));
  viewOf(head).setUint32(8, 0);
  viewOf(head).setInt16(50, 1);
  const all = new Map([...tables, ['glyf', glyf], ['loca', loca], ['head', head]]);
  return writeFont(new Map(KEPT_TABLES.map(tag => [tag, all.get(tag)])));
}

/**
 * `letters` (Latin-1) of a bundled face as a simple font with WinAnsi codes: what appearanceFragmentPdf needs of it.
 * @returns {{ name: string, program: Uint8Array, first: number, widths: number[], box: number[], ascent: number, descent: number }}
 */
export function captionFont(fontBytes, letters) {
  const codes = [...new Set(letters)].map(letter => letter.charCodeAt(0)).filter(code => code >= 0x20 && (code < 0x7f || code >= 0xa0 && code <= 0xff)).sort((a, b) => a - b);
  const { bytes, postScriptName } = subsetTrueTypeFont(fontBytes, codes), advance = createAdvanceMeasurer(bytes);
  const tables = readTables(bytes), head = viewOf(tables.get('head')), hhea = viewOf(tables.get('hhea'));
  const em = value => Math.round(value * 1000 / (head.getUint16(18) || 1000));
  const used = new Set(codes);
  return {
    name: postScriptName, program: withoutHinting(bytes), first: codes[0],
    widths: Array.from({ length: codes.at(-1) - codes[0] + 1 }, (_, index) =>
      used.has(codes[0] + index) ? Math.round(advance(String.fromCharCode(codes[0] + index)) * 1000) : 0),
    box: [36, 38, 40, 42].map(offset => em(head.getInt16(offset))), ascent: em(hhea.getInt16(4)), descent: em(hhea.getInt16(6)),
  };
}
