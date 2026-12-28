// Synthetic embedded Type 1 subset fonts, structured like pdfTeX output: the
// program contains only the glyphs a document uses (no space glyph), words are
// separated by TJ offsets, and the font dictionary has a Custom (Differences)
// or standard encoding with /Widths. Glyphs are simple filled boxes so the
// fixture needs no third-party font program.
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFArray } from 'pdf-lib';

const EEXEC_KEY = 55665;
const CHARSTRING_KEY = 4330;

function encrypt(bytes, key, prefix = 4) {
  let r = key;
  const input = [...new Array(prefix).fill(0), ...bytes];
  return Uint8Array.from(input, plain => {
    const cipher = (plain ^ (r >> 8)) & 0xff;
    r = ((cipher + r) * 52845 + 22719) & 0xffff;
    return cipher;
  });
}

function charstringNumber(value) {
  if (value >= -107 && value <= 107) return [value + 139];
  if (value >= 108 && value <= 1131) {
    const w = value - 108;
    return [(w >> 8) + 247, w & 0xff];
  }
  if (value >= -1131 && value <= -108) {
    const w = -value - 108;
    return [(w >> 8) + 251, w & 0xff];
  }
  return [255, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

const HSBW = 13;
const RMOVETO = 21;
const RLINETO = 5;
const CLOSEPATH = 9;
const ENDCHAR = 14;
const RETURN = 11;

function charstring(ops) {
  const bytes = [];
  for (const op of ops) {
    if (typeof op === 'number') bytes.push(...charstringNumber(op));
    else bytes.push(op.command);
  }
  return encrypt(bytes, CHARSTRING_KEY);
}

const cmd = command => ({ command });

// A box glyph whose height differs per glyph name, so rendered words differ.
function boxGlyph(width, index) {
  const height = 500 + (index % 5) * 40;
  return charstring([
    0, width, cmd(HSBW),
    60, 0, cmd(RMOVETO),
    width - 120, 0, cmd(RLINETO),
    0, height, cmd(RLINETO),
    -(width - 120), 0, cmd(RLINETO),
    cmd(CLOSEPATH), cmd(ENDCHAR),
  ]);
}

const latin1 = value => Uint8Array.from(Array.from(value, character => character.charCodeAt(0) & 0xff));

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

/**
 * @param {{ fontName: string, glyphNames: string[], advance?: number }} options
 * @returns {{ bytes: Uint8Array, length1: number, length2: number }}
 */
export function type1FontProgram({ fontName, glyphNames, advance = 600 }) {
  const clear = latin1([
    `%!PS-AdobeFont-1.0: ${fontName} 001.000`,
    '11 dict begin',
    `/FontInfo 2 dict dup begin /FullName (${fontName}) readonly def /FamilyName (${fontName}) readonly def end readonly def`,
    `/FontName /${fontName} def`,
    '/Encoding StandardEncoding def',
    '/PaintType 0 def',
    '/FontType 1 def',
    '/FontMatrix [0.001 0 0 0.001 0 0] readonly def',
    '/FontBBox {0 0 1000 800} readonly def',
    'currentdict end',
    'currentfile eexec',
    '',
  ].join('\n'));
  const glyphs = [['.notdef', charstring([0, 0, cmd(HSBW), cmd(ENDCHAR)])],
    ...glyphNames.map((name, index) => [name, boxGlyph(advance, index)])];
  const subr = charstring([cmd(RETURN)]);
  const privatePart = [
    latin1([
      'dup /Private 8 dict dup begin',
      '/RD {string currentfile exch readstring pop} executeonly def',
      '/ND {noaccess def} executeonly def',
      '/NP {noaccess put} executeonly def',
      '/BlueValues [] ND',
      '/MinFeature {16 16} ND',
      '/password 5839 def',
      '/Subrs 1 array',
      `dup 0 ${subr.length} RD `,
    ].join('\n')),
    subr,
    latin1(` NP\nND\n2 index /CharStrings ${glyphs.length} dict dup begin\n`),
  ];
  for (const [name, bytes] of glyphs) {
    privatePart.push(latin1(`/${name} ${bytes.length} RD `), bytes, latin1(' ND\n'));
  }
  privatePart.push(latin1([
    'end',
    'end',
    'readonly put',
    'noaccess put',
    'dup /FontName get exch definefont pop',
    'mark currentfile closefile',
    '',
  ].join('\n')));
  const encrypted = encrypt(concat(privatePart), EEXEC_KEY);
  return { bytes: concat([clear, encrypted]), length1: clear.length, length2: encrypted.length };
}

const ADOBE_NAMES = {
  A: 'A', B: 'B', C: 'C', D: 'D', E: 'E', F: 'F', G: 'G', H: 'H', I: 'I', J: 'J', K: 'K', L: 'L', M: 'M',
  N: 'N', O: 'O', P: 'P', Q: 'Q', R: 'R', S: 'S', T: 'T', U: 'U', V: 'V', W: 'W', X: 'X', Y: 'Y', Z: 'Z',
};

/**
 * One-page PDF with a single embedded Type 1 subset text line.
 * @param {{ fontName?: string, line: Array<string|number>, glyphs: string,
 *   encoding?: 'custom' | 'winansi', size?: number, extraContent?: string }} options
 */
export async function type1SubsetPdf({
  fontName = 'FWTSTA+FernworkTestFace', line, glyphs, encoding = 'custom', size = 24, extraContent = '',
}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const glyphNames = [...new Set(glyphs)].map(character => ADOBE_NAMES[character]);
  if (glyphNames.some(name => !name)) throw new Error('The synthetic Type 1 font supports A-Z only.');
  const program = type1FontProgram({ fontName: fontName.replace(/^[A-Z]{6}\+/u, ''), glyphNames });
  const fontFile = PDFRawStream.of(doc.context.obj({
    Length1: program.length1, Length2: program.length2, Length3: 0,
  }), program.bytes);
  const fontFileRef = doc.context.register(fontFile);
  const descriptor = doc.context.register(doc.context.obj({
    Type: 'FontDescriptor', FontName: PDFName.of(fontName), Flags: 34,
    FontBBox: [0, 0, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: 0, CapHeight: 700, StemV: 80,
    FontFile: fontFileRef,
  }));
  let fontDict;
  if (encoding === 'winansi') {
    // Standard encoding with widths for the whole Latin-1 range, while the
    // program itself only contains the used capitals (no "Udieresis").
    const widths = PDFArray.withContext(doc.context);
    for (let code = 32; code <= 255; code += 1) widths.push(PDFNumber.of(600));
    fontDict = doc.context.obj({
      Type: 'Font', Subtype: 'Type1', BaseFont: PDFName.of(fontName), FirstChar: 32, LastChar: 255,
      Widths: widths, Encoding: 'WinAnsiEncoding', FontDescriptor: descriptor,
    });
  } else {
    // pdfTeX style: codes start at the first used capital, no code 32.
    const codes = glyphNames.map(name => name.charCodeAt(0)).sort((a, b) => a - b);
    const first = codes[0];
    const last = codes.at(-1);
    const widths = PDFArray.withContext(doc.context);
    for (let code = first; code <= last; code += 1) widths.push(PDFNumber.of(codes.includes(code) ? 600 : 0));
    const differences = PDFArray.withContext(doc.context);
    for (const code of codes) {
      differences.push(PDFNumber.of(code));
      differences.push(PDFName.of(String.fromCharCode(code)));
    }
    fontDict = doc.context.obj({
      Type: 'Font', Subtype: 'Type1', BaseFont: PDFName.of(fontName), FirstChar: first, LastChar: last,
      Widths: widths, Encoding: doc.context.obj({ Type: 'Encoding', Differences: differences }),
      FontDescriptor: descriptor,
    });
  }
  const fontRef = doc.context.register(fontDict);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: fontRef } }));
  const operands = line.map(part => typeof part === 'number' ? String(part) : `(${part})`).join('');
  const content = doc.context.flateStream([
    extraContent,
    `BT /F1 ${size} Tf 40 200 Td [${operands}] TJ ET`,
  ].join('\n'));
  page.node.set(PDFName.of('Contents'), doc.context.register(content));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

