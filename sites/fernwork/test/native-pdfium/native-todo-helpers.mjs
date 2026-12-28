// Candidate gates for interne Notiz TODO-native-pdfium. The shipped runtime is the default;
// PDFIUM_CANDIDATE_RUNTIME can point at an isolated build before import.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { allocateBytes, loadRuntime, pdfLib, renderPage, saveAsCopy, sha256 } from '../../../../packages/pdf-editor/pdfium/tests/pdfium-acceptance-helpers.mjs';

const { PDFDocument, PDFName, PDFArray } = pdfLib;
const runtime = resolve(process.env.PDFIUM_CANDIDATE_RUNTIME || '../../packages/pdf-editor/pdfium/runtime');
const api = await loadRuntime(runtime, await readFile(resolve(runtime, 'pdfium.wasm')));
const name = value => PDFName.of(value);
async function fixture(content = '', resources = {}, pages = 1) {
  const pdf = await PDFDocument.create();
  const stream = pdf.context.register(pdf.context.flateStream(content));
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage([200, 200]);
    page.node.set(name('Resources'), pdf.context.obj(resources));
    page.node.set(name('Contents'), stream);
  }
  return pdf;
}
async function bytes(pdf) { return pdf.save({ useObjectStreams: false }); }
async function withDocument(data, run) {
  const pointer = allocateBytes(api, data);
  const document = api.FPDF_LoadMemDocument(pointer, data.length, '');
  assert.ok(document);
  try { return await run(document); }
  finally { api.FPDF_CloseDocument(document); api.pdfium.wasmExports.free(pointer); }
}
async function withPage(document, index, run) {
  const page = api.FPDF_LoadPage(document, index);
  assert.ok(page);
  try { return await run(page); } finally { api.FPDF_ClosePage(page); }
}


export { api, name, fixture, bytes, withDocument, withPage, pdfLib, renderPage, saveAsCopy, sha256, PDFDocument, PDFArray };
