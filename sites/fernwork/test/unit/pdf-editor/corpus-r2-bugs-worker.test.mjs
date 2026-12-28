import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';


// Regressions for the second corpus round's small engine bugs
// (interne Notiz 2026-10-26-corpus-r2-bugs), run against the real worker
// and the real PDFium WebAssembly runtime.

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'openEngineSession', 'closeEngineSession', 'executeEngineSessionRequest',
    'fidelityBaselineYieldChannel', 'saveDocument'];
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
      protocolVersion: 1, requestId: `corpus-r2-${requestCounter}`, type, sessionId: session.id,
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

function insertTextCommand(id) {
  return {
    commandId: id, type: 'object.insert', targetId: id,
    payload: {
      pageIndex: 0, kind: 'text', text: 'Inserted label', fontName: 'Helvetica', fontSize: 14,
      bounds: { left: 30, bottom: 160, right: 230, top: 185 }, fillColor: [10, 10, 10, 255],
    },
  };
}

// pdfjs/issue16038.pdf in small: a blue hatch painted with an uncoloured
// tiling pattern in `[/Pattern /DeviceRGB]`, next to a plain green square.
async function uncolouredPatternFixture({ used = true } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const { context } = pdf;
  const cell = context.flateStream('0.8 w 0 0 m 10 10 l S', {
    Type: 'Pattern', PatternType: 1, PaintType: 2, TilingType: 1,
    BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: {},
  });
  page.node.Resources().set(PDFName.of('ColorSpace'), context.obj({
    pgfprgb: context.obj([PDFName.of('Pattern'), PDFName.of('DeviceRGB')]),
  }));
  page.node.Resources().set(PDFName.of('Pattern'), context.obj({ pgfpat1: context.register(cell) }));
  const hatch = used ? 'q /pgfprgb cs 0 0 1 /pgfpat1 scn 40 40 100 100 re f Q\n' : '';
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(`${hatch}0 0.6 0 rg 160 40 100 100 re f\n`)));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('uncoloured patterns: native regeneration preserves the base colour while editing', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const session = open(api, pdfium, await uncolouredPatternFixture(), 'uncoloured-pattern');
  try {
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const response = await send(api, pdfium, session, 'applyTransaction',
      { commands: [insertTextCommand('pattern-insert')], resourceHashes: [] }, { transactionId: 'pattern-insert' });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(session.revision, 1);
    assert.equal(session.tainted, false);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('uncoloured patterns: a declared but unused pattern space does not block the edit', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const session = open(api, pdfium, await uncolouredPatternFixture({ used: false }), 'unused-pattern');
  try {
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const response = await send(api, pdfium, session, 'applyTransaction',
      { commands: [insertTextCommand('unused-insert')], resourceHashes: [] }, { transactionId: 'unused-insert' });
    assert.notEqual(response.error?.details?.reason, 'generator-uncoloured-pattern', JSON.stringify(response.error));
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(session.revision, 1);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

// pdfium/bug_216.pdf: the catalog's /Pages node has no /Kids. PDFium treats
// the node itself as the only page, and FPDFPage_GenerateContent refuses a
// page dictionary that is not /Type /Page, after the FreeText annotation was
// already created. The session used to be tainted.
test('a FreeText that cannot be completed on a damaged page is refused without tainting the session', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.create();
  pdf.catalog.set(PDFName.of('Pages'), pdf.context.register(pdf.context.obj({ Type: 'Pages', Count: 1 })));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false, addDefaultPage: false }));
  const session = open(api, pdfium, bytes, 'pages-without-kids');
  try {
    assert.equal(session.pageCount, 1);
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    const command = {
      commandId: 'freetext-1', type: 'annotation.set', targetId: 'freetext-1',
      payload: {
        pageIndex: 0, subtypeName: 'freetext', bounds: { left: 50, bottom: 50, right: 230, top: 86 },
        contents: 'Signed', opacity: 1, fontColor: '#111111', fontSize: 16, fontFamily: 7,
        backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0,
      },
    };
    const response = await send(api, pdfium, session, 'applyTransaction',
      { commands: [command], resourceHashes: [] }, { transactionId: 'freetext-1' });
    assert.equal(response.ok, false);
    assert.equal(response.error.code, 'transaction-rejected', JSON.stringify(response.error));
    assert.equal(session.tainted, false);
    assert.equal(session.revision, 0);
    const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    try {
      assert.equal(Number(pdfium.FPDFPage_GetAnnotCount(page)), 0, 'no annotation was created');
    } finally {
      pdfium.FPDF_ClosePage(page);
    }
    // The session still answers and exports.
    assert.equal((await send(api, pdfium, session, 'inspectPage', { pageIndex: 0 })).ok, true);
    assert.ok(api.saveDocument(pdfium, session.documentHandle).byteLength > 0);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
