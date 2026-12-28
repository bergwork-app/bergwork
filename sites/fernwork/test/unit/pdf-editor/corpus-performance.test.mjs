import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Regressions for the corpus-suite timeout round (interne Notiz
// 2026-10-26-corpus-r2-performance.md): the editor paths that were slow on
// large pages and long documents.

const workerSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const shellSource = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

function sourceFunction(source, name, nextName) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`function ${nextName}(`, start + 1);
  assert.notEqual(start, -1, `Missing function ${name}`);
  assert.notEqual(end, -1, `Missing function ${nextName}`);
  return source.slice(start, end);
}

const copyPdfiumBitmapToRgba = new Function(`${sourceFunction(workerSource, 'copyPdfiumBitmapToRgba', 'readImageObjectRgba')}
return copyPdfiumBitmapToRgba;`)();

// The byte-per-channel loop the word copy replaced.
function referenceCopy(heap, source, width, height, stride, format, opaque) {
  const bytesPerPixel = format === 1 ? 1 : format === 2 ? 3 : 4;
  const bytes = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const s = source + y * stride + x * bytesPerPixel;
      const t = (y * width + x) * 4;
      if (format === 1) {
        bytes[t] = heap[s]; bytes[t + 1] = heap[s]; bytes[t + 2] = heap[s]; bytes[t + 3] = 255;
      } else {
        bytes[t] = heap[s + 2]; bytes[t + 1] = heap[s + 1]; bytes[t + 2] = heap[s];
        bytes[t + 3] = format === 4 && !opaque ? heap[s + 3] : 255;
      }
    }
  }
  return bytes;
}

test('the PDFium bitmap copy matches the per-channel conversion for every bitmap format', () => {
  const width = 37;
  const height = 5;
  for (const format of [1, 2, 3, 4]) {
    const bytesPerPixel = format === 1 ? 1 : format === 2 ? 3 : 4;
    for (const [source, padding] of [[64, 0], [64, 4], [67, 3]]) {
      const stride = width * bytesPerPixel + padding;
      const heap = new Uint8Array(source + stride * height + 16);
      for (let i = 0; i < heap.length; i += 1) heap[i] = (i * 73 + 11) & 255;
      for (const opaque of [false, true]) {
        const actual = copyPdfiumBitmapToRgba(heap, source, width, height, stride, format, opaque);
        assert.deepEqual(actual, referenceCopy(heap, source, width, height, stride, format, opaque),
          `format ${format}, source ${source}, stride ${stride}, opaque ${opaque}`);
      }
    }
  }
});

test('image optimization decides from the declared stream before decoding and reports its progress', () => {
  const optimizer = sourceFunction(workerSource, 'optimizeDocumentImages', 'setImageObjectOpacity');
  const skipBilevel = optimizer.indexOf('BILEVEL_IMAGE_FILTERS.has');
  const declared = optimizer.indexOf('readImagePixelSize(pdfium, objectHandle)');
  const decode = optimizer.indexOf('readImageObjectRgba(');
  assert.ok(skipBilevel > 0 && declared > skipBilevel && decode > declared, 'bilevel and size checks precede the decode');
  assert.match(optimizer, /skippedNotSmaller/);
  assert.match(optimizer, /onProgress\?\.\(\{ page: pageIndex, pageCount \}\)/);
  assert.match(workerSource, /onProgress: \(progress\) => self\.postMessage\(\{ id, progress \}\)/);
  // The shell treats progress as liveness (silence timeout) and as percentage.
  const request = sourceFunction(shellSource, 'pdfiumWorkerRequest', 'imageDataUrlToRgbaResource');
  assert.match(request, /restartTimer\(\)/);
  assert.match(shellSource, /event\.data\.progress && event\.data\.ok === undefined[\s\S]{0,80}restartTimer/);
});

