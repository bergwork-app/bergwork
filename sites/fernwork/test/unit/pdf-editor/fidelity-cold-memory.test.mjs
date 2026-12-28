import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { newProbeDiag, accumulateProbeWordDiff, probeDivergenceIsWithinTolerance } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/content-regeneration-tolerance.js';

const source = await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const cold = source.slice(source.indexOf('function probePageDimensions('), source.indexOf('function contentGenerationSafetyKey('));
const tile = source.slice(source.indexOf('function renderFidelityBaselineTile('), source.indexOf('function scheduleFidelityBaselineWarmupStep('));
const load = new Function('CONTENT_REGENERATION_PROBE_LIMITS', 'PDFIUM_RENDER_FLAGS', 'FIDELITY_BASELINE_SIGNATURE',
  'probePageScale', 'newProbeDiag', 'accumulateProbeWordDiff', 'probeDivergenceIsWithinTolerance',
  `${cold}\n${tile}\nreturn compareProbePagesCold;`);
const compare = load({ tileEdge: 64, maxPagePixels: 100000 }, { annotations: 1, lcdText: 2 }, { flags: 3 }, () => 1,
  newProbeDiag, accumulateProbeWordDiff, probeDivergenceIsWithinTolerance);

function native({ changed = false, renderFailure = false } = {}) {
  const pages = new Set(), caches = new Set(), bitmaps = new Map();
  const heap = new Uint8Array(2 * 1024 * 1024);
  let next = 64, maxCaches = 0, calls = 0;
  const api = {
    FPDF_LoadPage: document => { pages.add(document); return document; },
    FPDF_ClosePage: page => { pages.delete(page); caches.delete(page); },
    FPDF_GetPageWidthF: () => 129,
    FPDF_GetPageHeightF: () => 97,
    FPDFBitmap_Create: (width, height) => { const id = next; next += width * height * 4; bitmaps.set(id, { width, height }); return id; },
    FPDFBitmap_Destroy: id => bitmaps.delete(id),
    FPDFBitmap_FillRect: (id, _x, _y, width, height) => heap.fill(255, id, id + width * height * 4),
    FPDFBitmap_GetStride: id => bitmaps.get(id).width * 4,
    FPDFBitmap_GetBuffer: id => id,
    FPDF_RenderPageBitmap: (id, page, x, y, width, height, rotation, flags) => {
      assert.equal(width, 129); assert.equal(height, 97); assert.equal(rotation, 0); assert.equal(flags & 3, 3);
      caches.add(page); maxCaches = Math.max(maxCaches, caches.size);
      // Model the corpus decoder's retained page cache: either page fits;
      // retaining both cannot fit the WASM heap. Closing a page frees its cache.
      if (caches.size > 1) throw new Error('decoder caches exceed the native heap');
      if (renderFailure && page === 2) throw new Error('render failure');
      calls++;
      const bitmap = bitmaps.get(id);
      for (let row = 0; row < bitmap.height; row++) for (let col = 0; col < bitmap.width; col++) {
        const actualX = col - x, actualY = row - y;
        const value = changed && page === 2 ? 0 : (actualX * 3 + actualY) % 251;
        heap.set([value, value, value, 255], id + (row * bitmap.width + col) * 4);
      }
    },
    pdfium: { HEAPU8: heap },
  };
  return { api, pages, bitmaps, get maxCaches() { return maxCaches; }, get calls() { return calls; } };
}

test('cold fidelity compares every pixel while retaining only one decoded page', () => {
  const n = native();
  const result = compare(n.api, 1, 2, 0);
  assert.equal(result.safe, true);
  assert.equal(result.comparedPixels, 129 * 97);
  assert.equal(result.totalPixels, 129 * 97);
  assert.equal(n.calls, 12, 'six tiles for each page, including narrow edge and last row');
  assert.equal(n.maxCaches, 1);
  assert.equal(n.pages.size, 0); assert.equal(n.bitmaps.size, 0);
});

test('sequential cold fidelity still rejects changed pixels', () => {
  const n = native({ changed: true });
  const result = compare(n.api, 1, 2, 0);
  assert.equal(result.safe, false);
  assert.ok(result.diag.significantPixels > 5000);
  assert.equal(result.comparedPixels, 129 * 97);
  assert.equal(n.pages.size, 0); assert.equal(n.bitmaps.size, 0);
});

test('sequential cold fidelity releases native resources when rendering throws', () => {
  const n = native({ renderFailure: true });
  assert.throws(() => compare(n.api, 1, 2, 0), /render failure/);
  assert.equal(n.pages.size, 0); assert.equal(n.bitmaps.size, 0);
});
