import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadCandidateRuntime } from '../../native-pdfium/pdfium-runtime-loader.mjs';

// A subset font without a space glyph separates words by TJ offsets only (XeTeX, test/fixtures/text-edit). PDFium took
// a gap of 0.113 em before a wide letter for kerning: "Beratung für Bad" read "Beratung fürBad", and that is what the
// text editor showed (patch word-gap-without-space-glyph).
test('words separated by a narrow offset are read with their spaces, whatever letter follows', async () => {
  const root = process.env.FERNWORK_PDFIUM_CANDIDATE || fileURLToPath(new URL('../../../../../packages/pdf-editor/pdfium/runtime', import.meta.url));
  const pdfium = await (await loadCandidateRuntime(root)).init({ wasmBinary: await readFile(`${root}/pdfium.wasm`) });
  pdfium.PDFiumExt_Init?.();
  const native = pdfium.pdfium;
  const bytes = await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url));
  const data = native.wasmExports.malloc(bytes.length);
  native.HEAPU8.set(bytes, data);
  const document = pdfium.FPDF_LoadMemDocument(data, bytes.length, '');
  const page = pdfium.FPDF_LoadPage(document, 0);
  const text = pdfium.FPDFText_LoadPage(page);
  try {
    let read = '';
    for (let index = 0; index < pdfium.FPDFText_CountChars(text); index += 1) read += String.fromCodePoint(pdfium.FPDFText_GetUnicode(text, index));
    assert.match(read, /Beratung für Bad/u);
    assert.match(read, /und Küchen in Oberfran/u);
  } finally {
    pdfium.FPDFText_ClosePage(text);
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(document);
    native.wasmExports.free(data);
  }
});
