import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const worker = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = worker.indexOf('function inertLinkAnnotation(');
const end = worker.indexOf('\nfunction renderSessionTextFrameDragPreview(', start);
assert.ok(start >= 0 && end > start, 'the production drag-composition function must remain directly testable');
const source = worker.slice(start, end);

async function previewWithAnnotations({ annotations = [], count = 10000, invalidCount = false,
  targetMapped = true, cancelAtLook = 0, seen = null } = {}) {
  const memory = new DataView(new ArrayBuffer(65536));
  const calls = { looks: 0, located: 0, objects: 0, active: 0, proof: 0, rects: 0, closedAnnotations: 0, closedPages: 0 };
  seen?.(calls);
  let nextPointer = 8;
  const wasmExports = {
    malloc(bytes) { const pointer = nextPointer; nextPointer += bytes; return pointer; },
    free() {},
  };
  const pdfium = {
    pdfium: { wasmExports },
    PDFiumExt_SetIsActivePreservingDirty() { return true; },
    PDFiumExt_RenderPageObjectIsolation() { calls.proof += 1; return true; },
    FPDF_LoadPage() { return 7; },
    FPDF_ClosePage() { calls.closedPages += 1; },
    FPDF_GetPageWidthF() { return 1000; },
    FPDF_GetPageHeightF() { return 1000; },
    FPDFPage_CountObjects() { return count; },
    FPDFPage_GetObject() { calls.objects += 1; return 17; },
    FPDFPage_GetAnnotCount() { return invalidCount ? -1 : annotations.length; },
    FPDFPage_GetAnnot(_page, index) { return annotations[index] ? index + 1 : 0; },
    FPDFPage_CloseAnnot() { calls.closedAnnotations += 1; },
    FPDFAnnot_GetFlags(handle) { return annotations[handle - 1].flags ?? 0; },
    FPDFAnnot_GetSubtype(handle) { return annotations[handle - 1].subtype ?? 9; },
    FPDFAnnot_GetAP(handle) { return annotations[handle - 1].apBytes ?? 64; },
    FPDFAnnot_GetBorder(handle, _h, _v, widthPointer) {
      const width = annotations[handle - 1].borderWidth;
      if (width == null) return false;
      memory.setFloat32(widthPointer, width, true);
      return true;
    },
    FPDFAnnot_GetRect(handle, pointer) {
      calls.rects += 1;
      const annotation = annotations[handle - 1];
      if (annotation.rect === null) return false;
      const { left, top, right, bottom } = annotation.rect;
      [left, top, right, bottom].forEach((value, index) => memory.setFloat32(pointer + index * 4, value, true));
      return true;
    },
    FPDF_PageToDevice(_page, _startX, _startY, _width, _height, _rotation,
      x, y, xPointer, yPointer) {
      memory.setInt32(xPointer, Math.round(x), true);
      memory.setInt32(yPointer, Math.round(1000 - y), true);
      return true;
    },
    FPDFBitmap_Create() { calls.proof += 1; throw new Error('proof bitmap must not be reached'); },
  };
  const session = {
    pageCount: 1, pageEpochs: new Map(), cancelledRenders: new Set(), revision: 3,
    limits: { maxRenderScale: 4, maxBitmapEdge: 2048 }, bindings: new Map(), documentHandle: 5,
  };
  const context = {
    // The worker's look at its messages; a cancelRender can arrive in each.
    yieldProgressiveRender: async () => {
      calls.looks += 1;
      if (calls.looks === cancelAtLook) session.cancelledRenders.add('annotation-admission-test');
    },
    performance, pdfEngineError: (_code, message) => new Error(message),
    EngineErrorCode: { INVALID_REQUEST: 'INVALID_REQUEST', RENDER_CANCELLED: 'RENDER_CANCELLED',
      PDFIUM_FAILURE: 'PDFIUM_FAILURE' },
    fitDragCompositionRaster: () => ({ scale: 1, rasterScaleX: 1, rasterScaleY: 1,
      fullWidth: 1000, fullHeight: 1000, cropLeft: 100, cropTop: 100, width: 200, height: 200 }),
    locatePageObjectForEdit: () => {
      calls.located += 1;
      if (!targetMapped) throw new Error('unmapped');
      return { objectIndex: 1, objectHandle: 19,
        bounds: { left: 150, bottom: 750, right: 170, top: 770 } };
    },
    readInt: (_pdfium, pointer) => memory.getInt32(pointer, true),
    readFloat: (_pdfium, pointer) => memory.getFloat32(pointer, true),
    readPageObjectActive: () => { calls.active += 1; return null; },
  };
  const render = vm.runInNewContext(`${source}\nrenderSessionDragComposition`, context);
  const result = await render(pdfium, session, { pageIndex: 0, pageEpoch: 0, scale: 1,
    rotation: 0, crop: { x: 100, y: 100, width: 200, height: 200 },
    jobId: 'annotation-admission-test', targetKind: 'object', stableId: 'object:1' });
  return { result, calls };
}

