import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, renderSessionAnnotationPreview, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) },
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

test('explicit transparent FreeText colors produce a borderless native AP and cold preview', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL(
    '../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url,
  )) });
  pdfium.PDFiumExt_Init();
  const source = await PDFDocument.create();
  source.addPage([420, 300]);
  let session = api.openEngineSession(pdfium, { payload: {
    bytes: new Uint8Array(await source.save({ useObjectStreams: false })),
    requestedSessionId: 'transparent-freetext', warmFidelityBaseline: false,
  } });
  try {
    const inserted = await api.applySessionTransaction(pdfium, session, { transactionId: 'insert', revision: 0,
      payload: { commands: [{ commandId: 'insert', type: 'annotation.set', targetId: 'signature', payload: {
        pageIndex: 0, subtypeName: 'freetext', contents: 'BORDERLESS SIGNATURE',
        // Give the two 34pt lines room: a glyph clipped by a 60pt-high frame
        // touches its edge too, but is not evidence of an unwanted border.
        bounds: { left: 80, bottom: 120, right: 340, top: 240 },
        fontFamily: 5, fontSize: 34, fontColor: '#111111',
        backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0,
      } }, { commandId: 'painted', type: 'annotation.set', targetId: 'painted-signature', payload: {
        pageIndex: 0, subtypeName: 'freetext', contents: 'PAINTED SIGNATURE',
        bounds: { left: 80, bottom: 40, right: 340, top: 100 },
        fontFamily: 5, fontSize: 34, fontColor: '#111111',
        backgroundColor: '#ffff00', borderColor: '#ff0000', borderWidth: 2,
      } }] } });
    assert.equal(inserted.effects[0].appearanceTextOverflow, false);
    const nativePage = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    assert.ok(nativePage);
    const nativeSignature = pdfium.FPDFPage_GetAnnot(
      nativePage, session.annotationBindings.get('signature').annotationIndex,
    );
    assert.equal(pdfium.EPDFAnnot_RemoveFreeTextAppearanceObject(nativeSignature, -1), false,
      'The native extension rejects a negative AP object index.');
    assert.equal(pdfium.EPDFAnnot_RemoveFreeTextAppearanceObject(nativeSignature, 999), false,
      'The native extension rejects an out-of-range AP object index.');
    const nonFreeText = pdfium.FPDFPage_CreateAnnot(nativePage, 13);
    assert.ok(nonFreeText);
    assert.equal(pdfium.EPDFAnnot_RemoveFreeTextAppearanceObject(nonFreeText, 0), false,
      'The native extension is strictly limited to FreeText annotations.');
    pdfium.FPDFPage_CloseAnnot(nonFreeText);
    assert.equal(pdfium.FPDFPage_RemoveAnnot(nativePage, pdfium.FPDFPage_GetAnnotCount(nativePage) - 1), true);
    pdfium.FPDFPage_CloseAnnot(nativeSignature);
    pdfium.FPDF_ClosePage(nativePage);
    const preview = api.renderSessionAnnotationPreview(pdfium, session, {
      stableId: 'signature', pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
      annotationIndex: session.annotationBindings.get('signature').annotationIndex, maxEdge: 512,
    });
    const alpha = (x, y) => preview.pixels[(y * preview.width + x) * 4 + 3];
    for (let x = 0; x < preview.width; x += 1) {
      assert.equal(alpha(x, 0), 0); assert.equal(alpha(x, preview.height - 1), 0);
    }
    for (let y = 0; y < preview.height; y += 1) {
      assert.equal(alpha(0, y), 0); assert.equal(alpha(preview.width - 1, y), 0);
    }
    let visibleTextPixels = 0;
    for (let y = 4; y < preview.height - 4; y += 1) for (let x = 4; x < preview.width - 4; x += 1) {
      const offset = (y * preview.width + x) * 4;
      if (preview.pixels[offset + 3] > 128 && preview.pixels[offset] < 96 &&
          preview.pixels[offset + 1] < 96 && preview.pixels[offset + 2] < 96) visibleTextPixels += 1;
    }
    const opaquePixels = [...Array(preview.width * preview.height).keys()]
      .filter(index => preview.pixels[index * 4 + 3] > 128).length;
    assert.ok(visibleTextPixels > 100,
      `The borderless preview still paints visible opaque text (dark=${visibleTextPixels}, opaque=${opaquePixels}).`);
    const paintedBinding = session.annotationBindings.get('painted-signature');
    const painted = api.renderSessionAnnotationPreview(pdfium, session, {
      stableId: 'painted-signature', pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
      annotationIndex: paintedBinding.annotationIndex, maxEdge: 512,
    });
    assert.ok([...Array(painted.width).keys()].some(x => painted.pixels[x * 4 + 3] > 128),
      'An explicit nontransparent border remains visible.');
    const bytes = api.saveDocument(pdfium, session.documentHandle);
    const parsed = await PDFDocument.load(bytes);
    const annots = parsed.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    const annotation = annots.lookup(0, PDFDict);
    assert.equal(annotation.get(PDFName.of('Border'))?.toString(), '[ 0 0 0 ]');
    const appearance = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    assert.ok(appearance instanceof PDFRawStream);
    const resources = appearance.dict.lookup(PDFName.of('Resources'), PDFDict);
    const fonts = resources?.lookup(PDFName.of('Font'), PDFDict);
    assert.ok(fonts instanceof PDFDict && fonts.entries().length >= 1,
      'In-place path removal preserves the generated AP font resource dictionary.');
    const operators = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
    assert.match(operators, /BT[\s\S]*(?:Tj|TJ)/u, 'The native AP retains its visible text paint program.');
    assert.doesNotMatch(operators, /re\s+[-+\d.]+\s+[-+\d.]+\s+[-+\d.]+\s+[-+\d.]+\s+re\s+f\*/u,
      'The generated transparent fallback ring is absent from the persisted AP.');
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: {
      bytes, requestedSessionId: 'transparent-freetext-cold', warmFidelityBaseline: false,
      bindingSeeds: [
        { stableId: 'signature', pageIndex: 0, annotationIndex: 0, kind: 'annotation' },
        { stableId: 'painted-signature', pageIndex: 0, annotationIndex: 1, kind: 'annotation' },
      ],
    } });
    const cold = api.renderSessionAnnotationPreview(pdfium, session, {
      stableId: 'signature', pageIndex: 0, pageEpoch: 0, annotationIndex: 0, maxEdge: 512,
    });
    const coldAlpha = (x, y) => cold.pixels[(y * cold.width + x) * 4 + 3];
    assert.ok([...Array(cold.width).keys()].every(x => coldAlpha(x, 0) === 0 && coldAlpha(x, cold.height - 1) === 0));
    assert.ok([...Array(cold.height).keys()].every(y => coldAlpha(0, y) === 0 && coldAlpha(cold.width - 1, y) === 0));
    assert.ok(cold.pixels.some((value, index) => index % 4 === 3 && value > 128),
      'Cold preview keeps visible glyph pixels while suppressing only the generated zero-width ring.');
    const coldPainted = api.renderSessionAnnotationPreview(pdfium, session, {
      stableId: 'painted-signature', pageIndex: 0, pageEpoch: 0, annotationIndex: 1, maxEdge: 512,
    });
    assert.ok([...Array(coldPainted.width).keys()].some(x => coldPainted.pixels[x * 4 + 3] > 128));
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});
