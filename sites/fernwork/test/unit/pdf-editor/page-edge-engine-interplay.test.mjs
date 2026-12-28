import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  PDFDocument, StandardFonts, clip, endPath, lineTo, moveTo, closePath, popGraphicsState,
  pushGraphicsState, rgb,
} from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import {
  PDF_ENGINE_PROTOCOL_VERSION,
  EngineRequestType,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

// An object hanging over the page must read the same from every part of the
// engine: the partial writer, the level 1 snapshot, a helper's session on those
// bytes, and the sprite that drags it back with all its ink.

async function engine(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  t.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const request = async (session, type, payload) => (await api.executeEngineSessionRequest(pdfium, {
    protocolVersion: PDF_ENGINE_PROTOCOL_VERSION, requestId: `${type}-${Math.random()}`, type,
    sessionId: session.id, revision: session.revision, transactionId: null, payload,
  })).response;
  const open = (bytes, id) => api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: id, warmFidelityBaseline: false } });
  const objects = session => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
  const move = (session, object, dx, dy, id) => api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision: session.revision,
    payload: { commands: [{ commandId: id, type: 'object.transform', targetId: object.stableId,
      payload: { matrix: [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d, object.matrix.e + dx, object.matrix.f + dy] } }] } });
  const pagePixels = async (session, jobId) => {
    const response = await request(session, EngineRequestType.RENDER, { pageIndex: 0, scale: 2,
      tile: { x: 0, y: 0, width: 400, height: 400 }, rotation: 0, byteOrder: 'RGBA', annotationMode: 'document',
      hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [], jobId });
    assert.equal(response.ok, true, response.error?.message);
    return Buffer.from(response.result.pixels);
  };
  const sprite = async (session, object, jobId) => {
    const response = await request(session, EngineRequestType.RENDER_DRAG_COMPOSITION, { pageIndex: 0,
      pageEpoch: session.pageEpochs.get(0) || 0, scale: 2, rotation: 0, jobId, targetKind: 'object',
      stableId: object.stableId, crop: { x: 0, y: 0, width: 400, height: 400 } });
    assert.equal(response.ok, true, response.error?.message);
    return response.result;
  };
  const snapshot = async session => (await request(session, EngineRequestType.RECOVERY_SNAPSHOT, {})).result.bytes;
  return { api, pdfium, open, objects, move, pagePixels, sprite, snapshot };
}

async function pdfBytes(paint) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([400, 400]);
  page.drawRectangle({ x: 30, y: 30, width: 340, height: 20, color: rgb(0.9, 0.9, 0.5) });
  paint(page, font);
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

const whole = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1.5,
  `${label}: ${actual} instead of ${expected}`);

test('a shape over the edge reads the same from writer, snapshot, helper and sprite', async t => {
  const { api, pdfium, open, objects, move, pagePixels, sprite, snapshot } = await engine(t);
  const bytes = await pdfBytes(page => page.drawRectangle({ x: 300, y: 200, width: 50, height: 30, color: rgb(1, 0, 0) }));
  const primary = open(bytes, 'edge-shape');
  const pristine = await pagePixels(primary, 'pristine');
  let helper = null;
  try {
    const shape = objects(primary).at(-1);
    const moved = await move(primary, shape, 80, 0, 'over-edge');
    assert.equal(moved.diagnostics.timing.transformOnlyPagesWritten, 1, 'a shape without a clip may use the writer');
    const hanging = objects(primary).at(-1);
    whole(hanging.bounds.right, 430, 'object bounds stay past the page');

    const committed = await snapshot(primary);
    helper = open(committed, 'edge-shape-helper');
    const liveTile = await pagePixels(primary, 'live');
    assert.notEqual(Buffer.compare(liveTile, pristine), 0, 'the tile covers the part that moved');
    assert.equal(Buffer.compare(liveTile, await pagePixels(helper, 'copy')), 0,
      'a helper tile equals the primary on the page');

    const live = await sprite(primary, hanging, 'sprite-live');
    assert.equal(live.previewKind, 'raster', live.reason);
    whole(live.inkBounds.width, 50, 'the sprite holds the whole shape');
    assert.ok(live.spriteWidth > live.width * 0.1 && live.spriteBounds.x + live.spriteBounds.width > 400);
    const reopened = await sprite(helper, objects(helper).at(-1), 'sprite-reopened');
    assert.equal(Buffer.compare(Buffer.from(live.spritePixels), Buffer.from(reopened.spritePixels)), 0,
      'the sprite is the same after the writer and after reopening its bytes');

    const back = await move(primary, hanging, -80, 0, 'back-on-page');
    assert.equal(back.diagnostics.timing.transformOnlyPagesWritten, 1, 'the way back replaces the wrapper');
    assert.equal(Buffer.compare(await pagePixels(primary, 'restored'), pristine), 0, 'back on the page it paints as before');
  } finally {
    api.closeEngineSession(pdfium, primary);
    if (helper) api.closeEngineSession(pdfium, helper);
  }
});

