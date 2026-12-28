import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Regressions for the corpus-suite findings on text, rendering, the content
// regeneration gate and inspection performance (interne Notiz
// 2026-10-25-corpus-text.md). They run the real worker against the real
// PDFium WebAssembly runtime.

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'openEngineSession', 'closeEngineSession', 'executeEngineSessionRequest',
    'fidelityBaselineYieldChannel', 'saveDocument', 'readTextObject', 'withTextObjectTextIndex',
    'setTextObjectTextIndexMinChars', 'readPageDisplayBox', 'fontEncodingCollapses'];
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

let requestCounter = 0;
async function send(api, pdfium, session, type, payload = {}, extra = {}) {
  requestCounter += 1;
  try {
    const { response } = await api.executeEngineSessionRequest(pdfium, {
      protocolVersion: 1, requestId: `corpus-text-${requestCounter}`, type, sessionId: session.id,
      revision: session.revision, transactionId: null, payload, ...extra,
    });
    return response;
  } catch (error) {
    return { ok: false, error: { code: error?.code, message: String(error?.message || error), details: error?.details } };
  }
}

function open(api, pdfium, bytes, id) {
  return api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: id, warmFidelityBaseline: false } });
}

function renderPage(pdfium, documentHandle, pageIndex = 0, scale = 1) {
  const page = pdfium.FPDF_LoadPage(documentHandle, pageIndex);
  assert.ok(page);
  const width = Math.ceil(pdfium.FPDF_GetPageWidthF(page) * scale);
  const height = Math.ceil(pdfium.FPDF_GetPageHeightF(page) * scale);
  const bitmap = pdfium.FPDFBitmap_Create(width, height, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const stride = Number(pdfium.FPDFBitmap_GetStride(bitmap));
    const pointer = Number(pdfium.FPDFBitmap_GetBuffer(bitmap));
    return { width, height, stride, pixels: Uint8Array.from(pdfium.pdfium.HEAPU8.subarray(pointer, pointer + stride * height)) };
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
  }
}

function pixelAt(render, x, y) {
  const offset = y * render.stride + x * 4;
  return [render.pixels[offset + 2], render.pixels[offset + 1], render.pixels[offset]];
}

// A page whose left square is a spot colour (Separation) or a direct pattern,
// the right square plain DeviceRGB (the bound object the probe can move).
async function spotColorFixture({ spot = true, directPattern = false } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const context = pdf.context;
  const tint = context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0.1, 0.4, 0, 0], N: 1 });
  let content = '0 0.6 0 rg 160 40 100 100 re f\n';
  if (spot) {
    page.node.Resources().set(PDFName.of('ColorSpace'), context.obj({
      CS0: context.register(context.obj([PDFName.of('Separation'), PDFName.of('Lilac'), PDFName.of('DeviceCMYK'), tint])),
    }));
    content = `/CS0 cs 1 scn 40 40 100 100 re f\n${content}`;
  }
  if (directPattern) {
    const shading = context.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [0, 0, 300, 0],
      Function: context.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }), Extend: [true, true] });
    page.node.Resources().set(PDFName.of('Pattern'), context.obj({ P0: context.obj({ PatternType: 2, Shading: shading }) }));
    content = `/Pattern cs /P0 scn 40 40 100 100 re f\n${content}`;
  }
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

function insertTextCommand(id) {
  return {
    commandId: id, type: 'object.insert', targetId: id,
    payload: {
      pageIndex: 0, kind: 'text', text: 'Inserted label', fontName: 'Helvetica', fontSize: 14,
      bounds: { left: 30, bottom: 160, right: 230, top: 185 }, fillColor: [10, 10, 10, 255],
    },
  };
}

