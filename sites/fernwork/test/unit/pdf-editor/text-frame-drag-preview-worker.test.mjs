import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { decodePDFRawStream, degrees, PDFArray, PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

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

async function fixture({ withLink = false } = {}) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 320]);
  page.setCropBox(18, 14, 382, 286);
  page.setRotation(degrees(90));
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F0: font.ref }, XObject: {} }));
  const contents = document.context.flateStream([
    'q 0.12 0.62 0.34 rg 40 70 320 190 re f Q',
    'q 0.85 0.15 0.18 RG 7 w 55 85 290 160 re S Q',
    'BT /F0 24 Tf 0 0 0 rg 1 0 0 1 92 226 Tm (SOURCE) Tj ET',
  ].join('\n'));
  page.node.set(PDFName.of('Contents'), document.context.register(contents));
  const annotation = document.context.register(document.context.obj({
    Type: PDFName.of('Annot'), Subtype: PDFName.of('Text'), Rect: [365, 278, 389, 302],
    Contents: PDFString.of('semantic overlay exclusion control'), F: 4,
  }));
  page.node.set(PDFName.of('Annots'), document.context.obj([annotation]));
  if (withLink) page.node.addAnnot(document.context.register(document.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [105, 212, 155, 238], Border: [0, 0, 3], C: [1, 0, 1],
  })));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

const paragraph = Object.freeze({
  alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0,
  indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null,
});

function richDocument() {
  const font = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
  const visible = { ...font, fontSize: 24, color: '#1949c8cc' };
  const transparent = { ...font, fontSize: 24, color: '#ff000000' };
  const painted = 'ALPHA LINE ONE\nALPHA LINE TWO\nALPHA LINE THREE\n';
  const text = `${painted}INVISIBLE CONTROL`;
  return {
    version: 1,
    ...createRichTextDocument({
      text, fontResources: [font], defaultCharacterStyle: visible, defaultParagraphStyle: paragraph,
      runs: [
        { start: 0, end: painted.length, style: visible },
        { start: painted.length, end: text.length, style: transparent },
      ],
    }),
  };
}

async function request(api, pdfium, session, requestId, type, payload, revision = session.revision) {
  const requestPayload = type === 'renderTextFrameReflowPreview'
    ? { jobId: `test:${requestId}`, deadlineAt: Date.now() + 3_600_000, ...payload }
    : payload;
  const result = await api.executeEngineSessionRequest(pdfium, {
    protocolVersion: 1, requestId, type, sessionId: session.id,
    revision, transactionId: null, payload: requestPayload,
  });
  return result.response;
}

function bgraToRgba(pixels, width, height, stride) {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const source = y * stride + x * 4;
    const target = (y * width + x) * 4;
    out[target] = pixels[source + 2]; out[target + 1] = pixels[source + 1];
    out[target + 2] = pixels[source]; out[target + 3] = pixels[source + 3];
  }
  return out;
}

function composite(foreground, background) {
  const out = new Uint8Array(foreground.length);
  for (let index = 0; index < out.length; index += 4) {
    const alpha = foreground[index + 3] / 255;
    for (let channel = 0; channel < 3; channel += 1) {
      out[index + channel] = Math.round(foreground[index + channel] * alpha + background[index + channel] * (1 - alpha));
    }
    out[index + 3] = 255;
  }
  return out;
}

function assertPairMatchesPage(preview, pageRaster) {
  assert.deepEqual([pageRaster.width, pageRaster.height], [preview.width, preview.height]);
  const ordinary = bgraToRgba(pageRaster.pixels, pageRaster.width, pageRaster.height, pageRaster.stride);
  const composed = composite(preview.foregroundPixels, preview.backgroundPixels);
  let targetPixels = 0;
  let outsidePixels = 0;
  for (let index = 0; index < composed.length; index += 4) {
    const alpha = preview.foregroundPixels[index + 3];
    if (alpha === 0) {
      outsidePixels += 1;
      assert.deepEqual(
        [...preview.backgroundPixels.subarray(index, index + 4)],
        [...ordinary.subarray(index, index + 4)],
        `target-free pixel ${index / 4} must be exact`,
      );
    } else {
      targetPixels += 1;
      for (let channel = 0; channel < 4; channel += 1) {
        assert.ok(Math.abs(composed[index + channel] - ordinary[index + channel]) <= 2,
          `composited target channel differs at pixel ${index / 4}`);
      }
    }
  }
  assert.ok(targetPixels > 40, 'isolated foreground must contain visible glyph ink');
  assert.ok(outsidePixels > targetPixels, 'checker/background must remain independently measurable');
}

