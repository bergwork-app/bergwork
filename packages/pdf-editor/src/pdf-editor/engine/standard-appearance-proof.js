import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

const BASE14 = new Set([
  '/Courier','/Courier-Bold','/Courier-BoldOblique','/Courier-Oblique',
  '/Helvetica','/Helvetica-Bold','/Helvetica-BoldOblique','/Helvetica-Oblique',
  '/Times-Roman','/Times-Bold','/Times-BoldItalic','/Times-Italic',
]);

function canonicalizeTfAlias(program, alias) {
  const tokens = [];
  const delimiter = character => /[\s()[\]{}<>\/%]/u.test(character);
  for (let offset = 0; offset < program.length;) {
    const character = program[offset];
    if (/\s/u.test(character)) { offset += 1; continue; }
    if (character === '%') {
      while (offset < program.length && !/[\r\n]/u.test(program[offset])) offset += 1;
      continue;
    }
    if (character === '(') {
      const start = offset; let depth = 1; offset += 1;
      while (offset < program.length && depth) {
        if (program[offset] === '\\') { offset += 2; continue; }
        if (program[offset] === '(') depth += 1;
        else if (program[offset] === ')') depth -= 1;
        offset += 1;
      }
      if (depth) return null;
      tokens.push({ start, end: offset, value: '<string>' });
      continue;
    }
    if (character === '<' && program[offset + 1] !== '<') {
      const start = offset;
      const close = program.indexOf('>', offset + 1);
      if (close < 0) return null;
      offset = close + 1;
      tokens.push({ start, end: offset, value: '<hex-string>' });
      continue;
    }
    if (character === ')') return null;
    const start = offset;
    if (character === '/') {
      offset += 1;
      while (offset < program.length && !delimiter(program[offset])) offset += 1;
      if (offset === start + 1) return null;
    } else if ('<>[]{}'.includes(character)) {
      offset += program.slice(offset, offset + 2) === '<<' || program.slice(offset, offset + 2) === '>>' ? 2 : 1;
    } else {
      while (offset < program.length && !delimiter(program[offset])) offset += 1;
    }
    tokens.push({ start, end: offset, value: program.slice(start, offset) });
  }
  if (tokens.some(token => token.value === 'BI' || token.value === 'ID' || token.value === 'EI')) return null;
  const replacements = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== alias) continue;
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(tokens[index + 1]?.value || '') ||
        tokens[index + 2]?.value !== 'Tf') return null;
    replacements.push(tokens[index]);
  }
  if (!replacements.length) return null;
  let canonical = program;
  for (const token of replacements.reverse())
    canonical = `${canonical.slice(0, token.start)}/FWBase14${canonical.slice(token.end)}`;
  return canonical;
}

function singleBase14Font(resources, lookup) {
  if (!(resources instanceof PDFDict) || !resources.has(PDFName.of('Font'))) return undefined;
  const fonts = lookup(resources.get(PDFName.of('Font')));
  if (!(fonts instanceof PDFDict) || fonts.entries().length !== 1) return null;
  const [[aliasName, fontReference]] = fonts.entries();
  if (!(fontReference instanceof PDFRef)) return null;
  const font = lookup(fontReference);
  if (!(font instanceof PDFDict) || String(font.get(PDFName.of('Type'))) !== '/Font' ||
      String(font.get(PDFName.of('Subtype'))) !== '/Type1' ||
      !BASE14.has(String(font.get(PDFName.of('BaseFont')))) ||
      !['undefined','/WinAnsiEncoding'].includes(String(font.get(PDFName.of('Encoding'))))) return null;
  return { alias: String(aliasName), fonts };
}

// Pixel equality alone cannot prove lossless regeneration: invisible or
// off-canvas operators may disappear on a later opacity/frame change. Compare
// the complete exported single-page painting graph as well, resolving object
// numbers but preserving every operator and resource value. This deliberately
// rejects equivalent-but-differently-authored custom artwork.
export async function standardAppearanceGraph(bytes) {
  if (!bytes?.byteLength || bytes.byteLength > 8 * 1024 * 1024) return null;
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (pdf.getPageCount() !== 1) return null;
    const page = pdf.getPage(0), active = new Set();
    let nodes = 0, streamBytes = 0;
    const visit = (reference, depth = 0) => {
      if (++nodes > 4096 || depth > 32) throw new Error('Appearance graph limit');
      const value = pdf.context.lookup(reference);
      if (!value) return null;
      if (active.has(value)) throw new Error('Cyclic appearance graph');
      active.add(value);
      try {
        if (value instanceof PDFRawStream) {
          if (value.contents.length > 2 * 1024 * 1024) throw new Error('Appearance stream limit');
          const decoded = decodePDFRawStream(value).decode();
          streamBytes += decoded.length;
          if (streamBytes > 8 * 1024 * 1024) throw new Error('Appearance decoded limit');
          let program = '';
          for (let offset = 0; offset < decoded.length; offset += 8192)
            program += String.fromCharCode(...decoded.subarray(offset, offset + 8192));
          const localFont = singleBase14Font(pdf.context.lookup(value.dict.get(PDFName.of('Resources'))),
            reference => pdf.context.lookup(reference));
          if (localFont === null) throw new Error('Unsupported or ambiguous Font resources');
          if (localFont) {
            program = canonicalizeTfAlias(program, localFont.alias);
            if (program == null) throw new Error('Ambiguous Base14 font resource use');
          }
          const graph = dictionary(value.dict, depth, true);
          if (localFont) {
            const resources = graph.find(([key]) => key === '/Resources')?.[1];
            const fontEntry = resources?.[0] === 'dict'
              ? resources[1].find(([key]) => key === '/Font')?.[1] : null;
            if (fontEntry?.[0] !== 'dict' || fontEntry[1].length !== 1 ||
                fontEntry[1][0][0] !== localFont.alias) throw new Error('Base14 resource graph mismatch');
            fontEntry[1][0][0] = '/FWBase14';
          }
          return ['stream', graph, program];
        }
        if (value instanceof PDFDict) return ['dict', dictionary(value, depth)];
        if (value instanceof PDFArray) return ['array', value.asArray().map(item => visit(item, depth + 1))];
        return [value.constructor.name, value.toString()];
      } finally { active.delete(value); }
    };
    const dictionary = (dict, depth, stream = false) => dict.entries()
      .filter(([key]) => !stream || !['/Length', '/Filter', '/DecodeParms'].includes(String(key)))
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
      .map(([key, value]) => [String(key), visit(value, depth + 1)]);
    const annotations = pdf.context.lookup(page.node.get(PDFName.of('Annots')));
    if (annotations && (!(annotations instanceof PDFArray) || annotations.size() !== 0)) return null;
    return JSON.stringify(['Contents', 'Resources', 'MediaBox', 'CropBox', 'Rotate', 'UserUnit']
      .map(key => [key, visit(page.node.get(PDFName.of(key)))]));
  } catch { return null; }
}
