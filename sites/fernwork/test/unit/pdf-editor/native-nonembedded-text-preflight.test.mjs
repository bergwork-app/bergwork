import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { privateDoc } from '../../support/private-docs.mjs';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';

async function workerRuntime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, saveDocument, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

async function nonEmbeddedArialFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const descriptorReference = document.context.register(document.context.obj({
    Type: 'FontDescriptor', FontName: 'Arial-BoldMT', Flags: 32,
    FontBBox: [-628, -376, 2000, 1010], ItalicAngle: 0,
    Ascent: 905, Descent: -211, CapHeight: 716, StemV: 136,
  }));
  const fontReference = document.context.register(document.context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial-BoldMT', Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 255, Widths: Array(224).fill(600),
    FontDescriptor: descriptorReference,
  }));
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F0: fontReference } }));
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream(
    'BT /F0 15.84 Tf 0 0 0 rg 1 0 0 1 120 680 Tm (Muster Garten- und Zaunbau GmbH & Co. KG) Tj ET',
  )));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function pageBaseFonts(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const fonts = document.getPage(0).node.Resources().lookup(PDFName.of('Font'), PDFDict);
  return [...fonts.entries()].map(([, value]) =>
    String(document.context.lookup(value, PDFDict).get(PDFName.of('BaseFont'))));
}

test('non-embedded native text reflows with its exact PDF font and rejects a genuinely missing glyph', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, {
    payload: {
      bytes: await nonEmbeddedArialFixture(),
      requestedSessionId: 'nonembedded-reflow-preflight',
      warmFidelityBaseline: false,
    },
  });
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    assert.ok(source);
    const originalMatrix = source.matrix;
    const movedMatrix = [
      originalMatrix.a, originalMatrix.b, originalMatrix.c, originalMatrix.d,
      originalMatrix.e + 24, originalMatrix.f - 13,
    ];
    const move = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'move-before-rejected-resize', revision: 0,
      payload: { commands: [{
        commandId: 'move-before-rejected-resize', type: 'object.transform', targetId: source.stableId,
        payload: { pageIndex: 0, matrix: movedMatrix },
      }] },
    });
    assert.equal(move.committedRevision, 1);
    const moved = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === source.stableId);
    assert.deepEqual(
      [moved.matrix.a, moved.matrix.b, moved.matrix.c, moved.matrix.d, moved.matrix.e, moved.matrix.f],
      movedMatrix.map(Math.fround),
    );
    const replacementText = `${moved.text} NEU`;
    const inline = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'inline-nonembedded-source-font', revision: 1,
      payload: { commands: [{ commandId: 'inline-nonembedded-source-font', type: 'text.replace', targetId: source.stableId,
        payload: { pageIndex: 0, sourceText: moved.text, text: replacementText,
          fontOverride: false, fontSizeOverride: false } }] },
    });
    assert.equal(inline.committedRevision, 2);
    assert.equal(inline.effects[0].fontPolicy, 'line-fonts-kept');
    const inlineObject = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === source.stableId);
    assert.equal(inlineObject.text, replacementText);
    let fonts = await pageBaseFonts(api.saveDocument(pdfium, session.documentHandle));
    assert.ok(fonts.includes('/Arial-BoldMT'), fonts.join(', '));
    assert.equal(fonts.some(name => /Helvetica/iu.test(name)), false);

    const reflow = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'reflow-nonembedded-source-font', revision: 2,
      payload: { commands: [{
        commandId: 'reflow-nonembedded-source-font', type: 'text-block.replace', targetId: source.stableId,
        payload: {
          pageIndex: 0, sourceText: inlineObject.text, text: inlineObject.text, textBlock: true,
          block: { width: 130, height: inlineObject.pageBounds.top - inlineObject.pageBounds.bottom,
            fontSize: inlineObject.fontSize, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' },
        },
      }] },
    });
    assert.equal(reflow.committedRevision, 3);
    assert.equal(reflow.effects[0].fontPolicy, 'source-font-text-frame');
    const frame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object =>
      object.textFrame === true && object.text.replace(/\s+/gu, '') === replacementText.replace(/\s+/gu, ''));
    assert.ok(frame);
    const lineChildren = frame.form.sampledChildren.filter(child => child.typeName === 'text' && child.text);
    assert.ok(lineChildren.length > 1, 'narrowing must wrap the complete title across native line objects');
    assert.equal(lineChildren.map(child => child.text).join('').replace(/\s+/gu, ''), replacementText.replace(/\s+/gu, ''));
    lineChildren.forEach(child => assert.ok(Math.abs(child.fontSize - inlineObject.fontSize) < 0.0001));
    const narrower = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'reflow-nonembedded-source-font-again', revision: 3,
      payload: { commands: [{
        commandId: 'reflow-nonembedded-source-font-again', type: 'text-block.replace', targetId: frame.stableId,
        payload: { pageIndex: 0, sourceText: frame.text, text: frame.text, textBlock: true,
          block: { ...frame.block, width: 105, fontSize: inlineObject.fontSize } },
      }] },
    });
    assert.equal(narrower.committedRevision, 4);
    const narrowerFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object =>
      object.textFrame === true && object.text.replace(/\s+/gu, '') === replacementText.replace(/\s+/gu, ''));
    assert.ok(narrowerFrame);
    assert.equal(narrowerFrame.form.sampledChildren.filter(child => child.typeName === 'text')
      .map(child => child.text).join('').replace(/\s+/gu, ''), replacementText.replace(/\s+/gu, ''));

    const beforeReject = digest(api.saveDocument(pdfium, session.documentHandle));
    const exportNow = requestId => api.executeEngineSessionRequest(pdfium, {
      protocolVersion: 1, requestId, type: 'export', sessionId: session.id, revision: 4, transactionId: null, payload: {},
    });
    const exportBeforeReject = digest((await exportNow('export-before-reject')).response.result.bytes);
    await assert.rejects(api.applySessionTransaction(pdfium, session, {
        transactionId: 'reject-missing-source-font-glyph', revision: 4,
        payload: { commands: [{
          commandId: 'reject-missing-source-font-glyph', type: 'text-block.replace', targetId: narrowerFrame.stableId,
          payload: {
            pageIndex: 0,
            sourceText: narrowerFrame.text,
            text: `${narrowerFrame.text}\u0100`,
            textBlock: true,
            block: { ...narrowerFrame.block, width: 105, fontSize: inlineObject.fontSize },
          },
        }] },
      }),
      error => error.code === 'transaction-rejected' && /glyph|encod|represent/iu.test(error.message),
    );
    assert.equal(session.tainted, false);
    assert.equal(session.revision, 4);
    assert.equal(session.transactions.has('reject-missing-source-font-glyph'), false);
    assert.equal(digest(api.saveDocument(pdfium, session.documentHandle)), beforeReject);
    // The refused change left nothing in the file either.
    const exported = await exportNow('export-after-reflow');
    assert.equal(exported.response.ok, true, JSON.stringify(exported.response.error));
    assert.equal(digest(exported.response.result.bytes), exportBeforeReject);
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

