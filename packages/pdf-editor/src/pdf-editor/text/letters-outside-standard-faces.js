// Letters the standard faces cannot write. Helvetica, Times and Courier in a PDF know Windows-1252: no Polish ł, Czech ř,
// Turkish ğ, Greek or Cyrillic. PDFium writes "ÿ" for them on a page, leaves them out in a FreeText and stacks them in a
// form field; the screen still shows what was typed. Every way text gets into the file asks here first and then lets the
// normal text writer set the text in the face's bundled twin (Liberation, the same widths) and the fallback faces.

import { product } from '../brand.js';
import { libraryFace, resolveLibraryFontSubstitution } from '../interaction/bundled-font-library.js';
import { charactersOutsideWinAnsi } from './base14-range-encoding.js';

/** PDFium's font numbers (FreeText /DA). */
const STANDARD_FACES = ['Courier', 'Courier-Bold', 'Courier-BoldOblique', 'Courier-Oblique',
  'Helvetica', 'Helvetica-Bold', 'Helvetica-BoldOblique', 'Helvetica-Oblique',
  'Times-Roman', 'Times-Bold', 'Times-BoldItalic', 'Times-Italic'];
export const standardFaceByNumber = number => STANDARD_FACES[Number(number)] || 'Helvetica';

// The names form fields use for their fonts (/DA).
const FORM_FONT_NAMES = { helv: 4, hebo: 5, hebd: 5, hebi: 6, heob: 7, heit: 7, tiro: 8, tibo: 9, tibd: 9, tibi: 10, tiit: 11, cour: 0, cobo: 1, cobd: 1, cobi: 2, coob: 3, coit: 3 };
/** The standard face a font name or a form field's font name (Helv, TiRo, ArialMT, ABCDEF+Times-Bold …) stands for. */
export function standardFaceForName(name = '') {
  const value = String(name).replace(/^\/?(?:[A-Z]{6}\+)?/u, '');
  if (value.toLowerCase() in FORM_FONT_NAMES) return STANDARD_FACES[FORM_FONT_NAMES[value.toLowerCase()]];
  const family = /cour|mono|consol|typewriter/iu.test(value) ? 0 : /times|roman|garamond|georgia|cambria|(?<!sans.?)serif/iu.test(value) ? 8 : 4;
  const bold = /bold|black|heavy/iu.test(value), italic = /ital|obli/iu.test(value);
  return STANDARD_FACES[family + (bold ? (italic ? 2 : 1) : italic ? 3 : 0)];
}

export const needsOtherFace = text => charactersOutsideWinAnsi(text).length > 0;

/** PDFium's own Helvetica draws these three much heavier than the letters around them ("12 m²" looked half bold); its bold faces, Times
 *  and Courier do not. The file was right, only the picture was not: a text typed anew takes the twin, a text of the file stays as it is. */
export const drawnTooHeavy = (text, standardFace) => /^Helvetica(?:-Oblique)?$/u.test(standardFace) && /[²³×]/u.test(String(text ?? ''));

/** The bundled twin of a standard face: { entry, face }. */
export function twinOfStandardFace(name) {
  const match = resolveLibraryFontSubstitution(name) || resolveLibraryFontSubstitution('Helvetica');
  return match && { entry: match.entry, face: match.face || libraryFace(match.entry) };
}

/** The characters shaped runs have no glyph for, without the ones that draw nothing. */
export function charactersWithoutFont(shapedLines) {
  const missing = new Set();
  for (const shaped of shapedLines) for (const glyph of shaped?.glyphs || []) {
    if (glyph.glyphId === 0 && /[^\p{Cc}\p{Cf}\p{Zs}\p{Mn}]/u.test(glyph.unicode || '')) missing.add(glyph.unicode);
  }
  return [...missing];
}

/** `start` names the product of this page. A Worker does not know it: the page words its message anew (PdfEngineError). */
export function characterWithoutFontMessage(characters, start = `No font in ${product().appName} has`, consequence = 'Nothing was changed in your PDF. ') {
  const shown = characters.slice(0, 5).map(character => `“${character}”`).join(', ');
  return `${start} the character${characters.length === 1 ? '' : 's'} ${shown}${characters.length > 5 ? ' …' : ''}. ` +
    `${consequence}Remove ${characters.length === 1 ? 'it' : 'them'} and try again.`;
}

// Where PDFium puts the lines of a FreeText and of a form field, in sizes below the inner edge (measured on 7 sizes and
// borders, letters-outside-standard-faces.test.mjs): our text stands where PDFium's would.
const LINES = { Helvetica: [0.945, 1.169], Times: [0.878, 1.127], Courier: [0.803, 1.051] };
/** The first baseline below the inner edge and the step between lines, in font sizes. */
export function pdfiumLineRule(standardFace) {
  const [ascent, advance] = LINES[/^(Helvetica|Times|Courier)/u.exec(standardFace)?.[1] || 'Helvetica'];
  return { ascent, advance };
}

/** Lines of `text` in `width` (points), broken at spaces, a word that is too long inside itself. */
export function wrapLetters(text, width, measure) {
  const lines = [];
  for (const paragraph of String(text).split(/\r\n|\r|\n/u)) {
    let line = '';
    for (const part of paragraph.match(/\s+|\S+/gu) || []) {
      if (!line.trim() || measure(line + part.trimEnd()) <= width) { if (measure(line + part.trimEnd()) <= width) { line += part; continue; } }
      if (/^\s+$/u.test(part)) { line += part; continue; }
      if (line.trim()) { lines.push(line.trimEnd()); line = ''; }
      for (const character of part) {
        if (line && measure(line + character) > width) { lines.push(line); line = ''; }
        line += character;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
