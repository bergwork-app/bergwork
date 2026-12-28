// @ts-check
// PDF object syntax for direct values (ISO 32000-2 7.3): what the native annotation and page entry commands
// (EPDFAnnot_SetEntrySyntax, EPDFPage_SetEntrySyntax, PDFium patch annotation-dictionary-entries) take and give back.
//
// JS values map as follows: numbers, booleans, null; a JS string is a PDF text string; `pdfName('Measure')` is a
// name; arrays and plain objects are arrays and dictionaries. Parsing gives the same shapes back (names as PdfName),
// and `plainPdf()` turns names into strings, as the pdf-lib reader (`plainPdfValue`) did.

import { pdfNumber } from '../model/pdf-number.js';
export { pdfNumber };

export class PdfName {
  /** @param {string} name */
  constructor(name) { this.name = String(name); }
  toString() { return this.name; }
}

/** @param {string} name */
export const pdfName = name => new PdfName(name);

const REGULAR_NAME_CHAR = /^[!-~]$/u;
const DELIMITERS = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%', '#']);

function nameSyntax(name) {
  let out = '/';
  for (const char of String(name)) {
    const code = char.charCodeAt(0);
    if (code < 256 && REGULAR_NAME_CHAR.test(char) && !DELIMITERS.has(char)) out += char;
    else if (code < 256) out += `#${code.toString(16).padStart(2, '0')}`;
    else for (const byte of new TextEncoder().encode(char)) out += `#${byte.toString(16).padStart(2, '0')}`;
  }
  return out;
}

/** A text string: a literal for printable ASCII, UTF-16BE (with BOM) as hex otherwise. ASCII output only. */
export function pdfTextSyntax(value) {
  const text = String(value ?? '');
  if (/^[\x20-\x7e]*$/u.test(text)) return `(${text.replace(/[\\()]/gu, match => `\\${match}`)})`;
  let hex = 'feff';
  for (let index = 0; index < text.length; index += 1) hex += text.charCodeAt(index).toString(16).padStart(4, '0');
  return `<${hex}>`;
}

/** Serializes a JS value (see the module comment) as PDF syntax. */
export function toPdfSyntax(value) {
  if (value instanceof PdfName) return nameSyntax(value.name);
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return pdfNumber(value);
  if (typeof value === 'string') return pdfTextSyntax(value);
  if (Array.isArray(value)) return `[${value.map(toPdfSyntax).join(' ')}]`;
  if (typeof value === 'object') {
    const parts = [];
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      parts.push(`${nameSyntax(key)} ${toPdfSyntax(item)}`);
    }
    return `<<${parts.join(' ')}>>`;
  }
  throw new TypeError(`Cannot write ${typeof value} as PDF syntax.`);
}

/** Bytes of a PDF string (each char one byte) as text: UTF-16BE with BOM, UTF-8 with BOM, else PDFDocEncoding≈Latin-1. */
export function decodePdfStringBytes(bytes) {
  if (bytes.length >= 2 && bytes.charCodeAt(0) === 0xfe && bytes.charCodeAt(1) === 0xff) {
    let out = '';
    for (let index = 2; index + 1 < bytes.length; index += 2) out += String.fromCharCode((bytes.charCodeAt(index) << 8) | bytes.charCodeAt(index + 1));
    return out;
  }
  if (bytes.length >= 3 && bytes.charCodeAt(0) === 0xef && bytes.charCodeAt(1) === 0xbb && bytes.charCodeAt(2) === 0xbf) {
    return new TextDecoder().decode(Uint8Array.from(bytes.slice(3), char => char.charCodeAt(0)));
  }
  return bytes;
}

const WHITESPACE = new Set([' ', '\t', '\r', '\n', '\f', '\0']);

/**
 * Parses one direct PDF object. Indirect references ("12 0 R") come back as { ref: 12 }. Strings are decoded text.
 * @param {string} text  the syntax, one char per byte (as the native getters return it)
 */
