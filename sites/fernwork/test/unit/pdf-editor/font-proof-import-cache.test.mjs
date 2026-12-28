import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// w16-leadin: the font proof of a text commit keeps each font's import (an anchor holds the imported font, a proof
// page comes and goes per proof). Its verdicts must be the uncached ones, and nothing may pile up.

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'openEngineSession', 'closeEngineSession', 'inspectSessionPage',
    'probeImportedStandardTextFrameFont', 'textEditPreviewSessionView', 'fidelityBaselineYieldChannel'];
  const bundle = await build({ stdin: { contents: `${source}\nexport { ${exported.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  t.after(() => {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  });
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

test('a kept font import proves exactly what a fresh import proves, for the session and a preview view', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 200]);
  page.drawText('788.70', { x: 40, y: 120, size: 10, font: helvetica });
  page.drawText('CAD plan Nord', { x: 40, y: 60, size: 14, font: helvetica });
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: new Uint8Array(await pdf.save({ useObjectStreams: false })), requestedSessionId: 'font-proof-cache', warmFidelityBaseline: false,
  } });
  const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  try {
    const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && String(object.text).startsWith('788'));
    const match = { objectHandle: pdfium.FPDFPage_GetObject(pageHandle, target.objectIndex), objectIndex: target.objectIndex,
      text: target.text };
    const texts = ['788.70 N', 'Nord\nSüd', '€ ÄÖÜ', '788.70 ✓', 'x', '788.70 N2'];
    const prove = (view, text, options = {}) => {
      const missingGlyphSink = [];
      const ok = api.probeImportedStandardTextFrameFont(pdfium, view, 0, match,
        { lines: text.split('\n').map(line => ({ text: line })) }, 10, { missingGlyphSink, ...options });
      return [ok, missingGlyphSink.join('')];
    };
    const fresh = texts.map(text => {
      const verdict = prove(session, text);
      for (const entry of session.fontProofImports?.values() || []) {
        pdfium.FPDFPageObj_Destroy(entry.anchor);
        pdfium.FPDF_CloseDocument(entry.documentHandle);
      }
      session.fontProofImports = null;
      return verdict;
    });
    assert.ok(fresh.some(([ok]) => ok) && fresh.some(([ok]) => !ok), JSON.stringify(fresh));
    assert.deepEqual(texts.map(text => prove(session, text)), fresh, 'the kept import proves the same');
    assert.equal(session.fontProofImports.size, 1, 'one import for the one font');
    const [entry] = session.fontProofImports.values();
    assert.equal(pdfium.FPDF_GetPageCount(entry.documentHandle), 0, 'every proof page is deleted again');
    assert.equal(entry.proofs, texts.length);

    // A preview's view of the session (its own document handle and copied tables) uses the session's imports.
    const view = api.textEditPreviewSessionView(session, session.documentHandle);
    assert.deepEqual(texts.map(text => prove(view, text)), fresh);
    assert.equal(Object.hasOwn(view, 'fontProofImports'), false);
    assert.equal(session.fontProofImports.size, 1);

    // Per-character verdicts are kept for the same size and reference text and agree with a fresh proof.
    const characters = ['7', 'N', '€', '✓'];
    const first = [];
    api.probeImportedStandardTextFrameFont(pdfium, session, 0, match, { lines: characters.map(text => ({ text })) }, 10,
      { lineVerdicts: first });
    const again = [];
    api.probeImportedStandardTextFrameFont(pdfium, session, 0, match, { lines: characters.map(text => ({ text })) }, 10,
      { lineVerdicts: again });
    assert.deepEqual(again, first);
    assert.deepEqual(first.map(verdict => verdict.ok), characters.map(character => prove(session, character)[0]));
  } finally {
    pdfium.FPDF_ClosePage(pageHandle);
    api.closeEngineSession(pdfium, session);
  }
  assert.equal(session.fontProofImports, null, 'closing the session releases the imports');
});
