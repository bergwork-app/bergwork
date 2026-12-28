import { readFileSync } from 'node:fs';
import { init } from '../../../../packages/pdf-editor/pdfium/runtime/index.js';

const [pdfPath, expectedText = ''] = process.argv.slice(2);
if (!pdfPath || !expectedText) throw new Error('Usage: node inspect-native-text-characters.mjs PDF TEXT');
if (expectedText.length > 4096) throw new Error('Expected text exceeds the native inspection limit.');
const expected = Array.from(expectedText).filter(character => !/\s/u.test(character)).join('');
if (!expected || expected.length > 4096) throw new Error('Expected text must contain 1..4096 non-whitespace characters.');

const pdfium = await init({ wasmBinary: readFileSync(new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
pdfium.PDFiumExt_Init();
const native = pdfium.pdfium;
const bytes = readFileSync(pdfPath);
const bytesPtr = native.wasmExports.malloc(bytes.length);
native.HEAPU8.set(bytes, bytesPtr);
const documentHandle = pdfium.FPDF_LoadMemDocument(bytesPtr, bytes.length, '');
if (!documentHandle) throw new Error('PDFium could not open the PDF.');

const sequences = [];
try {
  for (let pageIndex = 0; pageIndex < Number(pdfium.FPDF_GetPageCount(documentHandle)); pageIndex += 1) {
    const pageHandle = pdfium.FPDF_LoadPage(documentHandle, pageIndex);
    const textPage = pdfium.FPDFText_LoadPage(pageHandle);
    try {
      const count = Number(pdfium.FPDFText_CountChars(textPage));
      if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) throw new Error('Invalid native character count.');
      const characters = Array.from({ length: count }, (_, index) => ({ index,
        value: String.fromCodePoint(Number(pdfium.FPDFText_GetUnicode(textPage, index))) }));
      for (let start = 0; start < characters.length; start += 1) {
        if (/\s/u.test(characters[start].value)) continue;
        const candidate = []; let text = '';
        for (let cursor = start; cursor < characters.length && text.length < expected.length; cursor += 1) {
          if (/\s/u.test(characters[cursor].value)) continue;
          text += characters[cursor].value; candidate.push(characters[cursor]);
          if (!expected.startsWith(text)) break;
          if (text === expected) { sequences.push({ pageIndex, characters: candidate }); break; }
        }
      }
    } finally {
      if (textPage) pdfium.FPDFText_ClosePage(textPage);
      pdfium.FPDF_ClosePage(pageHandle);
    }
  }
  if (sequences.length !== 1) throw new Error(`Expected one native character sequence, found ${sequences.length}.`);
  const match = sequences[0];
  const pageHandle = pdfium.FPDF_LoadPage(documentHandle, match.pageIndex);
  const textPage = pdfium.FPDFText_LoadPage(pageHandle);
  try {
    const matrixPtr = native.wasmExports.malloc(24); const originPtr = native.wasmExports.malloc(16);
    try {
      const characters = match.characters.map(({ index, value }) => {
        if (!pdfium.FPDFText_GetMatrix(textPage, index, matrixPtr)) throw new Error(`Native matrix unavailable for character ${index}.`);
        if (!pdfium.FPDFText_GetCharOrigin(textPage, index, originPtr, originPtr + 8)) throw new Error(`Native origin unavailable for character ${index}.`);
        return { index, value,
          matrix: Array.from({ length: 6 }, (_, component) => native.getValue(matrixPtr + component * 4, 'float')),
          origin: [native.getValue(originPtr, 'double'), native.getValue(originPtr + 8, 'double')],
          fontSize: Number(pdfium.FPDFText_GetFontSize(textPage, index)) };
      });
      console.log(JSON.stringify({ pageIndex: match.pageIndex, text: characters.map(character => character.value).join(''), characters }));
    } finally { native.wasmExports.free(matrixPtr); native.wasmExports.free(originPtr); }
  } finally {
    if (textPage) pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(pageHandle);
  }
} finally {
  pdfium.FPDF_CloseDocument(documentHandle);
  native.wasmExports.free(bytesPtr);
}
