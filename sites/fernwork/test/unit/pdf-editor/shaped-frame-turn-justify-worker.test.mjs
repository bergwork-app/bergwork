import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, readSessionBindingAtLocator, putSessionResource, applySessionTransaction, saveDocument, prepareComplexFrameValidation, fidelityBaselineYieldChannel };`,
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

async function fixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([400, 300]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('repeat repeat source', { x: 50, y: 220, size: 16, font });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

// One shaped frame on a fresh session, written through the same command the editor sends.
async function shapedFrame(t, block) {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(), requestedSessionId: 'shaped-frame', warmFidelityBaseline: false } });
  const bytes = new Uint8Array(await readFile(new URL('../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf', import.meta.url)));
  const resourceId = createHash('sha256').update(bytes).digest('hex');
  const put = await api.putSessionResource(pdfium, session, { hash: resourceId, kind: 'font', format: 'ttf', bytes });
  const document = text => ({ version: 1, ...createRichTextDocument({ text,
    fontResources: [{ resourceId, kind: 'embedded', ...put.face }],
    defaultCharacterStyle: { resourceId, family: 'Noto Sans', weight: '400', style: 'normal', fontSize: 16, color: '#224466ff' },
    runs: [{ start: 0, end: text.length, style: {} }] }) });
  const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
    .find(object => object.typeName === 'text' && !object.nested);
  const write = (id, text, extra = {}) => api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision: session.revision,
    payload: { commands: [{ commandId: id, type: 'text-block.replace', targetId: source.stableId,
      payload: { pageIndex: 0, text, richTextDocument: document(text), textFrame: true, complexText: true,
        fontResourceHashes: [resourceId], fontFamilies: ['Noto Sans'], block, ...extra } }] },
  });
  const descriptor = () => api.readSessionBindingAtLocator(pdfium, session, session.bindings.get(source.stableId)).descriptor;
  t.after(() => { if (session.documentHandle) api.closeEngineSession(pdfium, session); });
  return { api, pdfium, session, source, write, descriptor };
}

test('retyping a shaped frame after turning it keeps the turn and the place', async t => {
  const block = { width: 180, height: 55, overflow: 'visible', align: 'left', verticalAlign: 'top', fontSize: 16 };
  const { api, pdfium, session, source, write, descriptor } = await shapedFrame(t, block);
  await write('first-text', 'turned frame');
  const upright = descriptor();
  assert.equal(upright.textFrame, true);

  // The turn only changes the Form's matrix; the session keeps the appearance of the last text edit.
  const angle = 30 * Math.PI / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const { a, b, c, d, e, f } = upright.matrix;
  const turnedMatrix = [a * cos - b * sin, a * sin + b * cos, c * cos - d * sin, c * sin + d * cos, e, f];
  await api.applySessionTransaction(pdfium, session, { transactionId: 'turn', revision: session.revision,
    payload: { commands: [{ commandId: 'turn', type: 'object.transform', targetId: source.stableId,
      payload: { pageIndex: 0, matrix: turnedMatrix, objectIndex: upright.objectIndex } }] } });
  const turned = descriptor();
  assert.ok(Math.abs(turned.matrix.b) > 0.3, `the frame turned: ${JSON.stringify(turned.matrix)}`);

  await write('second-text', 'turned frame again');
  const retyped = descriptor();
  assert.equal(retyped.text, 'turned frame again');
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
    assert.ok(Math.abs(retyped.matrix[key] - turned.matrix[key]) < 0.01,
      `${key} stays ${turned.matrix[key]}, got ${retyped.matrix[key]}`);
  }
});

test('a justified shaped frame fills its lines and stays a verified frame after a cold reopen', async t => {
  const text = 'wide words wrap into several lines here and the last one stays short';
  const block = { width: 150, height: 110, overflow: 'visible', align: 'justify', verticalAlign: 'top', fontSize: 16 };
  const { api, pdfium, session, write, descriptor } = await shapedFrame(t, block);
  await write('justified', text);
  assert.equal(descriptor().block.align, 'justify');
  const bytes = api.saveDocument(pdfium, session.documentHandle);
  const cold = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'shaped-cold', warmFidelityBaseline: false } });
  t.after(() => { if (cold.documentHandle) api.closeEngineSession(pdfium, cold); });
  await api.prepareComplexFrameValidation(pdfium, cold, 0);
  const frame = api.inspectSessionPage(pdfium, cold, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
  assert.ok(frame, JSON.stringify(cold.lastComplexFrameValidationFailure));
  assert.equal(frame.text, text);
  assert.equal(frame.block.align, 'justify');

  const rows = new Map();
  for (const child of frame.form.sampledChildren.filter(item => item.typeName === 'text' || item.renderMode != null)) {
    const key = Math.round(child.pageMatrix.f);
    const row = rows.get(key) || { left: Infinity, right: -Infinity };
    rows.set(key, { left: Math.min(row.left, child.pageBounds.left), right: Math.max(row.right, child.pageBounds.right) });
  }
  const spans = [...rows.entries()].sort(([top], [bottom]) => bottom - top).map(([, row]) => row.right - row.left);
  assert.ok(spans.length >= 3, `the text wraps: ${JSON.stringify(spans)}`);
  // Up to the side bearings of the first and last glyph.
  for (const span of spans.slice(0, -1)) assert.ok(Math.abs(span - 150) < 3, `a full line fills the frame: ${JSON.stringify(spans)}`);
  assert.ok(spans.at(-1) < 130, `the last line keeps its natural width: ${JSON.stringify(spans)}`);
});
