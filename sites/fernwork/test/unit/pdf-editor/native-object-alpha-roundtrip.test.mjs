import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function worker(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,fidelityBaselineYieldChannel};`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename),
  );
  t.after(() => { module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}

async function fixture({ clipShading = true } = {}) {
  const pdf = await PDFDocument.create(), ctx = pdf.context;
  const gs = ctx.register(ctx.obj({ Type: 'ExtGState', ca: .4, CA: .8, BM: 'Multiply' }));
  const siblingGs = ctx.register(ctx.obj({ Type: 'ExtGState', ca: .3, CA: .6, BM: 'Normal' }));
  const p0 = pdf.addPage([260, 140]);
  p0.node.set(PDFName.of('Resources'), ctx.obj({ ExtGState: { GS0: gs, GS1: siblingGs } }));
  p0.node.addContentStream(ctx.register(ctx.flateStream('q /GS0 gs .1 .2 .3 .4 k 20 30 80 40 re B Q q /GS1 gs 0 1 0 rg 140 30 60 40 re f Q')));
  const p1 = pdf.addPage([260, 140]), font = await pdf.embedFont(StandardFonts.Helvetica);
  p1.node.set(PDFName.of('Resources'), ctx.obj({ ExtGState: { GS0: gs, GS1: siblingGs }, Font: { F1: font.ref } }));
  p1.node.addContentStream(ctx.register(ctx.flateStream('/GS0 gs BT /F1 24 Tf 1 0 0 1 20 60 Tm (ALPHA) Tj ET q /GS1 gs 0 1 0 rg 160 30 40 30 re f Q')));
  const p2 = pdf.addPage([260, 140]);
  const form = ctx.register(ctx.flateStream('0 0 1 rg 0 0 80 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 40], Resources: {} }));
  const siblingForm = ctx.register(ctx.flateStream('0 1 0 rg 0 0 40 30 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 30], Resources: {} }));
  p2.node.set(PDFName.of('Resources'), ctx.obj({ ExtGState: { GS0: gs, GS1: siblingGs }, XObject: { Fm0: form, Fm1: siblingForm } }));
  p2.node.addContentStream(ctx.register(ctx.flateStream('/GS0 gs q 1 0 0 1 20 30 cm /Fm0 Do Q /GS1 gs q 1 0 0 1 160 30 cm /Fm1 Do Q')));
  const p3 = pdf.addPage([260, 140]), fn = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }));
  const shading = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [0, 0, 100, 0], Function: fn, Extend: [true, true] }));
  p3.node.set(PDFName.of('Resources'), ctx.obj({ ExtGState: { GS0: gs, GS1: siblingGs }, Shading: { Sh0: shading } }));
  // A production shading has an explicit finite clip. An unbounded axial
  // shading legitimately fails the worker's exact regeneration raster guard.
  p3.node.addContentStream(ctx.register(ctx.flateStream(clipShading
    ? 'q 20 30 100 40 re W n /GS0 gs /Sh0 sh Q q /GS1 gs 0 1 0 rg 160 30 40 30 re f Q'
    : '/GS0 gs /Sh0 sh q /GS1 gs 0 1 0 rg 160 30 40 30 re f Q')));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const open = (api, pdfium, bytes, id) => api.openEngineSession(pdfium, { payload: { bytes, pageIds: ['p0', 'p1', 'p2', 'p3'], requestedSessionId: id } });
const topObject = (api, pdfium, session, pageIndex) => api.inspectSessionPage(pdfium, session, { pageIndex }).objects.find(object => !object.nested);
const command = (object, pageIndex, payload, id) => ({ commandId: id, type: 'object.set-properties', targetId: object.stableId, payload: { pageIndex, objectIndex: object.objectIndex, bindingFingerprint: object.bindingFingerprint, ...payload } });
async function apply(api, pdfium, session, object, pageIndex, payload, id) {
  await api.applySessionTransaction(pdfium, session, { transactionId: id, revision: session.revision, payload: { commands: [command(object, pageIndex, payload, id)] } });
  return topObject(api, pdfium, session, pageIndex);
}
async function applyStablePureOpacity(api, pdfium, session, object, pageIndex, payload, id) {
  assert.deepEqual(Object.keys(payload).sort(), [
    ...(Object.hasOwn(payload, 'opacity') ? ['opacity'] : ['opacityChannels']),
    'semanticSourceId',
  ].sort(), 'pure UI opacity payload unexpectedly contains native locator metadata');
  await api.applySessionTransaction(pdfium, session, {
    transactionId: id,
    revision: session.revision,
    payload: { commands: [{
      commandId: id,
      type: 'object.set-properties',
      targetId: object.stableId,
      payload,
    }] },
  });
  return topObject(api, pdfium, session, pageIndex);
}

test('native scalar alpha keeps the live handle and survives cold export for text, path, Form and Shading', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  for (const pageIndex of [0, 1, 2, 3]) {
    let bytes = await fixture();
    let session = open(api, pdfium, bytes, `alpha-${pageIndex}`);
    try {
      const before = topObject(api, pdfium, session, pageIndex), handle = session.documentHandle;
      assert.equal(before.opacityChannelsSupported, true, JSON.stringify(before));
      let after;
      try {
        after = await apply(api, pdfium, session, before, pageIndex, { opacity: .7 }, `set-${pageIndex}`);
      } catch (error) {
        throw new Error(`page ${pageIndex} ${before.typeName} scalar opacity rejected: ${error.message}; safety=${JSON.stringify([...session.contentGenerationSafety.entries()])}`, { cause: error });
      }
      assert.equal(session.documentHandle, handle, 'normal opacity commit swapped the live document');
      assert.ok(Math.abs(after.fillOpacity - Math.fround(.7)) < 1e-6);
      assert.ok(Math.abs(after.strokeOpacity - Math.fround(.7)) < 1e-6);
      bytes = api.saveDocument(pdfium, session.documentHandle);
      api.closeEngineSession(pdfium, session); session = open(api, pdfium, bytes, `alpha-${pageIndex}-cold`);
      const cold = topObject(api, pdfium, session, pageIndex);
      assert.ok(Math.abs(cold.fillOpacity - Math.fround(.7)) < 1e-6, JSON.stringify(cold));
      assert.ok(Math.abs(cold.strokeOpacity - Math.fround(.7)) < 1e-6, JSON.stringify(cold));
    } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); }
  }
  pdfium.FPDF_DestroyLibrary();
});

test('zero opacity remains bound and inspectable through full, exact inverse and cold reopen for text, path, Form and Shading', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  for (const pageIndex of [0, 1, 2, 3]) {
    let session = open(api, pdfium, await fixture(), `zero-alpha-${pageIndex}`);
    try {
      const initial = api.inspectSessionPage(pdfium, session, { pageIndex }).objects.filter(object => !object.nested);
      assert.ok(initial.length >= 2, `page ${pageIndex} needs an independent sibling`);
      const before = initial[0], sibling = initial[1], handle = session.documentHandle;
      assert.ok(session.bindings.get(before.stableId), `${before.typeName} has no initial stable binding`);
      let current = await apply(api, pdfium, session, before, pageIndex, { opacity: 0 }, `zero-${pageIndex}`);
      assert.equal(session.documentHandle, handle);
      assert.equal(current.stableId, before.stableId);
      assert.equal(current.fillOpacity, 0); assert.equal(current.strokeOpacity, 0);
      assert.ok(session.bindings.get(before.stableId), `${before.typeName} lost its binding at zero`);
      assert.ok(current.bounds && Object.values(current.bounds).every(Number.isFinite), `${before.typeName} lost projection bounds at zero`);
      let siblingCurrent = api.inspectSessionPage(pdfium, session, { pageIndex }).objects.find(object => object.stableId === sibling.stableId);
      assert.equal(siblingCurrent.fillOpacity, sibling.fillOpacity); assert.equal(siblingCurrent.strokeOpacity, sibling.strokeOpacity);

      current = await apply(api, pdfium, session, current, pageIndex, { opacity: 1 }, `full-${pageIndex}`);
      assert.equal(session.documentHandle, handle);
      assert.equal(current.stableId, before.stableId);
      assert.equal(current.fillOpacity, 1); assert.equal(current.strokeOpacity, 1);
      current = await apply(api, pdfium, session, current, pageIndex, {
        opacityChannels: { fill: before.fillOpacity, stroke: before.strokeOpacity },
      }, `inverse-${pageIndex}`);
      assert.equal(current.stableId, before.stableId);
      assert.equal(current.fillOpacity, before.fillOpacity); assert.equal(current.strokeOpacity, before.strokeOpacity);

      const exported = api.saveDocument(pdfium, session.documentHandle);
      api.closeEngineSession(pdfium, session);
      session = open(api, pdfium, exported, `zero-alpha-${pageIndex}-cold`);
      const coldObjects = api.inspectSessionPage(pdfium, session, { pageIndex }).objects.filter(object => !object.nested);
      const cold = coldObjects.find(object => object.stableId === before.stableId);
      siblingCurrent = coldObjects.find(object => object.stableId === sibling.stableId);
      assert.ok(cold && session.bindings.get(before.stableId), `${before.typeName} did not recover its stable binding cold`);
      assert.equal(cold.fillOpacity, before.fillOpacity); assert.equal(cold.strokeOpacity, before.strokeOpacity);
      assert.ok(siblingCurrent, `${before.typeName} sibling disappeared cold`);
      assert.equal(siblingCurrent.fillOpacity, sibling.fillOpacity); assert.equal(siblingCurrent.strokeOpacity, sibling.strokeOpacity);
    } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); }
  }
  pdfium.FPDF_DestroyLibrary();
});

test('split float channels invert and redo exactly without changing CMYK, Multiply, or sibling', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = open(api, pdfium, await fixture(), 'split-alpha');
  try {
    const before = topObject(api, pdfium, session, 0), handle = session.documentHandle;
    const siblingBefore = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => !object.nested && object.stableId !== before.stableId);
    assert.ok(Math.abs(before.fillOpacity - Math.fround(.4)) < 1e-6);
    assert.ok(Math.abs(before.strokeOpacity - Math.fround(.8)) < 1e-6);
    const fill = Math.fround(.700001), stroke = Math.fround(.700002);
    assert.notEqual(fill, stroke);
    let current = await apply(api, pdfium, session, before, 0, { opacityChannels: { fill, stroke } }, 'forward');
    assert.equal(session.documentHandle, handle);
    assert.equal(current.fillOpacity, fill); assert.equal(current.strokeOpacity, stroke);
    current = await apply(api, pdfium, session, current, 0, { opacityChannels: { fill: before.fillOpacity, stroke: before.strokeOpacity } }, 'inverse');
    assert.equal(current.fillOpacity, before.fillOpacity); assert.equal(current.strokeOpacity, before.strokeOpacity);
    current = await apply(api, pdfium, session, current, 0, { opacityChannels: { fill, stroke } }, 'redo');
    assert.equal(current.fillOpacity, fill); assert.equal(current.strokeOpacity, stroke);
    const exported = api.saveDocument(pdfium, session.documentHandle);
    const parsed = await PDFDocument.load(exported, { updateMetadata: false }), resources = parsed.getPage(0).node.Resources();
    const states = resources.lookup(PDFName.of('ExtGState'), PDFDict).values().map(value => parsed.context.lookup(value, PDFDict));
    assert.ok(states.some(state => state.get(PDFName.of('BM'))?.toString() === '/Multiply'), 'Multiply blend mode was lost');
    const contentValue = parsed.getPage(0).node.lookup(PDFName.of('Contents'));
    const contentStreams = contentValue instanceof PDFArray
      ? contentValue.asArray().map(value => parsed.context.lookup(value, PDFRawStream))
      : [parsed.context.lookup(contentValue, PDFRawStream)];
    const content = contentStreams.map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join('\n');
    assert.match(content, /\.1(?:0+\d*)?\s+\.2(?:0+\d*)?\s+\.3(?:0+\d*)?\s+\.4(?:0+\d*)?\s+k/u,
      'opacity-only edit changed DeviceCMYK components/operator');
    api.closeEngineSession(pdfium, session); session = open(api, pdfium, exported, 'split-alpha-cold');
    const cold = topObject(api, pdfium, session, 0);
    assert.equal(cold.fillOpacity, fill); assert.equal(cold.strokeOpacity, stroke);
    const siblingCold = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => !object.nested && object.stableId !== cold.stableId);
    assert.equal(siblingCold.fillOpacity, siblingBefore.fillOpacity); assert.equal(siblingCold.strokeOpacity, siblingBefore.strokeOpacity);
    const recolored = await apply(api, pdfium, session, cold, 0, { fillColor: [25, 50, 75, 128] }, 'fill-only');
    assert.ok(Math.abs(recolored.fillOpacity - 128 / 255) < 1e-6, JSON.stringify(recolored));
    assert.equal(recolored.strokeOpacity, stroke, 'fill-only color edit changed unrelated stroke alpha');
    const recoloredBytes = api.saveDocument(pdfium, session.documentHandle);
    const recoloredPdf = await PDFDocument.load(recoloredBytes, { updateMetadata: false });
    const recoloredStates = recoloredPdf.getPage(0).node.Resources().lookup(PDFName.of('ExtGState'), PDFDict).values()
      .map(value => recoloredPdf.context.lookup(value, PDFDict));
    assert.ok(recoloredStates.some(state => state.get(PDFName.of('BM'))?.toString() === '/Multiply'),
      'fill-only color edit reset Multiply blend mode');
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary(); }
});

test('color-only Path and Text edits preserve independent native alpha through inverse and cold reopen', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const asHex = color => `#${[color.r, color.g, color.b]
    .map(value => Math.round(Number(value)).toString(16).padStart(2, '0')).join('')}`;
  for (const pageIndex of [0, 1]) {
    let session = open(api, pdfium, await fixture(), `color-alpha-${pageIndex}`);
    try {
      const before = topObject(api, pdfium, session, pageIndex);
      assert.ok(['path', 'text'].includes(before.typeName), JSON.stringify(before));
      assert.deepEqual([before.fillOpacity, before.strokeOpacity], [Math.fround(.4), Math.fround(.8)]);
      let current = await apply(api, pdfium, session, before, pageIndex, {
        fillColor: '#19324b', strokeColor: '#6e5a46', preserveOpacityChannels: true,
      }, `color-forward-${pageIndex}`);
      assert.deepEqual([current.fillColor.r, current.fillColor.g, current.fillColor.b], [25, 50, 75]);
      assert.deepEqual([current.strokeColor.r, current.strokeColor.g, current.strokeColor.b], [110, 90, 70]);
      assert.deepEqual([current.fillOpacity, current.strokeOpacity], [before.fillOpacity, before.strokeOpacity],
        `${before.typeName} color-only forward reset native alpha`);

      current = await apply(api, pdfium, session, current, pageIndex, {
        fillColor: asHex(before.fillColor), strokeColor: asHex(before.strokeColor), preserveOpacityChannels: true,
      }, `color-inverse-${pageIndex}`);
      assert.deepEqual([current.fillOpacity, current.strokeOpacity], [before.fillOpacity, before.strokeOpacity],
        `${before.typeName} color-only inverse reset native alpha`);
      const saved = api.saveDocument(pdfium, session.documentHandle);
      api.closeEngineSession(pdfium, session);
      session = open(api, pdfium, saved, `color-alpha-${pageIndex}-cold`);
      const cold = topObject(api, pdfium, session, pageIndex);
      assert.deepEqual([cold.fillOpacity, cold.strokeOpacity], [before.fillOpacity, before.strokeOpacity],
        `${before.typeName} color-only inverse alpha changed cold`);
      assert.deepEqual(
        [cold.fillColor.r, cold.fillColor.g, cold.fillColor.b, cold.strokeColor.r, cold.strokeColor.g, cold.strokeColor.b],
        [before.fillColor.r, before.fillColor.g, before.fillColor.b,
          before.strokeColor.r, before.strokeColor.g, before.strokeColor.b],
        `${before.typeName} color inverse did not restore RGB channels`,
      );
    } finally {
      if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    }
  }
  pdfium.FPDF_DestroyLibrary();
});

test('color alpha compatibility is explicit: marked RGB/RGBA preserves channels and historical unmarked colors retain alpha semantics', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = open(api, pdfium, await fixture(), 'color-alpha-contract');
  try {
    let current = topObject(api, pdfium, session, 0);
    const original = { fill: current.fillOpacity, stroke: current.strokeOpacity };

    current = await apply(api, pdfium, session, current, 0, {
      fillColor: [25, 50, 75, 128],
      strokeColor: { r: 110, g: 90, b: 70, a: 64 },
      preserveOpacityChannels: true,
    }, 'marked-rgba');
    assert.deepEqual([current.fillOpacity, current.strokeOpacity], [original.fill, original.stroke],
      'the explicit preservation marker must win over embedded byte alpha in either color representation');

    current = await apply(api, pdfium, session, current, 0, {
      fillColor: '#19324b', strokeColor: '#6e5a46',
    }, 'legacy-rgb');
    assert.deepEqual([current.fillOpacity, current.strokeOpacity], [1, 1],
      'an unmarked durable six-digit color command must retain its historical opaque-alpha meaning');

    current = await apply(api, pdfium, session, current, 0, {
      fillColor: [25, 50, 75, 128], strokeColor: { r: 110, g: 90, b: 70, a: 64 },
    }, 'legacy-rgba');
    assert.ok(Math.abs(current.fillOpacity - Math.fround(128 / 255)) < 1e-6);
    assert.ok(Math.abs(current.strokeOpacity - Math.fround(64 / 255)) < 1e-6,
      'an unmarked durable RGBA command must retain its explicit byte-alpha meaning');

    const revision = session.revision;
    await assert.rejects(() => apply(api, pdfium, session, current, 0, {
      fillColor: '#ffffff', preserveOpacityChannels: true, opacity: .7,
    }, 'marked-opacity-conflict'), /preserveOpacityChannels|opacity|transparency|conflict|invalid/i);
    assert.equal(session.revision, revision, 'a marker/opacity collision was not atomic');
    const afterConflict = topObject(api, pdfium, session, 0);
    assert.deepEqual([afterConflict.fillOpacity, afterConflict.strokeOpacity],
      [current.fillOpacity, current.strokeOpacity]);

    await assert.rejects(() => apply(api, pdfium, session, current, 0, {
      fillColor: '#ffffff', preserveOpacityChannels: 'true',
    }, 'malformed-marker'), /preserveOpacityChannels|boolean|transparency|invalid/i);
    assert.equal(session.revision, revision, 'a malformed marker was not rejected atomically');
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

test('valid unbounded Shading uses its exact scalar mutation for isolation certification', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = open(api, pdfium, await fixture({ clipShading: false }), 'unbounded-shading-scalar');
  try {
    const shading = topObject(api, pdfium, session, 3), handle = session.documentHandle;
    const semanticSourceId = 'layers:unbounded-shading';
    let changed = await applyStablePureOpacity(api, pdfium, session, shading, 3,
      { opacity: .7, semanticSourceId }, 'scalar-unbounded');
    assert.equal(session.revision, 1);
    assert.equal(session.documentHandle, handle);
    assert.equal(changed.fillOpacity, Math.fround(.7));
    assert.equal(changed.strokeOpacity, Math.fround(.7));
    changed = await applyStablePureOpacity(api, pdfium, session, changed, 3, {
      opacityChannels: { fill: shading.fillOpacity, stroke: shading.strokeOpacity }, semanticSourceId,
    }, 'scalar-unbounded-inverse');
    assert.equal(changed.fillOpacity, shading.fillOpacity);
    assert.equal(changed.strokeOpacity, shading.strokeOpacity);
    changed = await applyStablePureOpacity(api, pdfium, session, changed, 3,
      { opacity: .7, semanticSourceId }, 'scalar-unbounded-redo');
    const exported = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = open(api, pdfium, exported, 'unbounded-shading-scalar-cold');
    let cold = topObject(api, pdfium, session, 3);
    assert.equal(cold.fillOpacity, Math.fround(.7));
    assert.equal(cold.strokeOpacity, Math.fround(.7));
    cold = await applyStablePureOpacity(api, pdfium, session, cold, 3, {
      opacityChannels: { fill: shading.fillOpacity, stroke: shading.strokeOpacity }, semanticSourceId,
    }, 'scalar-unbounded-cold-inverse');
    assert.equal(cold.fillOpacity, shading.fillOpacity);
    assert.equal(cold.strokeOpacity, shading.strokeOpacity);
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary(); }
});

test('valid unbounded Shading uses its exact split-channel mutation for isolation certification', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = open(api, pdfium, await fixture({ clipShading: false }), 'unbounded-shading-channels');
  try {
    const shading = topObject(api, pdfium, session, 3);
    const fill = Math.fround(.61), stroke = Math.fround(.83);
    const changed = await apply(api, pdfium, session, shading, 3, { opacityChannels: { fill, stroke } }, 'channels-unbounded');
    assert.equal(changed.fillOpacity, fill);
    assert.equal(changed.strokeOpacity, stroke);
    const exported = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = open(api, pdfium, exported, 'unbounded-shading-channels-cold');
    const cold = topObject(api, pdfium, session, 3);
    assert.equal(cold.fillOpacity, fill);
    assert.equal(cold.strokeOpacity, stroke);
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary(); }
});

test('a broader set-properties mutation cannot masquerade as the exact opacity isolation probe', async t => {
  const api = await worker(t), pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = open(api, pdfium, await fixture({ clipShading: false }), 'unbounded-shading-unsafe');
  try {
    const shading = topObject(api, pdfium, session, 3), handle = session.documentHandle;
    const baseline = api.saveDocument(pdfium, session.documentHandle);
    await assert.rejects(
      apply(api, pdfium, session, shading, 3, {
        opacity: .7, active: false, semanticSourceId: 'layers:unsafe-unbounded-shading',
      }, 'reject-broader-unbounded'),
      /cannot be safely edited because PDFium changes its rendered content/u,
    );
    assert.equal(session.revision, 0);
    assert.equal(session.documentHandle, handle);
    assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), baseline,
      'failed broader fidelity certification mutated the valid source PDF');
  } finally { api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary(); }
});