async function loadWorkerRuntime(t) {
  const { createRequire } = await import('node:module');
  const { dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { build } = await import('../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js');
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const exported = ['init', 'openEngineSession', 'executeEngineSessionRequest', 'fidelityBaselineYieldChannel'];
  const bundle = await build({ stdin: { contents: `${workerSource}\nexport { ${exported.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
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
  let counter = 0;
  const send = async (session, type, payload = {}, extra = {}) => {
    counter += 1;
    const { response } = await api.executeEngineSessionRequest(pdfium, {
      protocolVersion: 1, requestId: `corpus-performance-${counter}`, type, sessionId: session.id,
      revision: session.revision, transactionId: null, payload, ...extra,
    });
    return response;
  };
  return { api, pdfium, send };
}

// One Form placed twice, then `singles` single-use Forms, each with path children.
async function manyFormsFixture(singles) {
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const form = (content) => pdf.context.register(pdf.context.stream(content,
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 60], Resources: {} }));
  const place = (name, x, y) => page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, x, y),
    drawObject(name), popGraphicsState());
  const shared = page.node.newXObject('Shared', form('0.1 0.3 0.9 rg 0 0 60 40 re f\n0.9 0.1 0.1 rg 30 10 60 40 re f'));
  place(shared, 40, 600);
  place(shared, 300, 600);
  for (let index = 0; index < singles; index += 1) {
    place(page.node.newXObject(`S${index}`, form(`0 0 0 rg 0 0 ${10 + index} 10 re f`)), 20 + (index % 10) * 50, 100 + Math.floor(index / 10) * 60);
  }
  return pdf.save({ useObjectStreams: false });
}

test('page inspection batches all Form sharing queries and retains complete hints and identities', async (t) => {
  const { api, pdfium, send } = await loadWorkerRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await manyFormsFixture(60), requestedSessionId: 'many-forms', warmFidelityBaseline: false } });
  const native = pdfium.EPDFFormObj_GetSharingInfo;
  const batch = pdfium.EPDFFormObj_GetSharingInfoBatch;
  let calls = 0, batchCalls = 0;
  pdfium.EPDFFormObj_GetSharingInfo = (...args) => { calls += 1; return native.apply(pdfium, args); };
  pdfium.EPDFFormObj_GetSharingInfoBatch = (...args) => { batchCalls += 1; return batch.apply(pdfium, args); };
  const nestedOf = (objects, form) => objects.filter(item => item.nested && item.parentObjectIndex === form.objectIndex);
  const first = (await send(session, 'inspectPage', { pageIndex: 0 })).result.objects;
  const forms = first.filter(item => !item.nested && item.typeName === 'form');
  assert.equal(forms.length, 62);
  assert.equal(calls, 0, 'no per-Form document traversal');
  assert.equal(batchCalls, 1);
  // Object order: the shared placements come first and keep their hint.
  for (const child of nestedOf(first, forms[0])) assert.deepEqual([child.formSharing?.isShared, child.formSharing?.referenceCount], [true, 2]);
  const withoutHint = forms.filter(form => nestedOf(first, form).some(child => !('formSharing' in child)));
  assert.equal(withoutHint.length, 0, 'all Forms carry their sharing hint');

  // The same revision again: known answers are reused, new ones fill in, and
  // no Stable ID changes with the projection.
  const callsBefore = calls;
  const second = (await send(session, 'inspectPage', { pageIndex: 0 })).result.objects;
  const secondForms = second.filter(item => !item.nested && item.typeName === 'form');
  assert.deepEqual(secondForms.map(item => item.stableId), forms.map(item => item.stableId));
  assert.equal(calls, callsBefore);
  assert.equal(batchCalls, 1, 'the loaded page reuses the batch answers');
  assert.ok(secondForms.every(form => nestedOf(second, form).every(child => child.formSharing)));


  // A transaction locating, verifying and re-inspecting its target asks no
  // sharing (fingerprints leave it out).
  const target = secondForms.at(-1);
  const callsBeforeEdit = calls;
  const response = await send(session, 'applyTransaction', {
    commands: [{ commandId: 'move-form', type: 'object.transform', targetId: target.stableId,
      payload: { pageIndex: 0, bounds: { left: target.bounds.left + 5, bottom: target.bounds.bottom, right: target.bounds.right + 5, top: target.bounds.top } } }],
    resourceHashes: [],
  }, { transactionId: 'move-form' });
  assert.equal(response.ok, true, JSON.stringify(response.error));
  assert.equal(calls, callsBeforeEdit, 'no sharing query inside the transaction');
  pdfium.EPDFFormObj_GetSharingInfo = native;
  pdfium.EPDFFormObj_GetSharingInfoBatch = batch;
});

test('the memory journal store keeps stored resources instead of copying the whole history on every save', async () => {
  const { MemoryCommandJournalStore } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js');
  const store = new MemoryCommandJournalStore({ resourceByteLimit: 1 << 30 });
  const snapshot = (index) => ({
    hash: `snapshot-${index}`, kind: 'pdf-snapshot', bytes: new Uint8Array(1 << 20).fill(index + 1),
    bindings: Array.from({ length: 2000 }, (_, item) => ({ stableId: `s${index}-${item}`, pageIndex: 0 })),
  });
  const resources = [];
  for (let index = 0; index < 12; index += 1) {
    const incoming = snapshot(index);
    resources.push(incoming);
    const saved = await store.save('doc', { entries: [{ label: `edit ${index}` }], resources });
    // The manifest carries metadata only, as the IndexedDB store's does.
    assert.ok(saved.resources.every(resource => resource.bytes === null && resource.bindings.length === 0));
    assert.equal(saved.resources.at(-1).bindingsCount, 2000);
    // The caller drops snapshot bytes after a save (the kernel keeps metadata).
    resources[index] = { ...incoming, bytes: null, bindings: undefined };
    incoming.bytes.fill(0);
  }
  for (const index of [0, 5, 11]) {
    const loaded = await store.loadResource('doc', `snapshot-${index}`);
    assert.equal(loaded.bytes.byteLength, 1 << 20);
    assert.ok(loaded.bytes.every(value => value === index + 1), `snapshot ${index} keeps its own bytes`);
    assert.equal(loaded.bindings.length, 2000);
    loaded.bytes.fill(0);
    assert.equal((await store.loadResource('doc', `snapshot-${index}`)).bytes[0], index + 1, 'loads are private copies');
  }
  const record = await store.load('doc');
  assert.equal(record.resources.length, 12);
  assert.deepEqual(record.entries, [{ label: 'edit 11' }]);
});

test('OCR renders ordinary pages at 2x and caps map and poster pages at 16 Mpx', async () => {
  const { ocrRenderScale, OCR_MAX_PIXELS } = await import('../../../../../packages/pdf-editor/src/pdf-editor/ocr/runtime.js');
  assert.equal(ocrRenderScale(612, 792), 2);
  assert.equal(ocrRenderScale(1585, 1936), 2, 'a 12 Mpx topographic map keeps 144 dpi');
  for (const [width, height] of [[2824, 1736], [12608, 16806]]) {
    const scale = ocrRenderScale(width, height);
    assert.ok(scale < 2);
    assert.ok(Math.abs(width * scale * height * scale - OCR_MAX_PIXELS) < 1e-3 * OCR_MAX_PIXELS);
  }
  assert.equal(ocrRenderScale(0, 0), 2);
});

test('an insert on a transparent page proves one no-op rewrite; an edit of an existing object still moves it and back', async (t) => {
  const { api, pdfium, send } = await loadWorkerRuntime(t);
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  page.drawRectangle({ x: 40, y: 40, width: 120, height: 80, color: { type: 'RGB', red: 0.2, green: 0.4, blue: 0.9 }, opacity: 0.5 });
  page.drawRectangle({ x: 200, y: 120, width: 100, height: 60, color: { type: 'RGB', red: 0.9, green: 0.2, blue: 0.1 } });
  const session = api.openEngineSession(pdfium, { payload: { bytes: await pdf.save(), requestedSessionId: 'rewrite-probe', warmFidelityBaseline: false } });
  const objects = (await send(session, 'inspectPage', { pageIndex: 0 })).result.objects.filter(item => item.typeName === 'path');
  assert.equal(objects.length, 2);
  const probesOf = response => response.result?.diagnostics?.timing?.fidelityProbes || [];
  // Every clone transaction of the probe's object.transform regenerates the page's transform-only content once: count
  // those instead of reading the clock (inverseApplyMs was 0.002 ms for no transaction, 0.57 ms under load, 1.4 ms for one).
  const generate = pdfium.EPDFPage_GenerateTransformOnlyContent;
  let cloneTransactions = 0;
  pdfium.EPDFPage_GenerateTransformOnlyContent = (...args) => { cloneTransactions += 1; return generate.apply(pdfium, args); };
  const insert = await send(session, 'applyTransaction', {
    commands: [{ commandId: 'insert', type: 'object.insert', targetId: 'inserted-rect',
      payload: { pageIndex: 0, kind: 'rect', bounds: { left: 220, bottom: 20, right: 300, top: 60 }, fillColor: { r: 0, g: 128, b: 0, a: 255 } } }],
    resourceHashes: [],
  }, { transactionId: 'insert' });
  assert.equal(insert.ok, true, JSON.stringify(insert.error));
  assert.equal(probesOf(insert).length, 1, 'the transparent page is probed');
  assert.equal(cloneTransactions, 1, `one clone transaction, the no-op rewrite: ${JSON.stringify(probesOf(insert)[0])}`);
  cloneTransactions = 0;

  const target = (await send(session, 'inspectPage', { pageIndex: 0 })).result.objects
    .find(item => item.typeName === 'path' && item.stableId === objects[1].stableId);
  const recolor = await send(session, 'applyTransaction', {
    commands: [{ commandId: 'recolor', type: 'object.set-properties', targetId: target.stableId,
      payload: { pageIndex: 0, fillColor: { r: 0, g: 0, b: 200, a: 255 } } }],
    resourceHashes: [],
  }, { transactionId: 'recolor' });
  assert.equal(recolor.ok, true, JSON.stringify(recolor.error));
  assert.equal(probesOf(recolor).length, 1);
  assert.equal(cloneTransactions, 2, `the edited object is moved and moved back (a second clone transaction): ${JSON.stringify(probesOf(recolor)[0])}`);
});
