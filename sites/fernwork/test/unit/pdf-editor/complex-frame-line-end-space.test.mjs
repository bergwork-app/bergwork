import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

// Inbox 2026-11-12 (w11-style): Bold on the CAD label "788.70" of CAD plan paused editing. The style turns the
// source run into a shaped text frame; its semantic line ended in a space ("788.70 "). Without a block width the
// writer shaped the line without layout and wrote a glyph for that space, but it persists a block width, and the cold
// verifier lays the text out in it, which drops the space at the line end: "mapped-text-mismatch", the frame was not
// approved and the edited line lost its Stable ID. Writer and verifier must agree for every whitespace placement.

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, putSessionResource, applySessionTransaction, saveDocument, prepareComplexFrameValidation, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return instance.exports;
}

async function labelPdf() {
  const document = await PDFDocument.create();
  const page = document.addPage([400, 300]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('788.70', { x: 150, y: 120, size: 16, font, rotate: { type: 'degrees', angle: -60 } });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

for (const text of ['788.70 ', '788.70  ', ' 788.70 ', 'x ', '788.70']) {
  test(`a source run restyled as a shaped frame with the text ${JSON.stringify(text)} stays bound and reopens as a frame`, async t => {
    const api = await runtime(t);
    await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href));
    const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
    pdfium.PDFiumExt_Init();
    let session = api.openEngineSession(pdfium, { payload: { bytes: await labelPdf(), requestedSessionId: 'line-end-space', warmFidelityBaseline: false } });
    try {
      const fontBytes = new Uint8Array(await readFile(new URL('../../../../../packages/pdf-editor/assets/fallback-fonts/latin/NotoSans-Regular.ttf', import.meta.url)));
      const hash = sha256(fontBytes);
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes: fontBytes });
      session.defaultFontResourceHashes = Object.freeze([hash]);
      const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
      const result = await api.applySessionTransaction(pdfium, session, { transactionId: 'restyle', revision: 0,
        payload: { commands: [{ commandId: 'restyle', type: 'text.replace', targetId: source.stableId,
          payload: { text, fontResourceHash: hash, fontResourceHashes: [hash], fontOverride: true, semanticSourceId: 'label' } }] } });
      const effect = result.effects.find(item => item.stableId === source.stableId);
      assert.match(String(effect?.fontPolicy), /^harfbuzz-/u, 'the edit wrote a shaped text frame');
      assert.equal(effect?.afterBindingError, undefined, JSON.stringify(session.lastComplexFrameValidationFailure));
      assert.equal(effect.afterBinding.descriptor.textFrame, true);
      assert.equal(effect.afterBinding.descriptor.text, text, 'the semantic text keeps its spaces');
      const bytes = api.saveDocument(pdfium, session.documentHandle);
      api.closeEngineSession(pdfium, session);
      session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'line-end-space-cold', warmFidelityBaseline: false } });
      await api.prepareComplexFrameValidation(pdfium, session, 0);
      const cold = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
      assert.ok(cold, `the reopened frame passes the cold verifier: ${JSON.stringify(session.lastComplexFrameValidationFailure)}`);
      assert.equal(cold.text, text);
    } finally {
      if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    }
  });
}
