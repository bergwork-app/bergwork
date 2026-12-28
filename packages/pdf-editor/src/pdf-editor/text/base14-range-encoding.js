const MAX_TEXT_CODE_UNITS = 256 * 1024;

const FACES = new Set([
  'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
  'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic',
  'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
]);

export class Base14EligibilityError extends TypeError {
  constructor(code, message) {
    super(message);
    this.name = 'Base14EligibilityError';
    this.code = code;
  }
}

const reject = (code, message) => { throw new Base14EligibilityError(code, message); };

// PDF WinAnsiEncoding mostly follows Windows-1252. Printable ASCII and Latin-1
// map to their byte values except NBSP/soft hyphen: PDF maps those slots to
// ordinary space/hyphen, so preserving those Unicode scalars requires rejection.
// These are the additional assigned 0x80..0x9F codes.
// Source: PDF 1.7, Annex D.2 and the Windows ANSI character set table.
const WIN_ANSI_SPECIAL = new Map([
  [0x20ac,0x80], [0x201a,0x82], [0x0192,0x83], [0x201e,0x84], [0x2026,0x85],
  [0x2020,0x86], [0x2021,0x87], [0x02c6,0x88], [0x2030,0x89], [0x0160,0x8a],
  [0x2039,0x8b], [0x0152,0x8c], [0x017d,0x8e], [0x2018,0x91], [0x2019,0x92],
  [0x201c,0x93], [0x201d,0x94], [0x2022,0x95], [0x2013,0x96], [0x2014,0x97],
  [0x02dc,0x98], [0x2122,0x99], [0x0161,0x9a], [0x203a,0x9b], [0x0153,0x9c],
  [0x017e,0x9e], [0x0178,0x9f],
]);

/**
 * The characters of `text` that PDF WinAnsiEncoding has no code for (whitespace aside). A standard Helvetica, Times
 * or Courier written by PDFium (FPDFPageObj_NewTextObj, WinAnsiEncoding) gets code 0xFF ("ÿ") for each of them.
 */
export function charactersOutsideWinAnsi(text) {
  const missing = [];
  for (const character of new Set(Array.from(String(text ?? '')))) {
    if (/\s/u.test(character)) continue;
    const scalar = character.codePointAt(0);
    if ((scalar >= 0x20 && scalar <= 0x7e) || (scalar >= 0xa0 && scalar <= 0xff) || WIN_ANSI_SPECIAL.has(scalar)) continue;
    missing.push(character);
  }
  return missing;
}

// Adobe StandardEncoding is not ASCII: notably codes 39 and 96 are curly
// quotes. Keep an explicit Unicode-to-code table rather than using charCodeAt.
// Source: PDF 1.7, Annex D.1, Adobe Standard Latin character set.
const STANDARD = new Map();
for (let code = 32; code <= 126; code += 1) STANDARD.set(code, code);
STANDARD.delete(0x27); STANDARD.delete(0x60);
STANDARD.set(0x2019, 39); STANDARD.set(0x2018, 96);
for (const [unicode, code] of [
  [0x00a1,161],[0x00a2,162],[0x00a3,163],[0x2044,164],[0x00a5,165],[0x0192,166],
  [0x00a7,167],[0x00a4,168],[0x0027,169],[0x201c,170],[0x00ab,171],[0x2039,172],
  [0x203a,173],[0xfb01,174],[0xfb02,175],[0x2013,177],[0x2020,178],[0x2021,179],
  [0x00b7,180],[0x00b6,182],[0x2022,183],[0x201a,184],[0x201e,185],[0x201d,186],
  [0x00bb,187],[0x2026,188],[0x2030,189],[0x00bf,191],[0x0060,193],[0x00b4,194],
  [0x02c6,195],[0x02dc,196],[0x00af,197],[0x02d8,198],[0x02d9,199],[0x00a8,200],
  [0x02da,202],[0x00b8,203],[0x02dd,205],[0x02db,206],[0x02c7,207],[0x2014,208],
  [0x00c6,225],[0x00aa,227],[0x0141,232],[0x00d8,233],[0x0152,234],[0x00ba,235],
  [0x00e6,241],[0x0131,245],[0x0142,248],[0x00f8,249],[0x0153,250],[0x00df,251],
]) STANDARD.set(unicode, code);