test('a shape clipped to the page keeps all its ink when it leaves the page', async t => {
  const { api, pdfium, open, objects, move, pagePixels, sprite, snapshot } = await engine(t);
  const bytes = await pdfBytes(page => {
    page.pushOperators(pushGraphicsState(), moveTo(0, 0), lineTo(400, 0), lineTo(400, 400), lineTo(0, 400), closePath(), clip(), endPath());
    page.drawRectangle({ x: 300, y: 200, width: 50, height: 30, color: rgb(1, 0, 0) });
    page.pushOperators(popGraphicsState());
  });
  const primary = open(bytes, 'edge-clipped');
  let helper = null;
  try {
    const shape = objects(primary).at(-1);
    const moved = await move(primary, shape, 80, 0, 'clipped-over-edge');
    assert.equal(moved.diagnostics.timing.transformOnlyPagesWritten, 0, 'the writer cannot move a clip set earlier in the stream');
    const hanging = objects(primary).at(-1);
    whole(hanging.bounds.right, 430, 'object bounds stay past the page');
    const live = await sprite(primary, hanging, 'clipped-live');
    assert.equal(live.previewKind, 'raster', live.reason);
    whole(live.inkBounds.width, 50, 'no ink is lost to the page clip');

    helper = open(await snapshot(primary), 'edge-clipped-helper');
    assert.equal(Buffer.compare(await pagePixels(primary, 'clipped-tile'), await pagePixels(helper, 'clipped-copy')), 0);
    const reopened = await sprite(helper, objects(helper).at(-1), 'clipped-reopened');
    whole(reopened.inkBounds.width, 50, 'and none after reopening');
  } finally {
    api.closeEngineSession(pdfium, primary);
    if (helper) api.closeEngineSession(pdfium, helper);
  }
});

test('a text line over the edge keeps its glyphs through snapshot, helper and sprite', async t => {
  const { api, pdfium, open, objects, move, pagePixels, sprite, snapshot } = await engine(t);
  const bytes = await pdfBytes((page, font) => page.drawText('A line for the edge', { x: 200, y: 200, size: 20, font }));
  const primary = open(bytes, 'edge-text');
  let helper = null;
  try {
    const line = objects(primary).find(object => object.typeName === 'text');
    const width = line.bounds.right - line.bounds.left;
    const moved = await move(primary, line, 120, 0, 'text-over-edge');
    assert.equal(moved.diagnostics.timing.transformOnlyPagesWritten, 0, 'text stays with the canonical writer');
    const hanging = objects(primary).find(object => object.typeName === 'text');
    assert.ok(hanging.bounds.right > 400);

    const live = await sprite(primary, hanging, 'text-live');
    assert.equal(live.previewKind, 'raster', live.reason);
    assert.ok(live.inkBounds.x + live.inkBounds.width > 400, 'the sprite reaches past the page');
    assert.ok(live.inkBounds.width > width - 3, 'and holds the whole line');

    helper = open(await snapshot(primary), 'edge-text-helper');
    assert.equal(Buffer.compare(await pagePixels(primary, 'text-tile'), await pagePixels(helper, 'text-copy')), 0);
    const reopened = await sprite(helper, objects(helper).find(object => object.typeName === 'text'), 'text-reopened');
    assert.equal(Buffer.compare(Buffer.from(live.spritePixels), Buffer.from(reopened.spritePixels)), 0,
      'the glyph sprite survives the level 1 snapshot');
  } finally {
    api.closeEngineSession(pdfium, primary);
    if (helper) api.closeEngineSession(pdfium, helper);
  }
});
