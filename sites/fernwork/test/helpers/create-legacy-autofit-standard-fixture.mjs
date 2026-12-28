import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const output = process.argv[2];
if (!output) throw new Error('Pass output PDF path.');
const url = new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const filename = fileURLToPath(url);
const source = await readFile(url, 'utf8');
const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
const module = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename));
const api = module.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
pdfium.PDFiumExt_Init();
const document = await PDFDocument.create();
document.addPage([612, 792]).drawText('LEGACY STANDARD', { x: 72, y: 640, size: 24, font: await document.embedFont(StandardFonts.Helvetica) });
const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(await document.save({ useObjectStreams: false })), requestedSessionId: 'legacy-standard-fixture', warmFidelityBaseline: false } });
try {
  const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
  const text = 'LEGACY STANDARD\nSECOND LINE';
  await api.applySessionTransaction(pdfium, session, { transactionId: 'legacy-standard', revision: 0, payload: { commands: [{ commandId: 'legacy-standard', type: 'text-block.replace', targetId: target.stableId, payload: { pageIndex: 0, sourceText: target.text, text, sourceFontName: 'Helvetica', fontSize: 24, block: { width: 220, height: 24, fontSize: 24, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'shrink' } } }] } });
  await writeFile(output, api.saveDocument(pdfium, session.documentHandle));
} finally {
  api.closeEngineSession(pdfium, session);
  api.fidelityBaselineYieldChannel?.port1.close();
  api.fidelityBaselineYieldChannel?.port2.close();
}