function foregroundLineBands(preview, quarterTurns = 0) {
  const vertical = ((quarterTurns % 2) + 2) % 2 === 1;
  const majorLength = vertical ? preview.width : preview.height;
  const minorLength = vertical ? preview.height : preview.width;
  const occupied = [];
  for (let major = 0; major < majorLength; major += 1) {
    let count = 0;
    for (let minor = 0; minor < minorLength; minor += 1) {
      const x = vertical ? major : minor;
      const y = vertical ? minor : major;
      count += preview.foregroundPixels[(y * preview.width + x) * 4 + 3] > 4 ? 1 : 0;
    }
    occupied.push(count > 1);
  }
  let bands = 0;
  for (let index = 0; index < occupied.length; index += 1) if (occupied[index] && !occupied[index - 1]) bands += 1;
  return bands;
}

async function serializedPageOperators(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const contents = document.getPage(0).node.lookup(PDFName.of('Contents'));
  const streams = contents instanceof PDFArray
    ? contents.asArray().map(value => document.context.lookup(value)).filter(value => value instanceof PDFRawStream)
    : contents instanceof PDFRawStream ? [contents] : [];
  return streams.map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'));
}

test('a rotated frame drag follows link visibility after a text edit and leaves the link untouched', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: { bytes: await fixture({ withLink: true }) } });
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(o => o.typeName === 'text' && !o.nested);
    await request(api, pdfium, session, 'prime', 'render', { jobId: 'prime', pageIndex: 0, scale: 1, linkOutlines: true });
    const text = richDocument();
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'frame', revision: 0, payload: { commands: [{
        commandId: 'frame', type: 'text-block.replace', targetId: source.stableId,
        payload: { pageIndex: 0, sourceText: source.text, text: text.text, richTextDocument: text,
          block: { width: 190, height: 22, fontSize: 24, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' } },
      }] },
    });
    const frame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(o => o.textFrame && !o.nested);
    for (const [i, linkOutlines] of [false, true, false].entries()) {
      const preview = await request(api, pdfium, session, 'drag-' + i, 'renderTextFrameDragPreview', {
        stableId: frame.stableId, pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
        rotation: 0, scale: 1.5, maxEdge: 2048, linkOutlines,
      });
      const pixels = preview.result.backgroundPixels;
      let magenta = 0;
      for (let at = 0; at < pixels.length; at += 4) {
        if (pixels[at] > 200 && pixels[at + 1] < 50 && pixels[at + 2] > 200) magenta++;
      }
      if (linkOutlines) assert.ok(magenta > 50);
      else assert.equal(magenta, 0);
    }
    const saved = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle));
    const link = saved.getPage(0).node.Annots().lookup(1);
    assert.equal(String(link.get(PDFName.of('Subtype'))), '/Link');
    assert.equal(link.has(PDFName.of('AP')), false);
    assert.equal(link.has(PDFName.of('F')), false);
  } finally { api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary?.(); }
});

