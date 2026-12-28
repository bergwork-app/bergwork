import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Inbox 2026-11-11 (w10-t8): the stroke width typed as the first edit of a document paused editing ("the recovery
// state could not be updated"). PDFium kept the path's old painted bounds after FPDFPageObj_SetStrokeWidth, so the
// binding refreshed after GenerateContent did not match the next inspection, which parses the written stream (where a
// rectangle came back as `re`, with its segments in another order, until path-rectangle-operator-exact). Every path
// style edit, as the first write of its page and again after it, must leave the Stable ID inspectable: the shell
// finalizes its UI transition from it.

async function worker(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,fidelityBaselineYieldChannel};`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename),
  );
  t.after(() => { module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}

async function buildingPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([842, 595]);
  // pdf-lib writes the rectangle as m/l/l/l/h (left edge first); PDFium's writer keeps it so.
  page.drawRectangle({ x: 300, y: 180, width: 220, height: 140, borderColor: rgb(0.8, 0.1, 0.1), borderWidth: 2, color: rgb(1, 0.85, 0.85) });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const STEPS = {
  'stroke width': [{ strokeWidth: 7 }, { strokeWidth: 12.5 }, { strokeWidth: 0.5 }],
  'stroke off and on': [{ strokeEnabled: false }, { strokeEnabled: true }],
  'fill off': [{ fillEnabled: false }, { strokeWidth: 4 }],
  'stroke colour': [{ strokeColor: [0, 0, 255, 255] }, { strokeWidth: 3 }],
  'fill colour': [{ fillColor: [0, 128, 0, 255] }, { strokeWidth: 3 }],
};

for (const [name, steps] of Object.entries(STEPS)) {
  test(`path ${name} as the first edit keeps its Stable ID inspectable after every commit`, async t => {
    const api = await worker(t);
    const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
    pdfium.PDFiumExt_Init();
    const session = api.openEngineSession(pdfium, { payload: { bytes: await buildingPdf(), pageIds: ['p0'], requestedSessionId: `path-${name}`, warmFidelityBaseline: false } });
    try {
      const path = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'path');
      for (const [index, payload] of steps.entries()) {
        const result = await api.applySessionTransaction(pdfium, session, { transactionId: `${name}-${index}`, revision: session.revision,
          payload: { commands: [{ commandId: `${name}-${index}`, type: 'object.set-properties', targetId: path.stableId,
            payload: { semanticSourceId: 'building', ...payload } }] } });
        const effect = result.effects.find(item => item.stableId === path.stableId);
        assert.equal(effect?.afterBindingError, undefined, `${JSON.stringify(payload)}: ${effect?.afterBindingError?.message}`);
        const descriptor = effect.afterBinding.descriptor;
        if (Number.isFinite(payload.strokeWidth)) assert.equal(descriptor.strokeWidth, payload.strokeWidth);
        // The confirmed bounds are those of the written page, as the next inspection reads them.
        const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.stableId === path.stableId);
        assert.ok(inspected, `${JSON.stringify(payload)}: the path is still bound after the next inspection`);
        assert.deepEqual(descriptor.bounds, inspected.bounds, `${JSON.stringify(payload)}: bounds of the commit and of the next inspection`);
      }
    } finally {
      api.closeEngineSession(pdfium, session);
    }
  });
}
