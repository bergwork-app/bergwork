// Undo of an edit to another program's measurement or shape restores that program's /AP, not Fernwork's (pdf note
// undo-foreign-annotation-appearance). The editor reads the /AP /N as a one-page fragment before the rewrite
// (readAnnotations `appearanceOf`), holds it as a resource, and the inverse command imports it again with its /Matrix.
// Checked on the real worker: the page renders pixel-identical to the original after the Undo, in the live session
// and after save and reopen; Redo shows Fernwork's picture again.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { measurementWrite, shapeWrite, withRestoredAppearance } from
  '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { readMeasureData } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { readPageMarkup } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';
import { createForeignMeasureFixture, FOREIGN_LINE_MARK, FOREIGN_PLAN, FOREIGN_POLYGON_MARK } from
  '../../helpers/create-foreign-measure-fixture.mjs';

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, readSessionAnnotations, putSessionResource, fidelityBaselineYieldChannel };`,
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

// The whole page at 1 px/pt as RGBA: equal arrays mean the same picture.
function pagePixels(pdfium, documentHandle) {
  const width = Math.ceil(FOREIGN_PLAN.width), height = Math.ceil(FOREIGN_PLAN.height);
  const page = pdfium.FPDF_LoadPage(documentHandle, 0);
  const bitmap = pdfium.FPDFBitmap_Create(width, height, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 1);
    const stride = pdfium.FPDFBitmap_GetStride(bitmap);
    const ptr = pdfium.FPDFBitmap_GetBuffer(bitmap);
    return Buffer.from(pdfium.pdfium.HEAPU8.slice(ptr, ptr + stride * height));
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
  }
}

const differingPixels = (left, right) => {
  let count = 0;
  for (let index = 0; index < left.length; index += 4) {
    if (left[index] !== right[index] || left[index + 1] !== right[index + 1] || left[index + 2] !== right[index + 2]) count += 1;
  }
  return count;
};

async function appearanceContent(bytes, objectNumber) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const annotation = document.context.lookup(PDFLib.PDFRef.of(objectNumber));
  const appearance = annotation.lookup(PDFLib.PDFName.of('AP'), PDFLib.PDFDict);
  const normal = document.context.lookup(appearance.get(PDFLib.PDFName.of('N')));
  // A re-imported fragment wraps the original content in Form XObjects (two levels): collect nested forms too.
  const contents = [];
  const collect = (stream, depth) => {
    contents.push(Buffer.from(PDFLib.decodePDFRawStream(stream).decode()).toString('latin1'));
    if (depth >= 4) return;
    const xobjects = stream.dict.lookupMaybe(PDFLib.PDFName.of('Resources'), PDFLib.PDFDict)
      ?.lookupMaybe(PDFLib.PDFName.of('XObject'), PDFLib.PDFDict);
    for (const key of xobjects?.keys() || []) {
      const form = xobjects.lookup(key);
      if (form instanceof PDFLib.PDFRawStream) collect(form, depth + 1);
    }
  };
  collect(normal, 0);
  return contents.join('\n');
}

function command(id, targetId, payload) {
  return Object.freeze({ commandId: id, type: 'annotation.set', targetId, payload: Object.freeze(payload) });
}

test('Undo of a rewrite of another program\'s measurement and polygon restores their own appearance', async t => {
  const runtime = await workerRuntime(t);
  const pdfium = await runtime.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const bytes = await createForeignMeasureFixture();
  const [measurement] = (await readMeasureData(PDFLib, bytes)).pages[0].items;
  const [polygon] = (await readPageMarkup(PDFLib, bytes)).markups;
  assert.equal(measurement.kind, 'distance');
  assert.equal(measurement.own, false);
  assert.equal(polygon.kind, 'polygon');
  assert.equal(polygon.own, false);

  const session = runtime.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: 'foreign-ap-undo', warmFidelityBaseline: false } });
  try {
    const original = pagePixels(pdfium, session.documentHandle);
    // What the measure layer does before it rewrites a foreign item: read its picture and hold it as a resource.
    const read = await runtime.readSessionAnnotations(pdfium, session,
      { pageIndexes: [0], appearanceOf: [measurement.objectNumber, polygon.objectNumber] });
    const restores = [];
    for (const objectNumber of [measurement.objectNumber, polygon.objectNumber]) {
      const record = read.pages[0].annotations.find(entry => entry.objectNumber === objectNumber);
      assert.ok(record?.appearance?.bytes?.byteLength > 0, `object ${objectNumber} has its appearance fragment`);
      const hash = createHash('sha256').update(record.appearance.bytes).digest('hex');
      await runtime.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes: record.appearance.bytes, bindings: [] });
      restores.push({ resourceHash: hash, matrix: record.appearance.matrix || null, rect: record.rect });
    }
    const unrequested = read.pages[0].annotations.filter(entry => ![measurement.objectNumber, polygon.objectNumber].includes(entry.objectNumber));
    assert.ok(unrequested.every(entry => !entry.appearance), 'only requested objects carry a fragment');

    const style = { color: measurement.color, width: measurement.width, fontSize: 10 };
    const moved = measurement.points.map(point => ({ x: point.x + 30, y: point.y - 40 }));
    const write = measurementWrite({ kind: 'distance', points: moved, scale: measurement.scale, style, locale: 'de-DE', existing: measurement });
    const previous = measurementWrite({ kind: 'distance', points: measurement.points, scale: measurement.scale, style, locale: 'de-DE', existing: measurement });
    const shapeStyle = { color: polygon.color, width: polygon.width };
    const corners = polygon.points.map((point, index) => (index === 2 ? { x: point.x + 40, y: point.y + 30 } : point));
    const shape = shapeWrite({ kind: 'polygon', points: corners, style: shapeStyle, existing: polygon });
    const shapeBefore = shapeWrite({ kind: 'polygon', points: polygon.points, style: shapeStyle, existing: polygon });
    const lineLocator = { pageIndex: 0, annotationObjectNumber: measurement.objectNumber };
    const polygonLocator = { pageIndex: 0, annotationObjectNumber: polygon.objectNumber };
    const forward = [
      command('edit-line', 'foreign-line', { ...lineLocator, ...write.payload }),
      command('edit-polygon', 'foreign-polygon', { ...polygonLocator, ...shape.payload }),
    ];
    const inverse = [
      command('undo-line', 'foreign-line', { ...lineLocator, ...withRestoredAppearance(previous.payload, restores[0]) }),
      command('undo-polygon', 'foreign-polygon', { ...polygonLocator, ...withRestoredAppearance(shapeBefore.payload, restores[1]) }),
    ];
    assert.equal(inverse[0].payload.appearance, undefined, 'the Undo carries no Fernwork appearance');
    const apply = (id, commands) => runtime.applySessionTransaction(pdfium, session,
      { transactionId: id, revision: session.revision, payload: { commands } });

    await apply('edit', forward);
    const edited = pagePixels(pdfium, session.documentHandle);
    assert.ok(differingPixels(original, edited) > 500, 'the edit draws Fernwork\'s picture at the new place');

    await apply('undo', inverse);
    assert.equal(differingPixels(original, pagePixels(pdfium, session.documentHandle)), 0,
      'after Undo the page looks exactly as the other program drew it');
    const saved = runtime.saveDocument(pdfium, session.documentHandle);
    assert.match(await appearanceContent(saved, measurement.objectNumber), new RegExp(FOREIGN_LINE_MARK.replace(/[[\]]/g, '\\$&')));
    assert.match(await appearanceContent(saved, polygon.objectNumber), new RegExp(FOREIGN_POLYGON_MARK));
    const reopened = runtime.openEngineSession(pdfium, { payload: { bytes: saved, requestedSessionId: 'foreign-ap-reopen', warmFidelityBaseline: false } });
    try {
      assert.equal(differingPixels(original, pagePixels(pdfium, reopened.documentHandle)), 0,
        'the saved file shows the other program\'s picture unchanged');
    } finally { runtime.closeEngineSession(pdfium, reopened); }
    const [savedMeasurement] = (await readMeasureData(PDFLib, saved)).pages[0].items;
    // The original points (the /L writer stores 32-bit floats: 291.732 comes back as 291.73199).
    savedMeasurement.points.forEach((point, index) => {
      assert.ok(Math.abs(point.x - measurement.points[index].x) < 0.001 && Math.abs(point.y - measurement.points[index].y) < 0.001,
        `point ${index} is the original one`);
    });

    await apply('redo', forward.map(entry => command(`${entry.commandId}-redo`, entry.targetId, entry.payload)));
    assert.equal(differingPixels(edited, pagePixels(pdfium, session.documentHandle)), 0, 'Redo shows Fernwork\'s picture again');
    const redone = runtime.saveDocument(pdfium, session.documentHandle);
    // Fernwork keeps the colour (/C) but draws no dashes: the other program's drawing is gone again.
    assert.ok(!(await appearanceContent(redone, measurement.objectNumber)).includes(FOREIGN_LINE_MARK));
  } finally { runtime.closeEngineSession(pdfium, session); }
});

test('an own measurement keeps its Undo payload as it is', () => {
  const payload = { subtypeName: 'line', appearance: { rect: [0, 0, 1, 1], content: '', resources: '<<>>' } };
  assert.equal(withRestoredAppearance(payload, null), payload);
  assert.deepEqual(withRestoredAppearance(payload, { resourceHash: 'a'.repeat(64), matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }),
    { subtypeName: 'line', resourceHash: 'a'.repeat(64), appearanceMatrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } });
  assert.deepEqual(withRestoredAppearance({ ...payload, bounds: { left: 0, bottom: 0, right: 9, top: 9 } },
    { resourceHash: 'b'.repeat(64), rect: [140, 280, 302, 330] }).bounds,
  { left: 140, bottom: 280, right: 302, top: 330 }, 'the other program\'s /Rect comes back with its picture');
});