test('native text-frame drag preview is atomic, isolated, rotated and cold-persistent', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, {
    payload: { bytes: await fixture(), requestedSessionId: 'drag-preview-live', warmFidelityBaseline: false },
  });
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    const document = richDocument();
    const block = { width: 190, height: 22, fontSize: 24, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'promote-overflow', revision: 0,
      payload: { commands: [{
        commandId: 'promote-overflow', type: 'text-block.replace', targetId: source.stableId,
        payload: { pageIndex: 0, sourceText: source.text, text: document.text, richTextDocument: document, block },
      }] },
    });
    const inspect = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    assert.equal(inspect.rotation, 1, 'fixture must retain its native /Rotate 90');
    assert.deepEqual(inspect.pageBox, { left: 18, bottom: 14, right: 400, top: 300 });
    const frame = inspect.objects.find(object => object.textFrame === true && !object.nested);
    const hiddenPath = inspect.objects.find(object => object.typeName === 'path' && !object.nested && object.stableId);
    assert.ok(frame?.paintedPageBounds && frame.paintedLocalBounds);
    assert.ok(hiddenPath?.stableId, 'fixture must retain a separately hideable native underlay path');
    assert.equal(frame.stableId, source.stableId);
    assert.deepEqual([frame.block.width, frame.block.height, frame.fontSize], [190, 22, 24]);
    assert.ok(frame.paintedLocalBounds.top - frame.paintedLocalBounds.bottom > block.height * 2.5);
    const revision = session.revision;
    const epoch = session.pageEpochs.get(0) || 0;
    const serializedBefore = api.saveDocument(pdfium, session.documentHandle);

    for (let rotation = 0; rotation < 4; rotation += 1) {
      const previewResponse = await request(api, pdfium, session, `preview-${rotation}`, 'renderTextFrameDragPreview', {
        stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch, rotation, scale: 1.5, maxEdge: 2048,
        hiddenNativeStableIds: [hiddenPath.stableId], hiddenAnnotationObjectNumbers: [],
      });
      assert.equal(previewResponse.ok, true, JSON.stringify(previewResponse.error));
      const preview = previewResponse.result;
      assert.equal(preview.previewKind, 'raster');
      assert.equal(preview.rotation, rotation);
      assert.equal(preview.pageEpoch, epoch);
      assert.equal(preview.revision, revision);
      assert.equal(preview.coordinateSpace, 'page-display-aabb');
      assert.deepEqual(preview.hiddenNativeStableIds, [hiddenPath.stableId]);
      assert.equal(preview.foregroundPixels.byteLength, preview.stride * preview.height);
      assert.equal(preview.backgroundPixels.byteLength, preview.stride * preview.height);
      assert.ok(foregroundLineBands(preview, inspect.rotation + rotation) >= 3,
        'all three painted overflow lines must be included along the rotated line axis');
      const ordinaryResponse = await request(api, pdfium, session, `ordinary-${rotation}`, 'render', {
        jobId: `ordinary-${rotation}`, pageIndex: 0, pageEpoch: epoch,
        rotation, scale: preview.rasterScale, annotationMode: 'semantic-overlays',
        tile: { x: preview.bounds.x, y: preview.bounds.y, width: preview.bounds.width, height: preview.bounds.height },
        hiddenNativeStableIds: [hiddenPath.stableId], hiddenAnnotationObjectNumbers: [],
      });
      assert.equal(ordinaryResponse.ok, true, JSON.stringify(ordinaryResponse.error));
      assertPairMatchesPage(preview, ordinaryResponse.result);
    }

    // `/Rotate 90` belongs to the PDF page itself. `rotation: 0` above is the
    // exact ordinary rendered page; `rotation: 1` is one additional API quarter
    // turn. Their display axes must swap once rather than applying /Rotate twice.
    const nativeZero = (await request(api, pdfium, session, 'native-rotate-zero', 'renderTextFrameDragPreview', {
      stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch, rotation: 0, scale: 1, maxEdge: 2048,
      hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
    })).result;
    const additionalQuarter = (await request(api, pdfium, session, 'native-rotate-quarter', 'renderTextFrameDragPreview', {
      stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch, rotation: 1, scale: 1, maxEdge: 2048,
      hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
    })).result;
    assert.equal(nativeZero.rotation, 0);
    assert.equal(additionalQuarter.rotation, 1);
    assert.ok(Math.abs(nativeZero.bounds.width - additionalQuarter.bounds.height) <= 5,
      'one additional quarter turn must swap the same painted display extent');
    assert.ok(Math.abs(nativeZero.bounds.height - additionalQuarter.bounds.width) <= 5,
      'native /Rotate must not be applied a second time by the preview caller');

    const small = (await request(api, pdfium, session, 'preview-small', 'renderTextFrameDragPreview', {
      stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch, rotation: 0, scale: 4, maxEdge: 48,
      hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
    })).result;
    assert.ok(small.width <= 48 && small.height <= 48 && small.rasterScale < small.scale);
    assert.ok(foregroundLineBands(small, inspect.rotation) >= 3,
      'bounded downsample must retain every visible line along the rotated line axis');

    for (const [name, payload, staleRevision] of [
      ['stale-revision', { stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch, rotation: 0, scale: 1, maxEdge: 128 }, revision - 1],
      ['stale-epoch', { stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch + 1, rotation: 0, scale: 1, maxEdge: 128 }, revision],
      ['bad-id', { stableId: 'missing-frame', pageIndex: 0, pageEpoch: epoch, rotation: 0, scale: 1, maxEdge: 128 }, revision],
      ['hidden-target', { stableId: frame.stableId, pageIndex: 0, pageEpoch: epoch, rotation: 0, scale: 1, maxEdge: 128, hiddenNativeStableIds: [frame.stableId] }, revision],
    ]) {
      await assert.rejects(
        () => request(api, pdfium, session, name, 'renderTextFrameDragPreview', {
          hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [], ...payload,
        }, staleRevision),
        error => ['revision-conflict', 'unsupported-operation', 'invalid-request'].includes(error.code),
        `${name} must fail closed`,
      );
    }
    assert.equal(session.revision, revision);
    assert.equal(session.pageEpochs.get(0), epoch);
    const afterInspection = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const frameAfter = afterInspection.objects.find(object => object.stableId === frame.stableId);
    assert.deepEqual([frameAfter.block.width, frameAfter.block.height, frameAfter.fontSize], [190, 22, 24]);
    assert.deepEqual(frameAfter.pageMatrix, frame.pageMatrix);
    assert.deepEqual(frameAfter.paintedPageBounds, frame.paintedPageBounds);
    const serializedAfter = api.saveDocument(pdfium, session.documentHandle);
    assert.deepEqual(await serializedPageOperators(serializedAfter), await serializedPageOperators(serializedBefore),
      'read-only previews must preserve every decoded page-content byte');

    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: { bytes: serializedAfter, requestedSessionId: 'drag-preview-cold', warmFidelityBaseline: false },
    });
    const coldInspect = await request(api, pdfium, session, 'cold-inspect', 'inspectPage', { pageIndex: 0 });
    assert.equal(coldInspect.ok, true, JSON.stringify(coldInspect.error));
    const cold = coldInspect.result.objects.find(object => object.textFrame === true && !object.nested);
    assert.ok(cold?.stableId && cold.paintedPageBounds);
    assert.deepEqual([cold.block.width, cold.block.height, cold.fontSize], [190, 22, 24]);
    const coldPreview = await request(api, pdfium, session, 'cold-preview', 'renderTextFrameDragPreview', {
      stableId: cold.stableId, pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
      rotation: 3, scale: 1, maxEdge: 2048, hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
    });
    assert.equal(coldPreview.ok, true, JSON.stringify(coldPreview.error));
    assert.ok(foregroundLineBands(coldPreview.result, coldInspect.result.rotation + 3) >= 3);
    assert.equal(session.revision, 0);
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
  }
});

