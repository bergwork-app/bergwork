import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// A line just written is read back from its page (refuseLostLetters): a change that lost letters on the way into the file was saved
// like any other, and nobody saw it before the file was opened again. It is taken back now, and the work goes on.

const root = new URL('../../../../../', import.meta.url);
const workerUrl = new URL('packages/pdf-editor/src/pdfium-worker.js', root);
const filename = fileURLToPath(workerUrl);
const names = ['init', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage', 'saveDocument', 'fidelityBaselineYieldChannel'];
const READ = "const read = handles.map(handle => readTextObject(pdfium, handle, textPageHandle)).join('');";
const source = await readFile(workerUrl, 'utf8');
assert.equal(source.split(READ).length, 2, 'the place where the written line is read');
const bundle = await build({ stdin: { contents: `${source.replace(READ, READ.replace(".join('')", ".join('').slice(0, globalThis.__testReadLetters ?? Infinity)"))}\nexport { ${names.join(', ')} };`,
  resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
const instance = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
const api = instance.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('packages/pdf-editor/pdfium/runtime/pdfium.wasm', root)) });
pdfium.PDFiumExt_Init();
test.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

test('a line that lost letters while it was written is taken back; the next change goes through', async t => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Rechnung für Mai', { x: 40, y: 220, size: 16, font });
  page.drawText('Zweite Zeile', { x: 40, y: 160, size: 16, font });
  const session = api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(await pdf.save({ useObjectStreams: false })), requestedSessionId: 'letters', warmFidelityBaseline: false } });
  t.after(() => { delete globalThis.__testReadLetters; api.closeEngineSession(pdfium, session); });
  const lines = () => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).textLines;
  let count = 0;
  const type = (from, text) => {
    const line = lines().find(item => item.text === from);
    count += 1;
    return api.applySessionTransaction(pdfium, session, { transactionId: `t${count}`, revision: session.revision, payload: { commands: [{ commandId: `c${count}`, type: 'text.replace', targetId: line.stableId,
      payload: { text, sourceText: from, semanticText: true, pageIndex: 0, fontOverride: false, allowNaturalWidth: true } }] } });
  };
  // A first change: the page is PDFium's own from here on, as in a document being worked on.
  await type('Zweite Zeile', 'Zweite Zeile, neu');
  globalThis.__testReadLetters = 5;
  await assert.rejects(type('Rechnung für Mai', 'Rechnung für Juni 2027'), error => error.details?.takenBack === true && /does not hold the letters/u.test(error.details.originalMessage));
  delete globalThis.__testReadLetters;
  assert.notEqual(session.tainted, true);
  assert.deepEqual(lines().map(line => line.text), ['Rechnung für Mai', 'Zweite Zeile, neu']);
  await type('Rechnung für Mai', 'Rechnung für Juni 2027 – 5 €');
  assert.deepEqual(lines().map(line => line.text), ['Rechnung für Juni 2027 – 5 €', 'Zweite Zeile, neu']);
  // A font that tells no letters at all is no loss.
  globalThis.__testReadLetters = 0;
  await type('Zweite Zeile, neu', 'Zweite Zeile');
});
