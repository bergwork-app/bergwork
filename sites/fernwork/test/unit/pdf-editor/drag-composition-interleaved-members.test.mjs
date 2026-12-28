import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// Skia/Google Docs lines interleave their glyph objects with empty space
// objects. The composition may keep such a gap out of the moving sprite only
// when it provably paints nothing in the prepared crop.
const worker = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = worker.indexOf('function inertLinkAnnotation(');
const end = worker.indexOf('\nfunction renderSessionTextFrameDragPreview(', start);
assert.ok(start >= 0 && end > start, 'the production drag-composition function must remain directly testable');
const source = worker.slice(start, end);

// Page objects by index: 0 below, 1 and 3 members, 2 the gap, 4 above the line.
async function preview(gap) {
  const memory = new DataView(new ArrayBuffer(1024));
  let nextPointer = 8;
  const bounds = {
    0: { left: 0, bottom: 0, right: 900, top: 900 },
    1: { left: 150, bottom: 750, right: 170, top: 770 },
    2: gap.bounds,
    3: { left: 175, bottom: 750, right: 195, top: 770 },
    4: { left: 160, bottom: 740, right: 190, top: 780 },
  };
  const pdfium = {
    pdfium: { wasmExports: { malloc(bytes) { const p = nextPointer; nextPointer += bytes; return p; }, free() {} } },
    PDFiumExt_SetIsActivePreservingDirty() { return true; },
    // Members prove isolated; the upper object 4 does not, which marks that
    // the gap check was passed.
    PDFiumExt_RenderPageObjectIsolation(_bitmap, _page, handle) { return handle !== 104; },
    FPDF_LoadPage() { return 7; },
    FPDF_ClosePage() {},
    FPDF_GetPageWidthF() { return 1000; },
    FPDF_GetPageHeightF() { return 1000; },
    FPDFPage_CountObjects() { return 5; },
    FPDFPage_GetObject(_page, index) { return 100 + index; },
    FPDFPageObj_GetType(handle) { return handle === 102 ? gap.type : 1; },
    FPDFPage_GetAnnotCount() { return 0; },
    FPDF_PageToDevice(_page, _sx, _sy, _w, _h, _r, x, y, xPointer, yPointer) {
      memory.setInt32(xPointer, Math.round(x), true);
      memory.setInt32(yPointer, Math.round(1000 - y), true);
      return true;
    },
    FPDFBitmap_Create() { return 55; },
    FPDFBitmap_Destroy() {},
  };
  const session = {
    pageCount: 1, pageEpochs: new Map(), cancelledRenders: new Set(), revision: 3,
    limits: { maxRenderScale: 4, maxBitmapEdge: 2048 }, bindings: new Map(), documentHandle: 5,
  };
  const context = {
    performance, pdfEngineError: (_code, message) => new Error(message),
    EngineErrorCode: { INVALID_REQUEST: 'INVALID_REQUEST', RENDER_CANCELLED: 'RENDER_CANCELLED',
      PDFIUM_FAILURE: 'PDFIUM_FAILURE' },
    PDFIUM_RENDER_FLAGS: { lcdText: 1 },
    fitDragCompositionRaster: () => ({ scale: 1, rasterScaleX: 1, rasterScaleY: 1,
      fullWidth: 1000, fullHeight: 1000, cropLeft: 100, cropTop: 100, width: 200, height: 200 }),
    locateSemanticTextTargetForEdit: () => ({ objectIndex: 1, objectHandle: 101,
      objects: [{ objectIndex: 1, objectHandle: 101 }, { objectIndex: 3, objectHandle: 103 }],
      bounds: { left: 150, bottom: 750, right: 195, top: 770 } }),
    objectBounds: (_pdfium, handle) => bounds[handle - 100],
    pageObjectTypeName: type => (type === 1 ? 'text' : 'path'),
    readInt: (_pdfium, pointer) => memory.getInt32(pointer, true),
    readFloat: (_pdfium, pointer) => memory.getFloat32(pointer, true),
    readPageObjectActive: () => true,
    yieldProgressiveRender: () => Promise.resolve(),
  };
  const render = vm.runInNewContext(`${source}\nrenderSessionDragComposition`, context);
  return render(pdfium, session, { pageIndex: 0, pageEpoch: 0, scale: 1, rotation: 0,
    crop: { x: 100, y: 100, width: 200, height: 200 }, jobId: 'interleaved', targetKind: 'text' });
}

test('an inkless space object between line members is admitted', async () => {
  const result = await preview({ type: 1, bounds: { left: 171, bottom: 751, right: 171, top: 751 } });
  assert.deepEqual(Array.from(result.mapping.objectIndexes), [1, 3]);
  assert.equal(result.reason, 'unproven-upper-paint');
});

test('an off-crop gap object is admitted', async () => {
  const result = await preview({ type: 2, bounds: { left: 600, bottom: 100, right: 640, top: 140 } });
  assert.equal(result.reason, 'unproven-upper-paint');
});

test('a gap object with ink inside the crop keeps the honest outline', async () => {
  for (const gap of [
    { type: 1, bounds: { left: 171, bottom: 750, right: 174, top: 768 } },
    // A zero-height path can still paint a hairline.
    { type: 2, bounds: { left: 150, bottom: 760, right: 195, top: 760 } },
  ]) {
    const result = await preview(gap);
    assert.equal(result.previewKind, 'outline');
    assert.equal(result.reason, 'interleaved-paint-unproven');
  }
});