test('scratch reflow previews narrower native wrapping without mutating the live moved frame', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, {
    payload: { bytes: await fixture(), requestedSessionId: 'reflow-import-proof', warmFidelityBaseline: false },
  });
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    const document = richDocument();
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'reflow-promote', revision: 0, payload: { commands: [{
        commandId: 'reflow-promote', type: 'text-block.replace', targetId: source.stableId,
        payload: { pageIndex: 0, sourceText: source.text, text: document.text,
          richTextDocument: document,
          block: { width: 190, height: 22, fontSize: 24, lineHeight: 1.2,
            align: 'left', verticalAlign: 'top', overflow: 'visible' } },
      }] },
    });
    const promoted = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === source.stableId);
    const matrix = [promoted.matrix.a, promoted.matrix.b, promoted.matrix.c,
      promoted.matrix.d, promoted.matrix.e + 31, promoted.matrix.f - 17];
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'reflow-move', revision: session.revision, payload: { commands: [{
        commandId: 'reflow-move', type: 'object.transform', targetId: source.stableId,
        payload: { pageIndex: 0, matrix },
      }] },
    });
    const movedInspection=api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const moved = movedInspection.objects.find(object => object.stableId === source.stableId);
    const placement={x:moved.pageBounds.left-movedInspection.pageBox.left,y:movedInspection.pageBox.top-moved.pageBounds.top,
      width:80,height:22};
    const revisionBefore = session.revision;
    const epochBefore = session.pageEpochs.get(0) || 0;
    const bindingsBefore = structuredClone([...session.bindings]);
    const complexBefore = structuredClone([...session.complexTexts]);
    const originalLoadMem=pdfium.FPDF_LoadMemDocument, originalLoadPage=pdfium.FPDF_LoadPage,
      originalGenerate=pdfium.FPDFPage_GenerateContent;
    const originalSave=pdfium.FPDF_SaveAsCopy, originalExtSave=pdfium.PDFiumExt_SaveAsCopy;
    let loadMemCalls=0, liveGenerateCalls=0, liveSaveCalls=0;
    pdfium.FPDF_LoadMemDocument=(...args)=>{loadMemCalls+=1;return originalLoadMem(...args);};
    const livePreviewPages=new Set();
    pdfium.FPDF_LoadPage=(documentHandle,...args)=>{const page=originalLoadPage(documentHandle,...args);
      if(documentHandle===session.documentHandle&&page)livePreviewPages.add(page);
      // Handles are heap addresses: a scratch page may receive the address of a
      // live page that has been closed in the meantime.
      else if(page)livePreviewPages.delete(page);
      return page;};
    const originalClosePage=pdfium.FPDF_ClosePage;
    pdfium.FPDF_ClosePage=(page,...args)=>{livePreviewPages.delete(page);return originalClosePage(page,...args);};
    pdfium.FPDFPage_GenerateContent=(page,...args)=>{
      // The scratch page may regenerate its own candidate; no operation may
      // regenerate the separately loaded live document page.
      if(livePreviewPages.has(page))liveGenerateCalls+=1;
      const result=originalGenerate(page,...args);
      return result;
    };
    pdfium.FPDF_SaveAsCopy=(documentHandle,...args)=>{
      if(documentHandle===session.documentHandle)liveSaveCalls+=1;
      return originalSave(documentHandle,...args);
    };
    if(originalExtSave)pdfium.PDFiumExt_SaveAsCopy=(documentHandle,...args)=>{
      if(documentHandle===session.documentHandle)liveSaveCalls+=1;
      return originalExtSave(documentHandle,...args);
    };
    const cancelledJobId = 'test:reflow-cancelled-before-start';
    const cancelled = await request(api, pdfium, session, 'cancel-reflow-before-start', 'cancelRender', {
      jobId: cancelledJobId,
    });
    assert.equal(cancelled.ok, true);
    await assert.rejects(
      () => request(api, pdfium, session, 'reflow-cancelled-before-start', 'renderTextFrameReflowPreview', {
        jobId: cancelledJobId, deadlineAt: Date.now() + 3_600_000,
        stableId: source.stableId, pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
        width: 80, height: 22, placement, rotation: 0, scale: 1, maxEdge: 512,
        hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
      }),
      error => error?.code === 'render-cancelled',
      'a cancellation recorded before queued work starts must prevent all preview setup',
    );
    const response = await request(api, pdfium, session, 'reflow-after-unsaved-move', 'renderTextFrameReflowPreview', {
        stableId: source.stableId, pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
        width: 80, height: 22, placement, rotation: 0, scale: 1, maxEdge: 512,
        hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
      });
    pdfium.FPDF_LoadMemDocument=originalLoadMem;
    pdfium.FPDF_LoadPage=originalLoadPage;
    pdfium.FPDF_ClosePage=originalClosePage;
    pdfium.FPDFPage_GenerateContent=originalGenerate;
    pdfium.FPDF_SaveAsCopy=originalSave;
    if(originalExtSave)pdfium.PDFiumExt_SaveAsCopy=originalExtSave;
    assert.equal(loadMemCalls,0,'preview must not reopen either live or scratch bytes');
    assert.equal(liveGenerateCalls,0);
    assert.equal(liveSaveCalls,0,'preview must serialize only its ephemeral scratch document');
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(response.result.previewKind, 'raster');
    assert.ok(response.result.foregroundPixels.byteLength > 0);
    assert.ok(response.result.backgroundPixels.byteLength > 0);
    assert.ok(response.result.reflow.block.contentHeight > moved.block.contentHeight,
      'the narrower candidate must produce a taller exact native wrapped layout');
    assert.ok(foregroundLineBands(response.result, 1) >= 1,
      'the narrower candidate raster must retain visible native glyph ink');
    assert.deepEqual(response.result.reflow.richTextDocument, moved.richTextDocument);
    assert.deepEqual(response.result.reflow.fontResourceHashes, moved.fontResourceHashes);
    assert.equal(response.result.reflow.block.width, 80);
    assert.equal(response.result.reflow.block.height, 22);
    assert.equal(session.revision, revisionBefore);
    assert.equal(session.pageEpochs.get(0), epochBefore);
    assert.deepEqual([...session.bindings], bindingsBefore);
    assert.deepEqual([...session.complexTexts], complexBefore);
    const after = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === source.stableId);
    assert.deepEqual(after.matrix, moved.matrix);
    assert.deepEqual(after.richTextDocument, moved.richTextDocument);
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