const realPlanPdf = process.env.FERNWORK_GHT_PDF || process.env.FERNWORK_PLAN_PDF || '';
test('real CAD plan Arial title width-only reflow preserves its source font', {
  skip: !realPlanPdf || !existsSync(realPlanPdf) ? 'Missing private PDF' : false,
}, async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: await readFile(realPlanPdf), requestedSessionId: 'real-ght-font-preflight', warmFidelityBaseline: false },
  });
  try {
    const title = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object =>
      object.typeName === 'text' && !object.nested && object.text === privateDoc('cad-plan').text('company'));
    assert.ok(title);
    const matrix = [title.matrix.a, title.matrix.b, title.matrix.c, title.matrix.d,
      title.matrix.e - 40, title.matrix.f + 12];
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'real-title-move', revision: 0, payload: { commands: [{
        commandId: 'real-title-move', type: 'object.transform', targetId: title.stableId,
        payload: { pageIndex: 0, matrix },
      }] },
    });
    const moved = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === title.stableId);
    const reflow = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'real-title-width', revision: 1, payload: { commands: [{
        commandId: 'real-title-width', type: 'text-block.replace', targetId: title.stableId,
        payload: {
          pageIndex: 0, sourceText: moved.text, text: moved.text, textBlock: true,
          block: { width: 143, height: moved.pageBounds.top - moved.pageBounds.bottom,
            fontSize: moved.fontSize, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' },
        },
      }] },
    });
    assert.equal(reflow.committedRevision, 2);
    assert.equal(reflow.effects[0].fontPolicy, 'source-font-text-frame');
    assert.equal(session.tainted, false);
    const frame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object =>
      object.textFrame === true && object.text.replace(/\s+/gu, '') === moved.text.replace(/\s+/gu, ''));
    assert.ok(frame);
    const children = frame.form.sampledChildren.filter(child => child.typeName === 'text' && child.text);
    assert.ok(children.length > 1);
    assert.equal(children.map(child => child.text).join('').replace(/\s+/gu, ''), moved.text.replace(/\s+/gu, ''));
    children.forEach(child => assert.ok(Math.abs(child.fontSize - moved.fontSize) < 0.0001));
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});
