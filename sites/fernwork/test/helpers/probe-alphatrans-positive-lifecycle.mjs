import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const repository = new URL('../', import.meta.url);
const fixtureUrl = new URL('../fixtures/mandatory-pdf-corpus/alphatrans.pdf', import.meta.url);
const workerUrl = new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const wasmUrl = new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function loadWorker() {
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, saveDocument, renderSessionPage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), module, module.exports, filename, dirname(filename),
  );
  return module.exports;
}

const finiteBounds = object => object?.bounds &&
  ['left', 'bottom', 'right', 'top'].every(key => Number.isFinite(object.bounds[key]));
const shifted = bounds => ({ left: bounds.left + 6, right: bounds.right + 6,
  bottom: bounds.bottom + 4, top: bounds.top + 4 });
const locator = object => ({ pageIndex: 0, objectIndex: object.objectIndex,
  bindingFingerprint: object.bindingFingerprint });

async function render(api, pdfium, session, jobId) {
  const value = await api.renderSessionPage(pdfium, session, {
    pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0, scale: 1, jobId,
  });
  return { width: value.width, height: value.height, pixels: value.pixels.slice(), hash: sha256(value.pixels) };
}

function outsideTargetPixelsEqual(before, after, oldBounds, newBounds, pageHeight) {
  assert.equal(after.width, before.width); assert.equal(after.height, before.height);
  const left = Math.floor(Math.min(oldBounds.left, newBounds.left)) - 2;
  const right = Math.ceil(Math.max(oldBounds.right, newBounds.right)) + 2;
  const top = Math.floor(pageHeight - Math.max(oldBounds.top, newBounds.top)) - 2;
  const bottom = Math.ceil(pageHeight - Math.min(oldBounds.bottom, newBounds.bottom)) + 2;
  let compared = 0;
  for (let y = 0; y < before.height; y += 1) for (let x = 0; x < before.width; x += 1) {
    if (x >= left && x <= right && y >= top && y <= bottom) continue;
    const offset = (y * before.width + x) * 4;
    for (let channel = 0; channel < 4; channel += 1) assert.equal(after.pixels[offset + channel], before.pixels[offset + channel],
      `non-target raster changed at ${x},${y}, channel ${channel}`);
    compared += 1;
  }
  assert.ok(compared > before.width * before.height * .25, 'outside-target raster comparison was not meaningful');
  return compared;
}

async function applyTransform(api, pdfium, session, target, bounds, id) {
  return api.applySessionTransaction(pdfium, session, {
    revision: session.revision, transactionId: id,
    payload: { commands: [{ commandId: `${id}-command`, type: 'object.transform',
      targetId: target.stableId, payload: { ...locator(target), bounds } }], resourceHashes: [] },
  });
}

async function lifecycle(api, pdfium, source, kind) {
  let session = api.openEngineSession(pdfium, { payload: { bytes: source.slice(), pageIds: ['alphatrans-page'], requestedSessionId: `alpha-${kind}` } });
  try {
    const objects = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
    const target = kind === 'text'
      ? objects.find(object => object.typeName === 'text' && object.hasTransparency === false && finiteBounds(object))
      : objects.filter(object => object.typeName === 'image' && finiteBounds(object))
        .sort((a, b) => Math.abs((b.bounds.right-b.bounds.left)*(b.bounds.top-b.bounds.bottom)) - Math.abs((a.bounds.right-a.bounds.left)*(a.bounds.top-a.bounds.bottom)))[0];
    assert.ok(target, `no ${kind} target`);
    const originalBounds = { ...target.bounds }, movedBounds = shifted(originalBounds);
    const originalHandle = session.documentHandle;
    const baselineBytes = api.saveDocument(pdfium, session.documentHandle);
    const baseline = await render(api, pdfium, session, `${kind}-baseline`);
    const dimensionPage = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const pageHeight = Number(pdfium.FPDF_GetPageHeightF(dimensionPage));
    pdfium.FPDF_ClosePage(dimensionPage);

    const forward = await applyTransform(api, pdfium, session, target, movedBounds, `${kind}-forward`);
    assert.equal(forward.committedRevision, 1); assert.equal(session.documentHandle, originalHandle);
    const forwardObject = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.stableId === target.stableId);
    for (const key of ['left', 'bottom', 'right', 'top']) {
      assert.ok(Math.abs(forwardObject.bounds[key] - movedBounds[key]) < 0.001,
        `${kind} forward ${key} differs: ${forwardObject.bounds[key]} vs ${movedBounds[key]}`);
    }
    const forwardRender = await render(api, pdfium, session, `${kind}-forward-render`);
    const outsidePixels = outsideTargetPixelsEqual(baseline, forwardRender, originalBounds, movedBounds, pageHeight);
    const forwardBytes = api.saveDocument(pdfium, session.documentHandle);

    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: forwardBytes.slice(), pageIds: ['alphatrans-page'], requestedSessionId: `alpha-${kind}-cold` } });
    const coldObjects = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects;
    const coldTarget = coldObjects.find(object => object.typeName === kind && finiteBounds(object) &&
      Math.abs(object.bounds.left - movedBounds.left) < .01 && Math.abs(object.bounds.bottom - movedBounds.bottom) < .01);
    assert.ok(coldTarget, `${kind} cold target did not retain moved bounds`);
    const coldRender = await render(api, pdfium, session, `${kind}-cold-render`);
    assert.equal(coldRender.hash, forwardRender.hash, `${kind} cold raster differs from committed forward raster`);

    await applyTransform(api, pdfium, session, coldTarget, originalBounds, `${kind}-inverse`);
    const inverse = await render(api, pdfium, session, `${kind}-inverse-render`);
    assert.equal(inverse.hash, baseline.hash, `${kind} inverse did not restore exact baseline raster`);
    const inverseBytes = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: inverseBytes.slice(), pageIds: ['alphatrans-page'], requestedSessionId: `alpha-${kind}-inverse-cold` } });
    const inverseCold = await render(api, pdfium, session, `${kind}-inverse-cold-render`);
    assert.equal(inverseCold.hash, baseline.hash, `${kind} inverse cold raster differs from baseline`);
    return { kind, originalHandleStable: true, baselineBytes: baselineBytes.byteLength,
      forwardBytes: forwardBytes.byteLength, inverseBytes: inverseBytes.byteLength,
      baselineRaster: baseline.hash, forwardRaster: forwardRender.hash, outsidePixels,
      inverseRaster: inverse.hash, inverseColdRaster: inverseCold.hash,
      originalBounds, movedBounds, sourceObjects: objects.length, coldObjects: coldObjects.length };
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); }
}

export async function probeAlphatransPositiveLifecycle() {
const source = new Uint8Array(await readFile(fixtureUrl));
assert.equal(source.byteLength, 16910); assert.equal(sha256(source), '234c0ab8e9458f4d17133b08d2b66170eeb92be2a80e1508aa5117a2bf568f63');
const api = await loadWorker();
const pdfium = await api.init({ wasmBinary: await readFile(wasmUrl) }); pdfium.PDFiumExt_Init();
try {
  const results = [];
  for (const kind of ['text', 'image']) results.push(await lifecycle(api, pdfium, source, kind));
  return { ok: true, sourceSha256: sha256(source), results };
} finally {
  pdfium.FPDF_DestroyLibrary();
  api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close();
} }