test('verified standard TextFrame supports an exact second-resize scratch reflow', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, {
    payload: { bytes: await fixture(), requestedSessionId: 'standard-frame-second-resize', warmFidelityBaseline: false },
  });
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    const text = 'STANDARD FRAME SECOND RESIZE WRAPS';
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'promote-standard-frame', revision: 0, payload: { commands: [{
        commandId: 'promote-standard-frame', type: 'text-block.replace', targetId: source.stableId,
        payload: { pageIndex: 0, sourceText: source.text, text,
          block: { width: 210, height: 28, fontSize: 24, lineHeight: 1.2,
            align: 'left', verticalAlign: 'top', overflow: 'visible' } },
      }] },
    });
    const coldBytes = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: { bytes: coldBytes, requestedSessionId: 'standard-frame-second-resize-cold', warmFidelityBaseline: false },
    });
    assert.equal(session.complexTexts.size, 0, 'cold admission must not rely on the warm standard-frame cache');
    const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const frame = inspected.objects.find(object => object.textFrame === true && !object.nested);
    assert.equal(frame?.textFrame, true);
    assert.equal(frame.complexText, false);
    assert.equal(session.complexTexts.size, 0, 'inspection alone must not manufacture warm standard-frame state');
    assert.equal(frame.fontSize, 24);
    const before = {
      revision: session.revision,
      epoch: session.pageEpochs.get(0) || 0,
      bindings: structuredClone([...session.bindings]),
      frames: structuredClone([...session.complexTexts]),
      matrix: structuredClone(frame.matrix),
    };
    const placement = {
      x: frame.pageBounds.left - inspected.pageBox.left,
      y: inspected.pageBox.top - frame.pageBounds.top,
      width: 76,
      height: 28,
    };
    const response = await request(api, pdfium, session, 'standard-frame-reflow', 'renderTextFrameReflowPreview', {
      stableId: frame.stableId, pageIndex: 0, pageEpoch: before.epoch,
      width: 76, height: 28, placement, rotation: 0, scale: 1, maxEdge: 512,
      hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
    });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(response.result.previewKind, 'raster');
    assert.equal(response.result.reflow.block.width, 76);
    assert.equal(response.result.reflow.block.fontSize, 24);
    assert.ok(response.result.reflow.lineCount > 1);
    assert.ok(response.result.foregroundPixels.some((value, index) => index % 4 === 3 && value > 0));
    assert.equal(session.revision, before.revision);
    assert.equal(session.pageEpochs.get(0), before.epoch);
    assert.deepEqual([...session.bindings], before.bindings);
    assert.deepEqual([...session.complexTexts], before.frames);
    const after = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === frame.stableId);
    assert.ok(after, 'the same cold-session binding must remain inspectable');
    assert.deepEqual(after.matrix, before.matrix);
    assert.equal(after.fontSize, 24);
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
  }
});