/**
 * Chrome/Skia-style page: a Type 3 font and one text object per glyph,
 * spaces included as their own (blank) glyph objects. Skia names the face
 * in the font descriptor, which lets the editor pick its bundled look-alike.
 * @param {{ text: string, size?: number, fontName?: string }} options
 */
export async function type3PerGlyphPdf({ text, size = 20, fontName = 'AAAAAA+Roboto-Regular' }) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const advance = 600;
  const letters = [...new Set(text.replace(/\s/gu, ''))];
  if (letters.some(character => !ADOBE_NAMES[character])) throw new Error('A-Z only.');
  const procs = {};
  letters.forEach((character, index) => {
    const height = 500 + (index % 5) * 40;
    procs[character] = doc.context.register(doc.context.flateStream(
      `${advance} 0 0 0 ${advance} ${height} d1 60 0 ${advance - 120} ${height} re f`));
  });
  procs.space = doc.context.register(doc.context.flateStream(`${advance} 0 d0`));
  const codes = [32, ...letters.map(character => character.charCodeAt(0))].sort((a, b) => a - b);
  const differences = PDFArray.withContext(doc.context);
  const widths = PDFArray.withContext(doc.context);
  for (const code of codes) {
    differences.push(PDFNumber.of(code));
    differences.push(PDFName.of(code === 32 ? 'space' : String.fromCharCode(code)));
  }
  for (let code = codes[0]; code <= codes.at(-1); code += 1) widths.push(PDFNumber.of(codes.includes(code) ? advance : 0));
  const charProcs = doc.context.obj({});
  for (const [name, ref] of Object.entries(procs)) charProcs.set(PDFName.of(name), ref);
  const font = doc.context.register(doc.context.obj({
    Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 800], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: charProcs, Encoding: doc.context.obj({ Type: 'Encoding', Differences: differences }),
    FirstChar: codes[0], LastChar: codes.at(-1), Widths: widths, Resources: doc.context.obj({}),
    FontDescriptor: doc.context.register(doc.context.obj({
      Type: 'FontDescriptor', FontName: PDFName.of(fontName), Flags: 4,
      FontBBox: [0, 0, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: 0, CapHeight: 700, StemV: 80,
    })),
  }));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { T3: font } }));
  let x = 40;
  const objects = [];
  for (const character of text) {
    const code = character === ' ' ? '\\040' : character;
    objects.push(`BT /T3 ${size} Tf 1 0 0 1 ${x.toFixed(3)} 200 Tm (${code}) Tj ET`);
    x += advance / 1000 * size;
  }
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(objects.join('\n'))));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}