function encodingName(evidence) {
  if (!Object.hasOwn(evidence, 'encoding')) {
    reject('incomplete-evidence', 'Font dictionary evidence must explicitly include encoding (null means absent).');
  }
  if (evidence.encoding == null) return 'StandardEncoding';
  if (typeof evidence.encoding !== 'string') {
    reject('encoding-dictionary', 'Base14 range formatting does not support encoding dictionaries or Differences.');
  }
  const value = evidence.encoding.replace(/^\//u, '');
  if (!['WinAnsiEncoding', 'StandardEncoding'].includes(value)) {
    reject('unsupported-encoding', `Base14 range formatting does not support ${value || 'this encoding'}.`);
  }
  return value;
}

/**
 * Validates already-parsed PDF font dictionary evidence and returns exact
 * one-byte codes. It does not inspect PDF bytes and must not be called with a
 * guessed family name: the caller owns dictionary/resource identity checks.
 */
export function encodeEligibleBase14Range(text, evidence = {}) {
  if (typeof text !== 'string') reject('invalid-text', 'Base14 range text must be a string.');
  if (text.length > MAX_TEXT_CODE_UNITS) reject('resource-limit', 'Base14 range text exceeds the encoding safety limit.');
  const baseFont = typeof evidence.baseFont === 'string' ? evidence.baseFont.replace(/^\//u, '') : '';
  if (evidence.subtype !== 'Type1' || !FACES.has(baseFont)) {
    reject('not-base14', 'The source must be an exact Helvetica, Times or Courier Type1 Base14 font.');
  }
  for (const field of ['embedded','fontFilePresent','fontDescriptorPresent','widthsPresent',
    'firstCharPresent','lastCharPresent','toUnicodePresent']) {
    if (typeof evidence[field] !== 'boolean') {
      reject('incomplete-evidence', `Font dictionary evidence must explicitly include ${field}.`);
    }
  }
  if (evidence.embedded === true || evidence.fontFilePresent === true || evidence.fontDescriptorPresent === true) {
    reject('embedded-font', 'Embedded or described fonts require the exact embedded-font editing path.');
  }
  if (evidence.widthsPresent === true || evidence.firstCharPresent === true || evidence.lastCharPresent === true) {
    reject('custom-metrics', 'Fonts with explicit character metrics cannot use canonical Base14 range formatting.');
  }
  if (evidence.toUnicodePresent === true) {
    reject('custom-unicode-map', 'Fonts with a custom ToUnicode map require exact map verification.');
  }
  const encoding = encodingName(evidence);
  const scalars = Array.from(text, character => character.codePointAt(0));
  const bytes = new Uint8Array(scalars.length);
  for (let index = 0; index < scalars.length; index += 1) {
    const scalar = scalars[index];
    if (scalar < 0x20 || scalar === 0x7f || (scalar >= 0xd800 && scalar <= 0xdfff)) {
      reject('layout-control', 'Controls and line breaks require a text-frame layout operation.');
    }
    const code = encoding === 'WinAnsiEncoding'
      ? ((scalar >= 0x20 && scalar <= 0x7e) || (scalar >= 0xa0 && scalar <= 0xff && ![0xa0,0xad].includes(scalar))
          ? scalar : WIN_ANSI_SPECIAL.get(scalar))
      : STANDARD.get(scalar);
    if (!Number.isInteger(code)) {
      reject('unencodable-character', `The source ${encoding} font cannot encode U+${scalar.toString(16).toUpperCase()}.`);
    }
    bytes[index] = code;
  }
  return Object.freeze({ baseFont, encoding, bytes });
}
