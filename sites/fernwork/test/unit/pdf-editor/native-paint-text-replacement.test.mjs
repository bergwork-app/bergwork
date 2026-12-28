import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, PDFArray, StandardFonts, decodePDFRawStream } from 'pdf-lib';

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,fidelityBaselineYieldChannel};`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename));
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const api = module.exports;
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

async function fixture(kind) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([300, 200]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const resources = { Font: { F1: font.ref } };
  let paint;
  if (kind === 'Pattern') {
    const pattern = pdf.context.register(pdf.context.flateStream('1 0 0 rg 0 0 2 4 re f', {
      Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1,
      BBox: [0, 0, 4, 4], XStep: 4, YStep: 4, Resources: {},
    }));
    resources.Pattern = { P1: pattern };
    paint = '/Pattern cs /P1 scn';
  } else {
    const tint = pdf.context.register(pdf.context.obj({ FunctionType: 2,
      Domain: [0, 1], C0: [1, 1, 1], C1: [1, 0, 0], N: 1 }));
    resources.ColorSpace = { Spot: [PDFName.of('Separation'), PDFName.of('RedInk'), PDFName.of('DeviceRGB'), tint] };
    paint = '/Spot cs 1 scn';
  }
  page.node.set(PDFName.of('Resources'), pdf.context.obj(resources));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(
    `${paint} BT /F1 24 Tf 1 0 0 1 20 100 Tm [(ABC) -500 (DEF)] TJ ET`)));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

function colorCounts(pdfium, documentHandle) {
  const page = pdfium.FPDF_LoadPage(documentHandle, 0), bitmap = pdfium.FPDFBitmap_Create(600, 400, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, 600, 400, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, 600, 400, 0, 0);
    const pointer = pdfium.FPDFBitmap_GetBuffer(bitmap), stride = pdfium.FPDFBitmap_GetStride(bitmap);
    const heap = pdfium.pdfium.HEAPU8;
    let red = 0, blue = 0, gray = 0;
    for (let y = 0; y < 400; y++) for (let x = 0; x < 600; x++) {
      const i = pointer + y * stride + x * 4, r = heap[i + 2], g = heap[i + 1], b = heap[i];
      if (r > 100 && r > g + 40 && r > b + 40) red++;
      if (b > 100 && b > g + 40 && b > r + 40) blue++;
      if (r === g && r === b && r > 50 && r < 230) gray++;
    }
    return { red, blue, gray };
  } finally { pdfium.FPDFBitmap_Destroy(bitmap); pdfium.FPDF_ClosePage(page); }
}

for (const kind of ['Pattern', 'Separation']) for (const override of [false, true]) {
  test(`${kind} positioned text replacement preserves native paint and honors explicit color override=${override}`, async t => {
    const { api, pdfium } = await runtime(t);
    let session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(kind),
      requestedSessionId: `paint-${kind}-${override}`, warmFidelityBaseline: false } });
    try {
      assert.ok(colorCounts(pdfium, session.documentHandle).red > 500, 'source paints red');
      const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(o => o.typeName === 'text');
      assert.equal(source.text, 'ABC DEF');
      await api.applySessionTransaction(pdfium, session, { transactionId: 'paint-retype', revision: 0,
        payload: { commands: [{ commandId: 'replace', type: 'text.replace', targetId: source.stableId,
          payload: { pageIndex: 0, semanticText: true, sourceText: source.text, text: 'ABD DEF',
            allowNaturalWidth: true, fontOverride: false, fontSizeOverride: false,
            ...(override ? { colorOverride: true, color: '#0000ff' } : {}),
          } }] } });
      const saved = api.saveDocument(pdfium, session.documentHandle);
      const pdf = await PDFDocument.load(saved), contents = pdf.getPage(0).node.Contents();
      const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
      const raw = streams.map(ref => Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString('latin1')).join('\n');
      if (!override) assert.match(raw, /\bscn\b/u, 'native color-space paint is serialized');
      const warm = colorCounts(pdfium, session.documentHandle);
      assert.ok(warm[override ? 'blue' : 'red'] > 500, JSON.stringify(warm));
      assert.equal(warm.gray, 0, 'no RGB approximation of native paint');
      api.closeEngineSession(pdfium, session); session = null;
      session = api.openEngineSession(pdfium, { payload: { bytes: saved, warmFidelityBaseline: false } });
      assert.deepEqual(colorCounts(pdfium, session.documentHandle), warm, 'cold pixels retain paint');
      const text = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.filter(o => o.typeName === 'text');
      assert.equal(text.map(o => o.text).join('').replace(/\s/gu, ''), 'ABDDEF');
      assert.ok(text.every(o => Math.abs(o.fontSize - 24) < .01), 'destination font state survives');
    } finally { if (session) api.closeEngineSession(pdfium, session); }
  });
}
