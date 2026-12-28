import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// separate-underline-follows-live-drag: the separate line a Word PDF draws under a text moves with it while held. The
// shell names it (companionStableIds); the worker makes it a member of the sprite and keeps the outline when it is
// not bound at the request's page epoch.
const worker = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = worker.indexOf('function inertLinkAnnotation(');
const end = worker.indexOf('\nfunction renderSessionTextFrameDragPreview(', start);
assert.ok(start >= 0 && end > start, 'the production drag-composition function must remain directly testable');
const source = worker.slice(start, end);

// Page objects by index: 0 below, 1 the text, 2 its underline, 3 above the line.
async function preview({ companionStableIds, bindings = new Map() } = {}) {
  const memory = new DataView(new ArrayBuffer(1024));
  let nextPointer = 8;
  const bounds = {
    0: { left: 0, bottom: 0, right: 900, top: 900 },
    1: { left: 150, bottom: 752, right: 300, top: 770 },
    2: { left: 150, bottom: 749, right: 300, top: 750 },
    3: { left: 160, bottom: 740, right: 190, top: 780 },
  };
  const pdfium = {
    pdfium: { wasmExports: { malloc(bytes) { const p = nextPointer; nextPointer += bytes; return p; }, free() {} } },
    PDFiumExt_SetIsActivePreservingDirty() { return true; },
    // Members prove isolated; the upper object 3 does not, which marks that the mapping was passed.
    PDFiumExt_RenderPageObjectIsolation(_bitmap, _page, handle) { return handle !== 103; },
    FPDF_LoadPage() { return 7; },
    FPDF_ClosePage() {},
    FPDF_GetPageWidthF() { return 1000; },
    FPDF_GetPageHeightF() { return 1000; },
    FPDFPage_CountObjects() { return 4; },
    FPDFPage_GetObject(_page, index) { return 100 + index; },
    FPDFPageObj_GetType(handle) { return handle === 101 ? 1 : 2; },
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
    limits: { maxRenderScale: 4, maxBitmapEdge: 2048 }, bindings, documentHandle: 5,
  };
  const context = {
    performance, pdfEngineError: (_code, message) => new Error(message),
    EngineErrorCode: { INVALID_REQUEST: 'INVALID_REQUEST', RENDER_CANCELLED: 'RENDER_CANCELLED',
      PDFIUM_FAILURE: 'PDFIUM_FAILURE' },
    PDFIUM_RENDER_FLAGS: { lcdText: 1 },
    fitDragCompositionRaster: () => ({ scale: 1, rasterScaleX: 1, rasterScaleY: 1,
      fullWidth: 1000, fullHeight: 1000, cropLeft: 100, cropTop: 100, width: 300, height: 300 }),
    locateSemanticTextTargetForEdit: () => ({ objectIndex: 1, objectHandle: 101,
      objects: [{ objectIndex: 1, objectHandle: 101 }], bounds: bounds[1] }),
    locatePageObjectForEdit: (_pdfium, _page, locator) => ({ objectIndex: locator.objectIndex,
      objectHandle: 100 + locator.objectIndex, nested: false }),
    objectBounds: (_pdfium, handle) => bounds[handle - 100],
    pageObjectTypeName: type => (type === 1 ? 'text' : 'path'),
    readInt: (_pdfium, pointer) => memory.getInt32(pointer, true),
    readFloat: (_pdfium, pointer) => memory.getFloat32(pointer, true),
    readPageObjectActive: () => true,
    yieldProgressiveRender: () => Promise.resolve(),
  };
  const render = vm.runInNewContext(`${source}\nrenderSessionDragComposition`, context);
  return render(pdfium, session, { pageIndex: 0, pageEpoch: 0, scale: 1, rotation: 0,
    crop: { x: 100, y: 100, width: 300, height: 300 }, jobId: 'companion', targetKind: 'text',
    ...(companionStableIds ? { companionStableIds } : {}) });
}

test('a text alone is the only member of its sprite', async () => {
  const result = await preview();
  assert.deepEqual(Array.from(result.mapping.objectIndexes), [1]);
  assert.equal(result.reason, 'unproven-upper-paint');
});

test('the bound underline companion is a member of the sprite beside its text', async () => {
  const result = await preview({ companionStableIds: ['line'],
    bindings: new Map([['line', { pageIndex: 0, pageEpoch: 0, locator: { objectIndex: 2 } }]]) });
  assert.deepEqual(Array.from(result.mapping.objectIndexes), [1, 2]);
  assert.equal(result.reason, 'unproven-upper-paint');
});

test('a companion not bound at the request epoch keeps the honest outline, not a sprite that leaves it behind', async () => {
  for (const bindings of [new Map(), new Map([['line', { pageIndex: 0, pageEpoch: 1, locator: { objectIndex: 2 } }]])]) {
    const result = await preview({ companionStableIds: ['line'], bindings });
    assert.equal(result.previewKind, 'outline');
    assert.equal(result.reason, 'companion-unmapped');
  }
});