export function parsePdfSyntax(text) {
  const source = String(text ?? '');
  let position = 0;
  const peek = () => source[position];
  const skip = () => {
    while (position < source.length) {
      const char = source[position];
      if (WHITESPACE.has(char)) { position += 1; continue; }
      if (char === '%') { while (position < source.length && source[position] !== '\n' && source[position] !== '\r') position += 1; continue; }
      break;
    }
  };
  const isDelimiter = char => char === undefined || WHITESPACE.has(char) || '()<>[]{}/%'.includes(char);
  const token = () => {
    const start = position;
    while (position < source.length && !isDelimiter(source[position])) position += 1;
    return source.slice(start, position);
  };
  const literal = () => {
    position += 1;
    let depth = 1;
    let out = '';
    while (position < source.length) {
      const char = source[position++];
      if (char === '\\') {
        const next = source[position++];
        if (next === undefined) break;
        const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
        if (next in map) out += map[next];
        else if (next === '\r') { if (source[position] === '\n') position += 1; }
        else if (next === '\n') { /* line continuation */ }
        else if (/[0-7]/u.test(next)) {
          let octal = next;
          while (octal.length < 3 && /[0-7]/u.test(source[position] || '')) octal += source[position++];
          out += String.fromCharCode(parseInt(octal, 8) & 255);
        } else out += next;
        continue;
      }
      if (char === '(') depth += 1;
      if (char === ')') { depth -= 1; if (!depth) break; }
      out += char;
    }
    return decodePdfStringBytes(out);
  };
  const hexString = () => {
    position += 1;
    let digits = '';
    while (position < source.length && source[position] !== '>') {
      if (/[0-9a-fA-F]/u.test(source[position])) digits += source[position];
      position += 1;
    }
    position += 1;
    if (digits.length % 2) digits += '0';
    let out = '';
    for (let index = 0; index < digits.length; index += 2) out += String.fromCharCode(parseInt(digits.slice(index, index + 2), 16));
    return decodePdfStringBytes(out);
  };
  const name = () => {
    position += 1;
    const raw = token();
    const bytes = raw.replace(/#([0-9a-fA-F]{2})/gu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    let decoded = bytes;
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes, char => char.charCodeAt(0))); } catch { /* Latin-1 */ }
    return new PdfName(decoded);
  };
  const value = (depth = 0) => {
    if (depth > 64) throw new SyntaxError('PDF syntax nests too deeply.');
    skip();
    const char = peek();
    if (char === undefined) throw new SyntaxError('Unexpected end of PDF syntax.');
    if (char === '/') return name();
    if (char === '(') return literal();
    if (char === '<' && source[position + 1] === '<') {
      position += 2;
      const dict = {};
      for (;;) {
        skip();
        if (source[position] === '>' && source[position + 1] === '>') { position += 2; return dict; }
        if (peek() !== '/') throw new SyntaxError(`Dictionary key expected at ${position}.`);
        const key = name().name;
        dict[key] = value(depth + 1);
      }
    }
    if (char === '<') return hexString();
    if (char === '[') {
      position += 1;
      const array = [];
      for (;;) {
        skip();
        if (peek() === ']') { position += 1; return array; }
        if (peek() === undefined) throw new SyntaxError('Unterminated PDF array.');
        array.push(value(depth + 1));
      }
    }
    const word = token();
    if (!word) throw new SyntaxError(`Unexpected "${char}" in PDF syntax.`);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    const number = Number(word);
    if (!Number.isFinite(number)) throw new SyntaxError(`Unknown PDF token "${word}".`);
    // An indirect reference: "12 0 R".
    const save = position;
    skip();
    const generation = token();
    skip();
    if (/^\d+$/u.test(word) && /^\d+$/u.test(generation) && source[position] === 'R' && isDelimiter(source[position + 1])) {
      position += 1;
      return { ref: number };
    }
    position = save;
    return number;
  };
  return value();
}

/** Names to strings, references kept, recursively (the shape `plainPdfValue` gave from pdf-lib). */
export function plainPdf(value) {
  if (value instanceof PdfName) return value.name;
  if (Array.isArray(value)) return value.map(plainPdf);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = plainPdf(item);
    return out;
  }
  return value;
}

/** A number array from syntax ("[1 2 3]"), or null. */
export function pdfNumberArray(syntax) {
  if (!syntax) return null;
  try {
    const value = parsePdfSyntax(syntax);
    return Array.isArray(value) && value.every(item => typeof item === 'number') ? value : null;
  } catch {
    return null;
  }
}

/**
 * A one-page PDF whose page is an appearance: MediaBox = `rect` (user space of the target page), `content` drawn in
 * that space, `resources` the resource dictionary (syntax). EPDFAnnot_SetAppearanceFromPage turns it into the
 * annotation's /AP /N form (BBox = MediaBox, identity matrix), so it lands exactly on the annotation's /Rect.
 */
export function appearanceFragmentPdf({ rect, content, resources = '<<>>', embeddedFont = null }) {
  const box = (rect || []).map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] - box[0] <= 0 || box[3] - box[1] <= 0) {
    throw new TypeError('An appearance needs a non-empty rectangle.');
  }
  const body = String(content || '');
  if (/[^\x00-\x7f]/u.test(body) || /[^\x00-\x7f]/u.test(resources)) throw new TypeError('Appearance syntax must be ASCII.');
  let fonts = [];
  if (embeddedFont) {
    // The font the content names (`key`) becomes the embedded one; everything else in the resources stays.
    const { key, name, program, compressed, first, widths, box: fontBox, ascent, descent } = embeddedFont;
    const named = new RegExp(`/${key}\\s*<<[^<>]*>>`, 'u');
    if (!named.test(resources)) throw new TypeError(`The appearance has no font ${key}.`);
    resources = resources.replace(named, `/${key} 5 0 R`);
    const file = compressed || program;
    fonts = [
      `<< /Type /Font /Subtype /TrueType /BaseFont /${name} /Encoding /WinAnsiEncoding /FirstChar ${pdfNumber(first)} /LastChar ${first + widths.length - 1} /Widths [${widths.map(pdfNumber).join(' ')}] /FontDescriptor 6 0 R >>`,
      `<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [${fontBox.map(pdfNumber).join(' ')}] /ItalicAngle 0 /Ascent ${pdfNumber(ascent)} /Descent ${pdfNumber(descent)} /CapHeight 716 /StemV 80 /FontFile2 7 0 R >>`,
      `<< /Length ${file.byteLength} /Length1 ${program.byteLength}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n${Array.from(file, byte => String.fromCharCode(byte)).join('')}\nendstream`,
    ];
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [${box.map(pdfNumber).join(' ')}] /Resources ${resources} /Contents 4 0 R >>`,
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    ...fonts,
  ];
  let out = '%PDF-1.7\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, char => char.charCodeAt(0));
}
