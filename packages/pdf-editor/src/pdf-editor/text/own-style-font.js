// A word in bold or italic drawn in the letters of its own font, where the document has no such face: a copy of the font
// with heavier strokes or slanted letters (ocr/outline-font.js). The letters keep their shapes and widths, so nothing
// else on the line moves. This is what browsers and Word do for a missing face, without their outline stroke: viewers draw
// a stroke thinner than a pixel as a whole one, and small words clog.
//
// The font's name says what it is, for this editor and for others: FWS, the style of the line it stands in, its own style,
// one letter more, then the font's family with its new style ("FWSNBA+Aptos,Bold"). The line stays one line by it.

const TAG = 'FWS';
const LETTERS = Object.freeze({ '': 'N', b: 'B', i: 'I', bi: 'Z' });
const STYLES = Object.freeze({ N: { bold: false, italic: false }, B: { bold: true, italic: false },
  I: { bold: false, italic: true }, Z: { bold: true, italic: true } });
const NAME = new RegExp(`^${TAG}([NBIZ])([NBIZ])[A-Z]\\+(.*?)(?:,(?:Bold|Italic|BoldItalic))?$`, 'u');

export const ownStyleOfLetter = letter => STYLES[letter];
export const ownStyleLetter = ({ bold = false, italic = false } = {}) => LETTERS[`${bold ? 'b' : ''}${italic ? 'i' : ''}`];

/** What the name of a font made here says: { line, bold, italic, base }, or null for any other font. */
export function ownStyleOfFontName(name) {
  const match = NAME.exec(String(name || ''));
  return match ? { line: match[1], ...STYLES[match[2]], base: match[3] } : null;
}

export function ownStyleFontName(base, style, line) {
  // Without the words of the style the letters no longer have: an italic line made upright is not "Arial-Italic".
  const plain = String(base || 'Font').replace(/^[A-Z]{6}\+/u, '').replace(/[-,_ ]?(?:Bold|Italic|Oblique|BoldIt|BdIt|Bd|It|Obl|ReguItal|MediItal|Medi|Ital)+(?=$|[^a-z])/gu, '')
    .replace(/[^\x21-\x7e]/gu, '').slice(0, 48) || 'Font';
  const suffix = style.bold ? style.italic ? ',BoldItalic' : ',Bold' : style.italic ? ',Italic' : '';
  return `${TAG}${ownStyleLetter(line)}${ownStyleLetter(style)}A+${plain}${suffix}`;
}

// A bold face has strokes about one and a half times as heavy. Thin fonts get more, heavy ones less. The feet and hairlines of
// a serif face grow by the same amount as its stems: with more of it e, a and g close at 6 pt.
const BOLD_STROKE = { sans: 0.112, serif: 0.095 };
const THICKEN = { sans: [0.025, 0.05], serif: [0.02, 0.035] };

/** Added stroke width in em for a font with strokes of `stroke` em. */
export function ownBoldThickening(stroke, { serif = false } = {}) {
  const kind = serif ? 'serif' : 'sans';
  const [least, most] = THICKEN[kind];
  return Number.isFinite(stroke) && stroke > 0 ? Math.min(most, Math.max(least, BOLD_STROKE[kind] - stroke)) : (least + most) / 2;
}

const SLANT = Math.tan(12 * Math.PI / 180);

/** The contours of a letter leaning to the right by 12 degrees about the baseline. */
export function slantedContours(contours) {
  const lean = point => ({ x: point.x + point.y * SLANT, y: point.y });
  return contours.map(contour => contour.map(step => (step.type === 'curve'
    ? { type: 'curve', one: lean(step.one), two: lean(step.two), to: lean(step.to) } : { type: step.type, to: lean(step.to) })));
}

export const stretchedContours = (contours, factor) => (factor === 1 ? contours : contours.map(contour => contour.map(step =>
  Object.fromEntries(Object.entries(step).map(([key, value]) => [key, key === 'type' ? value : { x: value.x * factor, y: value.y }])))));

/** A font's name without its subset tag and the words of its style: "ABCDEF+Aptos,Bold" and "Aptos" are one family. */
export function fontFamilyStem(name) {
  return String(name || '').replace(/^[A-Z]{6}\+/u, '').replace(/[-,_ ](?:Regular|Regu|Roman|Book|Normal|Medi|Bd|Rg|It)(?=$|[-,_ ])/gu, '')
    .replace(/(?:Bold|Italic|Oblique|Regular|Ital)(?![a-z])/gu, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}