test('cold verified Multiply text frame returns identity-bound outline without rendering a background', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, {
    payload: { bytes: await fixture(), requestedSessionId: 'outline-fixture-authoring', warmFidelityBaseline: false },
  });
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    const document = richDocument();
    const block = { width: 190, height: 22, fontSize: 24, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'author-multiply-frame', revision: 0,
      payload: { commands: [{
        commandId: 'author-multiply-frame', type: 'text-block.replace', targetId: source.stableId,
        payload: { pageIndex: 0, sourceText: source.text, text: document.text, richTextDocument: document, block },
      }] },
    });
    const warm = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
    assert.ok(warm?.stableId && warm.nativeTypeName === 'form');
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    assert.ok(pageHandle);
    try {
      const frameHandle = pdfium.FPDFPage_GetObject(pageHandle, warm.objectIndex);
      assert.ok(frameHandle);
      pdfium.FPDFPageObj_SetBlendMode(frameHandle, 'Multiply');
      assert.equal(Boolean(pdfium.FPDFPage_GenerateContent(pageHandle)), true);
    } finally {
      pdfium.FPDF_ClosePage(pageHandle);
    }
    const multiplyBytes = api.saveDocument(pdfium, session.documentHandle);
    assert.match(Buffer.from(multiplyBytes).toString('latin1'), /\/BM\s*\/Multiply\b/,
      'cold fixture must serialize the real native Multiply graphics state');
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: { bytes: multiplyBytes, requestedSessionId: 'outline-cold-proof', warmFidelityBaseline: false },
    });
    const coldResponse = await request(api, pdfium, session, 'outline-cold-inspect', 'inspectPage', { pageIndex: 0 });
    assert.equal(coldResponse.ok, true, JSON.stringify(coldResponse.error));
    const cold = coldResponse.result.objects.find(object => object.textFrame && !object.nested);
    assert.ok(cold?.stableId, 'cold Multiply Form must retain strict text-frame verification');
    assert.equal(cold.nativeTypeName, 'form');
    assert.equal(cold.text, document.text);
    assert.deepEqual(cold.richTextDocument, warm.richTextDocument);
    assert.deepEqual(cold.block, warm.block);
    assert.deepEqual(cold.pageMatrix, warm.pageMatrix);
    assert.deepEqual(cold.paintedPageBounds, warm.paintedPageBounds);
    assert.deepEqual(cold.usedFontFamilies, warm.usedFontFamilies);
    assert.deepEqual(cold.usedFontResourceHashes, warm.usedFontResourceHashes);
    assert.equal(cold.opacity, warm.opacity);

    const nativeIsolation = pdfium.PDFiumExt_RenderPageObjectIsolation;
    const modes = [];
    pdfium.PDFiumExt_RenderPageObjectIsolation = (...args) => {
      modes.push(args.at(-1));
      return nativeIsolation(...args);
    };
    let executed;
    try {
      executed = await api.executeEngineSessionRequest(pdfium, {
        protocolVersion: 1, requestId: 'outline-preview', type: 'renderTextFrameDragPreview',
        sessionId: session.id, revision: session.revision, transactionId: null,
        payload: {
          stableId: cold.stableId, pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
          rotation: 0, scale: 1.5, maxEdge: 2048,
          hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
        },
      });
    } finally {
      pdfium.PDFiumExt_RenderPageObjectIsolation = nativeIsolation;
    }
    assert.equal(executed.response.ok, true, JSON.stringify(executed.response.error));
    const outline = executed.response.result;
    assert.equal(outline.previewKind, 'outline');
    assert.equal(outline.reason, 'backdrop-dependent-native-paint');
    assert.equal(outline.stableId, cold.stableId);
    assert.equal(outline.revision, session.revision);
    assert.equal(outline.pageEpoch, session.pageEpochs.get(0) || 0);
    assert.equal(outline.coordinateSpace, 'page-display-aabb');
    assert.ok(outline.bounds.width > 0 && outline.bounds.height > cold.block.height);
    assert.equal(outline.foregroundPixels, undefined);
    assert.equal(outline.backgroundPixels, undefined);
    assert.deepEqual(executed.transfer, [], 'outline must transfer no pixel buffers');
    assert.deepEqual(modes, [1], 'backdrop-dependent mode 1 refusal must prevent mode 2 background rendering');
    assert.equal(session.revision, 0);
    const after = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.stableId === cold.stableId);
    assert.deepEqual(after.pageMatrix, cold.pageMatrix);
    assert.deepEqual(after.paintedPageBounds, cold.paintedPageBounds);
    assert.equal(after.text, cold.text);
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
  }
});
