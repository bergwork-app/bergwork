import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// PDF-A15 step 3: every object commit reports where it can have changed pixels (`dirtyRegions`, per page, the bounds
// of the touched objects before and after), so the shell repaints only the tiles under them. Objects the commit did
// not touch stay outside. A page turn and the first GenerateContent of a page report nothing (the page repaints whole:
// rewriting the original stream can move pixels anywhere on it).

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const pdfium = await instance.exports.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  return { api: instance.exports, pdfium };
}

async function fixture() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([500, 500]);
  page.drawText('Hallo Welt', { x: 40, y: 400, size: 18, font });
  page.drawRectangle({ x: 40, y: 40, width: 50, height: 30, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: 300, y: 250, width: 60, height: 40, color: rgb(0, 0, 1) });
  page.drawText('Weit weg', { x: 300, y: 100, size: 14, font });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

const contains = (outer, inner) => outer.left <= inner.left + 1e-3 && outer.bottom <= inner.bottom + 1e-3 &&
  outer.right >= inner.right - 1e-3 && outer.top >= inner.top - 1e-3;
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.bottom < b.top && b.bottom < a.top;
const covered = (regions, box) => regions.some(region => contains(region, box));

async function commit(api, pdfium, session, id, command) {
  return api.applySessionTransaction(pdfium, session, { transactionId: id, revision: session.revision,
    payload: { commands: [{ commandId: id, ...command }] } });
}

test('text, move and delete report the old and new bounds of their object and nothing else', async t => {
  const { api, pdfium } = await workerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(),
    requestedSessionId: 'dirty-regions', warmFidelityBaseline: false } });
  try {
    const objects = () => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
    const pageId = session.pageIds[0];
    const start = objects();
    const text = start.find(object => object.typeName === 'text' && object.text?.startsWith('Hallo'));
    const far = start.find(object => object.typeName === 'text' && object.text?.startsWith('Weit'));
    const [red, blue] = start.filter(object => object.typeName === 'path');

    const first = await commit(api, pdfium, session, 'first', { type: 'text.replace', targetId: text.stableId,
      payload: { text: 'Hallo Welt und' } });
    assert.equal(first.dirtyRegions?.[pageId], undefined, 'the first rewrite of the page repaints it whole');
    const before = objects().find(object => object.typeName === 'text' && object.text?.startsWith('Hallo'));
    const typed = await commit(api, pdfium, session, 'type', { type: 'text.replace', targetId: before.stableId,
      payload: { text: 'Hallo Welt und Nord' } });
    const typedRegions = typed.dirtyRegions?.[pageId];
    assert.ok(Array.isArray(typedRegions) && typedRegions.length, JSON.stringify(typed.dirtyRegions));
    assert.ok(covered(typedRegions, before.bounds), 'the old line');
    const longer = objects().find(object => object.typeName === 'text' && object.text?.startsWith('Hallo Welt und Nord'));
    assert.ok(covered(typedRegions, longer.bounds), 'the new, longer line');
    for (const other of [far, red, blue]) {
      assert.ok(!typedRegions.some(region => overlaps(region, other.bounds)), `untouched ${other.typeName}`);
    }

    const moved = await commit(api, pdfium, session, 'move', { type: 'object.transform', targetId: blue.stableId,
      payload: { matrix: [blue.matrix.a, blue.matrix.b, blue.matrix.c, blue.matrix.d, blue.matrix.e + 20, blue.matrix.f - 10] } });
    const movedRegions = moved.dirtyRegions?.[pageId];
    assert.ok(covered(movedRegions, blue.bounds), 'where the rectangle was');
    assert.ok(covered(movedRegions, { left: blue.bounds.left + 20, bottom: blue.bounds.bottom - 10,
      right: blue.bounds.right + 20, top: blue.bounds.top - 10 }), 'where it is now');
    assert.ok(!movedRegions.some(region => overlaps(region, far.bounds)));

    const deleted = await commit(api, pdfium, session, 'delete', { type: 'object.delete', targetId: red.stableId,
      payload: {} });
    const deletedRegions = deleted.dirtyRegions?.[pageId];
    assert.ok(covered(deletedRegions, red.bounds), JSON.stringify(deleted.dirtyRegions));
    assert.ok(!deletedRegions.some(region => overlaps(region, far.bounds)));

    const turned = await commit(api, pdfium, session, 'turn', { type: 'page.rotate', targetId: pageId,
      payload: { pageIndex: 0, rotation: 1 } });
    assert.equal(turned.dirtyRegions?.[pageId], undefined, 'a page turn repaints the whole page');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