const above = { rect: { left: 160, top: 780, right: 190, bottom: 740 } };

test('annotations in the crop do not refuse the preview: they are drawn into its layers', async () => {
  // A highlight, a link with a border, one with an appearance, one with an unknown border, a drawn rectangle, a note.
  for (const annotation of [above, { ...above, subtype: 2, apBytes: 2, borderWidth: 1 }, { ...above, subtype: 2, borderWidth: 0 },
    { ...above, subtype: 2, apBytes: 2 }, { ...above, subtype: 5 }, { ...above, subtype: 1 }]) {
    const { result, calls } = await previewWithAnnotations({ annotations: [annotation], count: 3 });
    // Past the annotation stage: the next gate is the native active-state scan.
    assert.equal(result.reason, 'unknown-native-object-state');
    assert.equal(calls.located, 1);
    assert.equal(calls.closedAnnotations, 1);
    assert.equal(calls.closedPages, 1);
  }
});

test('off-crop and hidden annotations preserve native active-state validation', async () => {
  for (const annotation of [
    { rect: { left: 600, top: 780, right: 640, bottom: 740 } },
    { flags: 2, rect: null },
    { flags: 32, rect: null },
  ]) {
    const { result, calls } = await previewWithAnnotations({ annotations: [annotation], count: 3 });
    assert.equal(result.reason, 'unknown-native-object-state');
    assert.equal(calls.objects, 1);
    assert.equal(calls.active, 1);
    assert.equal(calls.proof, 0);
    assert.equal(calls.closedAnnotations, 1);
  }
});

test('unknown annotation state fails closed before all-object work', async () => {
  for (const options of [
    { annotations: [{ rect: null }] },
    { annotations: [{ flags: -1, rect: null }] },
    { annotations: [{ flags: NaN, rect: null }] },
    { invalidCount: true },
  ]) {
    const { result, calls } = await previewWithAnnotations(options);
    assert.equal(result.reason, 'unproven-annotation-appearance');
    assert.equal(calls.objects, 0);
    assert.equal(calls.active, 0);
    assert.equal(calls.proof, 0);
    assert.equal(calls.closedPages, 1);
  }
});

test('target mapping failure remains distinct from annotation admission', async () => {
  const { result, calls } = await previewWithAnnotations({ targetMapped: false });
  assert.equal(result.reason, 'native-target-unmapped');
  assert.equal(calls.objects, 0);
  assert.equal(calls.closedPages, 1);
});

test('a preparation called off stops at the next look, and its page is closed', async () => {
  // Before the work on the page, before the target is looked for, and after it was found.
  for (const [cancelAtLook, located] of [[1, 0], [2, 0], [3, 1]]) {
    let calls;
    await assert.rejects(previewWithAnnotations({ cancelAtLook, seen: value => { calls = value; } }), /cancelled/iu);
    assert.deepEqual([calls.looks, calls.located, calls.objects, calls.closedPages], [cancelAtLook, located, 0, 1]);
  }
});

test('a drawing\'s worth of annotations keeps the outline before the target is looked for (0.8 s on a CAD plan)', async () => {
  const { result, calls } = await previewWithAnnotations({ annotations: Array(1001).fill(above) });
  assert.equal(result.reason, 'unproven-annotation-appearance');
  assert.equal(result.mapping, null);
  assert.equal(calls.located, 0);
  assert.equal(calls.objects, 0);
  assert.equal(calls.closedAnnotations, 1001);
  assert.equal(calls.closedPages, 1);
});

test('a Link without appearance and with a zero-width border paints nothing and is admitted', async () => {
  const rect = { left: 160, top: 780, right: 190, bottom: 740 };
  const { result, calls } = await previewWithAnnotations({ count: 3, annotations: [
    { subtype: 2, apBytes: 2, borderWidth: 0, rect },
  ] });
  // Past the annotation stage: the next gate is the native active-state scan.
  assert.equal(result.reason, 'unknown-native-object-state');
  assert.equal(calls.rects, 0);
  assert.equal(calls.closedAnnotations, 1);
});
