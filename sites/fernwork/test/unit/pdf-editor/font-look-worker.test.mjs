// readFontLook says serif, fixed pitch and slant from the letters of an embedded font; classifySourceFont takes that before the
// name. The faces are the shipped ones, embedded under a name that says nothing. The feet of Source Serif Bold are contours of
// their own that overlap the stems.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { classifySourceFont } from '../../../../../packages/pdf-editor/src/pdf-editor/text/standard-font-fallback.js';

const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const file = url.pathname;
const bundle = await build({ stdin: { contents: `${await readFile(url, 'utf8')}\nexport { init, openEngineSession, closeEngineSession, readFontLook, mallocBytes, fidelityBaselineYieldChannel };`,
  resolveDir: path.dirname(file), sourcefile: file }, bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
  define: { 'import.meta.url': JSON.stringify(url.href) }, logLevel: 'error' });
const module = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, file, path.dirname(file));
const api = module.exports;
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
pdfium.PDFiumExt_Init();

/** The look of a shipped face embedded in a document, or of Times-Roman, which is not embedded. */
async function look(face) {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 100]).drawText('Hiltmwart', { x: 20, y: 40, size: 24, font: await pdf.embedFont(StandardFonts.TimesRoman) });
  const session = api.openEngineSession(pdfium, { payload: { bytes: await pdf.save(), requestedSessionId: String(face), warmFidelityBaseline: false } });
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  try {
    if (!face) return api.readFontLook(pdfium, pdfium.FPDFTextObj_GetFont(pdfium.FPDFPage_GetObject(page, 0)));
    const bytes = await readFile(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${face}.ttf`, import.meta.url));
    const data = api.mallocBytes(pdfium, new Uint8Array(bytes));
    const font = pdfium.FPDFText_LoadFont(session.documentHandle, data.ptr, data.byteLength, 2, true);
    assert.ok(font, face);
    return api.readFontLook(pdfium, font);
  } finally { pdfium.FPDF_ClosePage(page); api.closeEngineSession(pdfium, session); }
}

for (const [face, family, serif] of [['LiberationSerif-Regular', 'times', true], ['LiberationSerif-Bold', 'times', true],
  ['SourceSerif4-Bold', 'times', true], ['LiberationSans-Regular', 'helvetica', false], ['LiberationSans-Bold', 'helvetica', false], ['LiberationMono-Regular', 'courier', undefined]]) {
  test(`${face} is known by its letters`, async () => {
    const traits = await look(face);
    if (serif !== undefined) assert.equal(traits.measured.serif, serif);
    assert.equal(classifySourceFont('F1', traits).family, family, JSON.stringify(traits));
  });
}
test('an italic serif face has no feet: nothing is measured, the name decides', async () => {
  const traits = await look('LiberationSerif-Italic');
  assert.notEqual(traits.measured.serif, false, JSON.stringify(traits));
  assert.equal(classifySourceFont('TimesNewRomanPS-ItalicMT', traits).family, 'times');
});
test('a font that is not embedded is not measured: its letters are those of a substitute', async () => {
  assert.deepEqual((await look(null)).measured, {});
});