test('F1: native regeneration commits an insert without changing its Separation colour', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const bytes = await spotColorFixture();
  const session = open(api, pdfium, bytes, 'spot-color');
  try {
    const before = renderPage(pdfium, session.documentHandle);
    const spotBefore = pixelAt(before, 90, 110);
    assert.ok(spotBefore[0] > 150 && spotBefore[2] > 150, `the spot square renders lilac, got ${spotBefore}`);
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const response = await send(api, pdfium, session, 'applyTransaction',
      { commands: [insertTextCommand('spot-insert')], resourceHashes: [] }, { transactionId: 'spot-insert' });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(session.revision, 1);
    const after = renderPage(pdfium, session.documentHandle);
    assert.deepEqual(pixelAt(after, 90, 110), spotBefore, 'the live page keeps its spot colour');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('F1: the same insert on a device-colour page still commits', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const session = open(api, pdfium, await spotColorFixture({ spot: false }), 'device-color');
  try {
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const response = await send(api, pdfium, session, 'applyTransaction',
      { commands: [insertTextCommand('device-insert')], resourceHashes: [] }, { transactionId: 'device-insert' });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(session.revision, 1);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('F1: native regeneration keeps direct pattern resources valid', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const session = open(api, pdfium, await spotColorFixture({ spot: false, directPattern: true }), 'direct-pattern');
  try {
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const response = await send(api, pdfium, session, 'applyTransaction',
      { commands: [insertTextCommand('pattern-insert')], resourceHashes: [] }, { transactionId: 'pattern-insert' });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(session.revision, 1);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('F6: page text extraction works with an indirect or inherited MediaBox', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([400, 120]);
  first.drawText('Indirect media box', { x: 20, y: 60, size: 16, font });
  const second = pdf.addPage([400, 120]);
  second.drawText('Inherited media box', { x: 20, y: 60, size: 16, font });
  // `/MediaBox 5 0 R` (old writers) and a MediaBox only on the /Pages node.
  first.node.set(PDFName.of('MediaBox'), pdf.context.register(pdf.context.obj([0, 0, 400, 120])));
  second.node.delete(PDFName.of('MediaBox'));
  pdf.catalog.Pages().set(PDFName.of('MediaBox'), pdf.context.obj([0, 0, 400, 120]));
  const session = open(api, pdfium, new Uint8Array(await pdf.save({ useObjectStreams: false })), 'media-box');
  try {
    for (const [pageIndex, expected] of [[0, 'Indirect media box'], [1, 'Inherited media box']]) {
      const page = pdfium.FPDF_LoadPage(session.documentHandle, pageIndex);
      assert.deepEqual(api.readPageDisplayBox(pdfium, page), { left: 0, bottom: 0, right: 400, top: 120 });
      pdfium.FPDF_ClosePage(page);
      const response = await send(api, pdfium, session, 'extractPageText', { pageIndex });
      assert.equal(response.ok, true, JSON.stringify(response.error));
      const text = String.fromCodePoint(...response.result.codes).replace(/\s+/gu, ' ').trim();
      assert.equal(text, expected);
    }
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('F6: a page PDFium renders but whose objects its edit API refuses is still inspectable', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([300, 100]);
  page.drawText('No page type', { x: 20, y: 40, size: 14, font });
  // Damaged page dictionary: no /Type /Page (pdfjs/issue15590.pdf).
  page.node.delete(PDFName.of('Type'));
  const session = open(api, pdfium, new Uint8Array(await pdf.save({ useObjectStreams: false })), 'no-page-type');
  try {
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const nativeCount = Number(pdfium.FPDFPage_CountObjects(pageHandle));
    pdfium.FPDF_ClosePage(pageHandle);
    const response = await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    if (nativeCount === -1) {
      assert.equal(response.result.objectsUnavailable, true);
      assert.equal(response.result.objects.length, 0);
    }
    const text = await send(api, pdfium, session, 'extractPageText', { pageIndex: 0 });
    assert.equal(text.ok, true, JSON.stringify(text.error));
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('F10: the one-pass text-object index returns exactly what FPDFTextObj_GetText returns', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([600, 800]);
  // Many objects, interleaved baselines, spaces between objects and words
  // split over objects: the cases of the native predicate. (The corpus check
  // in the round report compared 120,000 real text objects as well.)
  let content = '';
  for (let line = 0; line < 40; line += 1) {
    const y = 780 - line * 19;
    content += `BT /F1 10 Tf ${20} ${y} Td (Line ${line} start) Tj ET\n`;
    content += `BT /F1 10 Tf ${110} ${y} Td ( middle) Tj ET\n`;
    content += `BT /F1 10 Tf ${170} ${y} Td (tail${line % 3 ? '' : ' '}) Tj 0 -9 Td (wrapped ${line}) Tj ET\n`;
    content += `BT /F1 10 Tf ${300 + (line % 5)} ${y - (line % 2)} Td (${'x'.repeat(line % 7 + 1)}) Tj ET\n`;
  }
  page.node.Resources().set(PDFName.of('Font'), pdf.context.obj({ F1: font.ref }));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(content)));
  const session = open(api, pdfium, new Uint8Array(await pdf.save({ useObjectStreams: false })), 'text-index');
  const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  const textPage = pdfium.FPDFText_LoadPage(pageHandle);
  try {
    const count = Number(pdfium.FPDFPage_CountObjects(pageHandle));
    const handles = Array.from({ length: count }, (_, index) => pdfium.FPDFPage_GetObject(pageHandle, index))
      .filter(handle => Number(pdfium.FPDFPageObj_GetType(handle)) === 1);
    assert.equal(handles.length, 200);
    const native = handles.map(handle => api.readTextObject(pdfium, handle, textPage));
    api.setTextObjectTextIndexMinChars(0);
    const indexed = api.withTextObjectTextIndex(textPage, () => handles.map(handle => api.readTextObject(pdfium, handle, textPage)));
    assert.deepEqual(indexed, native);
    assert.ok(native.some(text => text.endsWith(' ')), 'the fixture covers the trailing-space branch');
  } finally {
    api.setTextObjectTextIndexMinChars(2048);
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(pageHandle);
    api.closeEngineSession(pdfium, session);
  }
});

test('F10: progressive inspection batches of one page reuse one loaded page and stay consistent', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([600, 800]);
  let content = '';
  for (let index = 0; index < 300; index += 1) {
    content += `BT /F1 6 Tf ${10 + (index % 20) * 29} ${790 - Math.floor(index / 20) * 12} Td (g${index}) Tj ET\n`;
  }
  page.node.Resources().set(PDFName.of('Font'), pdf.context.obj({ F1: font.ref }));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(content)));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  const batched = open(api, pdfium, bytes, 'batched');
  const whole = open(api, pdfium, bytes, 'whole');
  try {
    const loads = [];
    const originalLoad = pdfium.FPDF_LoadPage;
    pdfium.FPDF_LoadPage = (...args) => {
      loads.push(args[1]);
      return originalLoad.apply(pdfium, args);
    };
    const texts = [];
    let cursor = 0;
    for (;;) {
      const response = await send(api, pdfium, batched, 'inspectPage', { pageIndex: 0, objectCursor: cursor, objectBatchSize: 40 });
      assert.equal(response.ok, true, JSON.stringify(response.error));
      texts.push(...response.result.objects.map(object => object.text));
      if (response.result.inspectionBatch.nextCursor == null) break;
      cursor = response.result.inspectionBatch.nextCursor;
    }
    pdfium.FPDF_LoadPage = originalLoad;
    assert.ok(loads.length <= 2, `one shared page for eight batches, loaded ${loads.length} times`);
    const reference = await send(api, pdfium, whole, 'inspectPage', { pageIndex: 0 });
    assert.deepEqual(texts, reference.result.objects.map(object => object.text));
    // A mutation takes the shared page over or releases it before it runs; what may stay is the committed page,
    // parsed after the write for the commit's own checks (w15-partial).
    const batchPage = batched.inspectionPage;
    const insert = await send(api, pdfium, batched, 'applyTransaction',
      { commands: [insertTextCommand('after-batches')], resourceHashes: [] }, { transactionId: 'after-batches' });
    assert.equal(insert.ok, true, JSON.stringify(insert.error));
    assert.notEqual(batched.inspectionPage, batchPage);
    if (batched.inspectionPage) assert.equal(batched.inspectionPage.stamp.split(':')[1], String(batched.revision));
    const again = await send(api, pdfium, batched, 'inspectPage', { pageIndex: 0 });
    assert.equal(again.result.objects.length, reference.result.objects.length + 1);
  } finally {
    api.closeEngineSession(pdfium, batched);
    api.closeEngineSession(pdfium, whole);
  }
});

test('F17: a font that maps every character to one glyph is detected before an edit reuses it', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([300, 100]).drawText('Investor', { x: 20, y: 40, size: 14, font });
  const session = open(api, pdfium, new Uint8Array(await pdf.save({ useObjectStreams: false })), 'encoding');
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  try {
    const textObject = pdfium.FPDFPage_GetObject(page, 0);
    const realFont = pdfium.FPDFTextObj_GetFont(textObject);
    assert.equal(api.fontEncodingCollapses(pdfium, realFont, 'INVESTOR KEY', 14), false);
    // The CID-0 failure (pdfjs/issue4402_reduced.pdf, Actuate-Identity
    // collection): every character answers the same .notdef outline.
    const collapsed = Object.create(pdfium);
    collapsed.FPDFFont_GetGlyphPath = (handle, _codePoint, size) => pdfium.FPDFFont_GetGlyphPath(handle, 0x4b, size);
    assert.equal(api.fontEncodingCollapses(collapsed, realFont, 'INVESTOR KEY', 14), true);
    assert.equal(api.fontEncodingCollapses(collapsed, realFont, 'II', 14), false, 'one distinct character proves nothing');
  } finally {
    pdfium.FPDF_ClosePage(page);
    api.closeEngineSession(pdfium, session);
  }
});

test('F13: changing the face of a Type 3 run keeps its visible size instead of its Tf operand', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 200]);
  const context = pdf.context;
  // 58 Tf with FontMatrix 0.0042: 33-unit glyphs paint about 8 pt tall
  // (pdfjs/issue6605.pdf).
  const glyph = height => context.register(context.flateStream(`40 0 d0 0 0 m 30 0 l 30 ${height} l 0 ${height} l f`));
  const type3 = context.register(context.obj({
    Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 0, 0], FontMatrix: [0.0042, 0, 0, 0.0042, 0, 0],
    CharProcs: { a: glyph(33), b: glyph(24) }, Encoding: { Type: 'Encoding', Differences: [97, 'a', 'b'] },
    FirstChar: 97, LastChar: 98, Widths: [40, 40], Resources: {},
  }));
  page.node.Resources().set(PDFName.of('Font'), context.obj({ F0: type3 }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(
    'BT 1 0 0 1 40 100 cm /F0 58 Tf 0 0 Td (abab abba) Tj ET')));
  const session = open(api, pdfium, new Uint8Array(await pdf.save({ useObjectStreams: false })), 'type3');
  try {
    const inspected = await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 });
    assert.equal(inspected.ok, true, JSON.stringify(inspected.error));
    const run = inspected.result.objects.find(object => object.typeName === 'text');
    assert.ok(run, 'the Type 3 run is inspectable');
    const sourceHeight = run.bounds.top - run.bounds.bottom;
    assert.ok(sourceHeight > 4 && sourceHeight < 12, `source ink is about 8 pt, got ${sourceHeight}`);
    const box = inspected.result.pageBox || { left: 0, top: 200 };
    const response = await send(api, pdfium, session, 'applyTransaction', { commands: [{
      commandId: 'type3-font', type: 'text.replace', targetId: run.stableId,
      payload: {
        semanticText: true, sourceX: run.bounds.left - box.left, sourceY: box.top - run.bounds.top,
        sourceW: run.bounds.right - run.bounds.left, sourceH: sourceHeight,
        fontSize: run.fontSize, pageIndex: 0, text: run.text, sourceText: run.text,
        fontOverride: true, fontKey: 'helvetica', pdfFontName: 'Helvetica', allowNaturalWidth: true, textBlock: false,
      },
    }], resourceHashes: [] }, { transactionId: 'type3-font' });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    const after = await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 });
    const replaced = after.result.objects.find(object => object.typeName === 'text');
    const replacedHeight = replaced.bounds.top - replaced.bounds.bottom;
    assert.ok(replacedHeight < sourceHeight * 2.5,
      `the Helvetica line keeps the visible size (source ${sourceHeight.toFixed(1)} pt, now ${replacedHeight.toFixed(1)} pt)`);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('F11: Make searchable works on a page that is transparent only through a watermark', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  page.drawRectangle({ x: 40, y: 40, width: 200, height: 120, color: { type: 'RGB', red: 0.2, green: 0.3, blue: 0.8 } });
  // The stamp's own ExtGState opacity makes the whole page "transparent".
  page.drawText('DRAFT', { x: 80, y: 180, size: 48, font, opacity: 0.18 });
  const session = open(api, pdfium, new Uint8Array(await pdf.save({ useObjectStreams: false })), 'ocr-watermark');
  try {
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const fontBytes = new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf', import.meta.url)));
    const hash = createHash('sha256').update(fontBytes).digest('hex');
    const put = await send(api, pdfium, session, 'putResource', { hash, kind: 'font', format: 'ttf', family: 'Noto Sans', bytes: fontBytes });
    assert.equal(put.ok, true, JSON.stringify(put.error));
    const response = await send(api, pdfium, session, 'applyTransaction', { commands: [{
      commandId: 'ocr', type: 'ocr.insert', targetId: 'doc:ocr:page-1', payload: {
        pageIndex: 0, language: 'eng', fontResourceHash: hash, layout: 'baseline',
        words: [{ text: 'searchable', basis: { origin: [50, 100], baseline: [130, 100], ascent: [50, 112] }, advance: 4.9 }],
      },
    }], resourceHashes: [hash] }, { transactionId: 'ocr' });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    const text = await send(api, pdfium, session, 'extractPageText', { pageIndex: 0 });
    assert.match(String.fromCodePoint(...text.result.codes), /searchable/u);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
