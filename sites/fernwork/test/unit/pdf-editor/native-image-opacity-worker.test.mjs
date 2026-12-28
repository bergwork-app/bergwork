import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function worker(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url), source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,fidelityBaselineYieldChannel};`, resolveDir: dirname(filename), sourcefile: filename },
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

async function fixture() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([120, 60]);
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lW1Z4QAAAABJRU5ErkJggg==', 'base64',
  ));
  const image = await pdf.embedPng(png);
  const state = pdf.context.register(pdf.context.obj({ Type: 'ExtGState', ca: .4, CA: .8, BM: 'Multiply' }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Shared: image.ref }, ExtGState: { State: state } }));
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream([
    'q /State gs 30 0 0 30 10 15 cm /Shared Do Q',
    'q /State gs 30 0 0 30 70 15 cm /Shared Do Q',
  ].join('\n'))));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function imageStreams(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return [...pdf.context.enumerateIndirectObjects()]
    .map(([, value]) => value)
    .filter(value => value instanceof PDFRawStream && value.dict.get(PDFName.of('Subtype'))?.toString() === '/Image')
    .map(stream => ({ raw: digest(stream.contents), decoded: digest(decodePDFRawStream(stream).decode()) }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

const open = (api, pdfium, bytes, id) => api.openEngineSession(pdfium, {
  payload: { bytes, pageIds: ['page'], requestedSessionId: id },
});
const images = (api, pdfium, session) => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
  .filter(object => !object.nested && object.typeName === 'image');
async function apply(api, pdfium, session, object, payload, id) {
  await api.applySessionTransaction(pdfium, session, {
    transactionId: id, revision: session.revision,
    payload: { commands: [{ commandId: id, type: 'object.set-properties', targetId: object.stableId,
      payload: { pageIndex: 0, objectIndex: object.objectIndex, bindingFingerprint: object.bindingFingerprint, ...payload } }] },
  });
  return images(api, pdfium, session);
}

function renderedSamples(pdfium, session) {
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  assert.ok(page, 'image page did not open for raster proof');
  const bitmap = pdfium.FPDFBitmap_Create(120, 60, 1);
  assert.ok(bitmap, 'image raster bitmap allocation failed');
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, 120, 60, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, 120, 60, 0, 0);
    const stride = Number(pdfium.FPDFBitmap_GetStride(bitmap));
    const pointer = Number(pdfium.FPDFBitmap_GetBuffer(bitmap));
    const sample = (x, y) => Array.from(pdfium.pdfium.HEAPU8.subarray(
      pointer + y * stride + x * 4, pointer + y * stride + x * 4 + 4,
    ));
    return { target: sample(25, 30), sibling: sample(85, 30) };
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
  }
}

test('image native channel lifecycle preserves image and SMask bytes while legacy scalar remains isolated bitmap baking', async t => {
  const api = await worker(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const source = await fixture(), sourceImages = await imageStreams(source);
  assert.equal(sourceImages.length, 2, 'fixture needs intrinsic RGB plus SMask image streams');
  let session = open(api, pdfium, source, 'native-image-alpha');
  try {
    let [target, sibling] = images(api, pdfium, session);
    assert.deepEqual([target.fillOpacity, target.strokeOpacity], [Math.fround(.4), Math.fround(.8)]);
    const siblingId = sibling.stableId;
    const baselineRaster = renderedSamples(pdfium, session);

    [target, sibling] = await apply(api, pdfium, session, target,
      { opacityChannels: { fill: .35, stroke: .35 } }, 'native-35');
    assert.deepEqual([target.fillOpacity, target.strokeOpacity], [Math.fround(.35), Math.fround(.35)]);
    assert.deepEqual([sibling.fillOpacity, sibling.strokeOpacity], [Math.fround(.4), Math.fround(.8)]);
    assert.equal(sibling.stableId, siblingId);
    const changedRaster = renderedSamples(pdfium, session);
    assert.notDeepEqual(changedRaster.target, baselineRaster.target, 'native .35 did not change target pixels');
    assert.deepEqual(changedRaster.sibling, baselineRaster.sibling, 'native .35 changed sibling pixels');
    let saved = api.saveDocument(pdfium, session.documentHandle);
    assert.deepEqual(await imageStreams(saved), sourceImages, 'native alpha rewrote intrinsic RGB or SMask bytes');

    api.closeEngineSession(pdfium, session); session = open(api, pdfium, saved, 'native-image-alpha-cold');
    [target, sibling] = images(api, pdfium, session);
    assert.deepEqual([target.fillOpacity, target.strokeOpacity], [Math.fround(.35), Math.fround(.35)]);
    assert.deepEqual(renderedSamples(pdfium, session), changedRaster, 'native .35 raster changed after cold reopen');
    [target, sibling] = await apply(api, pdfium, session, target,
      { opacityChannels: { fill: .4, stroke: .8 } }, 'native-split-inverse');
    assert.deepEqual([target.fillOpacity, target.strokeOpacity], [Math.fround(.4), Math.fround(.8)]);
    [target, sibling] = await apply(api, pdfium, session, target,
      { opacityChannels: { fill: 0, stroke: 0 } }, 'native-zero');
    assert.deepEqual([target.fillOpacity, target.strokeOpacity], [0, 0]);
    const zeroRaster = renderedSamples(pdfium, session);
    assert.deepEqual(zeroRaster.target, [255, 255, 255, 255], 'zero opacity target is still painted');
    assert.deepEqual(zeroRaster.sibling, baselineRaster.sibling, 'zero opacity changed sibling pixels');
    [target, sibling] = await apply(api, pdfium, session, target,
      { opacityChannels: { fill: .4, stroke: .8 } }, 'native-zero-inverse');
    saved = api.saveDocument(pdfium, session.documentHandle);
    assert.deepEqual(await imageStreams(saved), sourceImages, 'native inverse lifecycle changed image streams');
    api.closeEngineSession(pdfium, session); session = open(api, pdfium, saved, 'native-image-alpha-restored');
    [target, sibling] = images(api, pdfium, session);
    assert.deepEqual([target.fillOpacity, target.strokeOpacity], [Math.fround(.4), Math.fround(.8)]);
    assert.deepEqual([sibling.fillOpacity, sibling.strokeOpacity], [Math.fround(.4), Math.fround(.8)]);
    assert.deepEqual(renderedSamples(pdfium, session), baselineRaster, 'inverse did not restore baseline pixels cold');

    // Historical journal payload: scalar image opacity intentionally keeps the
    // immutable bitmap-alpha route. Copy-on-write must isolate the sibling.
    [target, sibling] = await apply(api, pdfium, session, target, { opacity: .35 }, 'legacy-scalar-35');
    const legacySaved = api.saveDocument(pdfium, session.documentHandle);
    assert.notDeepEqual(await imageStreams(legacySaved), sourceImages, 'legacy scalar no longer baked image alpha');
    assert.deepEqual([sibling.fillOpacity, sibling.strokeOpacity], [Math.fround(.4), Math.fround(.8)],
      'legacy scalar changed the shared sibling graphics state');
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});
