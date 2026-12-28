import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function fitDragCompositionRaster(');
const end = source.indexOf('\nasync function renderSessionDragComposition(', start + 1);
assert.ok(start >= 0 && end > start, 'drag composition raster budget helper must remain directly testable');
const fitDragCompositionRaster = new Function(`${source.slice(start, end)}; return fitDragCompositionRaster;`)();

test('integer crop rounding downscales a full DPR 2 page within the raw layer budget', () => {
  const rawBudget = Math.floor(48 * 1024 * 1024 / 3);
  const result = fitDragCompositionRaster({ x0: 0, y0: 0, x1: 460, y1: 330,
    displayWidth: 460, displayHeight: 330, requestedScale: 3.72,
    rawBudget, maxBitmapEdge: 4096 });
  assert.ok(result, 'a lower-resolution three-layer preview fits');
  assert.ok(result.width * result.height * 12 <= rawBudget);
  assert.ok(result.scale < 3.72 && result.scale > 2.9);
});

test('fractional crop origin and narrow memory limits never exceed bitmap budget', () => {
  for (const rawBudget of [512 * 1024, 2 * 1024 * 1024, 16 * 1024 * 1024]) {
    const result = fitDragCompositionRaster({ x0: 27.3, y0: 13.8,
      x1: 427.7, y1: 302.2, displayWidth: 460, displayHeight: 330,
      requestedScale: 4, rawBudget, maxBitmapEdge: 4096 });
    assert.ok(result);
    assert.ok(result.width * result.height * 12 <= rawBudget);
    assert.ok(result.width > 0 && result.height > 0);
  }
});

test('the displayed full-page crop uses the actual integer page-to-device scale', () => {
  const result = fitDragCompositionRaster({ x0: 0, y0: 0, x1: 612, y1: 600,
    displayWidth: 612, displayHeight: 600, requestedScale: 1.375,
    rawBudget: 16 * 1024 * 1024, maxBitmapEdge: 4096 });
  assert.ok(result);
  assert.equal(result.width, 842);
  assert.equal(result.height, 825);
  assert.equal(result.width / result.rasterScaleX, 612);
  assert.equal(result.height / result.rasterScaleY, 600);
  const zoom = 2.35;
  assert.equal((result.width / result.rasterScaleX) * zoom, 612 * zoom);
  assert.equal((result.height / result.rasterScaleY) * zoom, 600 * zoom);
});

test('fractional crop bounds use separate actual device scales after page rotation', () => {
  const displayWidth = 330, displayHeight = 460;
  const x0 = 17.3, y0 = 9.4, x1 = 276.8, y1 = 413.2;
  const result = fitDragCompositionRaster({ x0, y0, x1, y1, displayWidth,
    displayHeight, requestedScale: 1.375, rawBudget: 16 * 1024 * 1024,
    maxBitmapEdge: 4096 });
  assert.ok(result);
  assert.equal(result.rasterScaleX, result.fullWidth / displayWidth);
  assert.equal(result.rasterScaleY, result.fullHeight / displayHeight);
  assert.equal(result.cropLeft, Math.floor(x0 * result.rasterScaleX));
  assert.equal(result.cropTop, Math.floor(y0 * result.rasterScaleY));
  assert.equal(result.width, Math.ceil(x1 * result.rasterScaleX) - result.cropLeft);
  assert.equal(result.height, Math.ceil(y1 * result.rasterScaleY) - result.cropTop);
  const left = result.cropLeft / result.rasterScaleX;
  const top = result.cropTop / result.rasterScaleY;
  assert.ok(Math.abs(left * result.rasterScaleX - result.cropLeft) < 1e-9);
  assert.ok(Math.abs(top * result.rasterScaleY - result.cropTop) < 1e-9);
});

test('one crop layer and the target\'s own sprite fit about three times the pixels of three crop layers (PDF-F56)', () => {
  const rawBudget = 16 * 1024 * 1024;
  const crop = { x0: 0, y0: 0, x1: 360, y1: 225, displayWidth: 612, displayHeight: 792, rawBudget,
    maxBitmapEdge: 8192, requestedScale: 8 };
  const three = fitDragCompositionRaster(crop);
  const one = fitDragCompositionRaster({ ...crop, layers: 1, sprite: { x: 100, y: 100, width: 40, height: 12 } });
  assert.ok(three && one);
  assert.ok(one.width * one.height > 2.5 * three.width * three.height);
  const spriteWidth = Math.ceil(140 * one.rasterScaleX) - Math.floor(100 * one.rasterScaleX) + 16;
  const spriteHeight = Math.ceil(112 * one.rasterScaleY) - Math.floor(100 * one.rasterScaleY) + 16;
  assert.ok(4 * (one.width * one.height + spriteWidth * spriteHeight) <= rawBudget);
  const upper = fitDragCompositionRaster({ ...crop, layers: 2, sprite: { x: 100, y: 100, width: 40, height: 12 } });
  assert.ok(upper.scale < one.scale && upper.scale > three.scale);
});

test('the crop edge may reach 4096 device pixels (a 1920-pixel window at DPR 2)', () => {
  const result = fitDragCompositionRaster({ x0: 0, y0: 0, x1: 480, y1: 270, displayWidth: 612, displayHeight: 792,
    requestedScale: 8, rawBudget: 64 * 1024 * 1024, maxBitmapEdge: 8192, layers: 1, sprite: null });
  assert.ok(result);
  assert.equal(result.width, 3840);
});
