import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cropAspectRatio,
  cropDragRect,
  fittedCropRect,
  keepImageInView,
  sharpenImageData,
  transformElement,
  transformPoint,
  transformSize,
} from '../../vendor/build/src/image-tools-ops.js';

test('crop presets fit inside the image at the requested ratio', () => {
  assert.equal(cropAspectRatio('16:9', 400, 300), 16 / 9);
  assert.equal(cropAspectRatio('original', 400, 300), 4 / 3);
  assert.equal(cropAspectRatio('free', 400, 300), null);
  const square = fittedCropRect(400, 300, 1);
  assert.deepEqual(square, { x: 80, y: 30, w: 240, h: 240 });
});

test('a crop edge dragged past the image border stops there and the other edges stay', () => {
  const initial = { x: 100, y: 100, w: 200, h: 100 };
  const drag = (hit, dx, dy, ratio = null) => cropDragRect({
    hit, start: { x: 0, y: 0 }, point: { x: dx, y: dy }, initial, ratio, minSize: 4,
  }, 400, 300);
  assert.deepEqual(drag('w', -500, 0), { x: 0, y: 100, w: 300, h: 100 });
  assert.deepEqual(drag('se', 900, 900), { x: 100, y: 100, w: 300, h: 200 });
  assert.deepEqual(drag('e', -900, 0), { x: 100, y: 100, w: 4, h: 100 }, 'no flip across the opposite edge');
  assert.deepEqual(drag('move', -900, 900), { x: 0, y: 200, w: 200, h: 100 });
  // 2:1 lock: the right edge grows until the centred height reaches the border (top at 0 → h 300 is too tall).
  const locked = drag('e', 900, 0, 2);
  assert.equal(locked.x, 100);
  assert.ok(locked.x + locked.w <= 400 && locked.y >= 0 && locked.y + locked.h <= 300);
  assert.equal(locked.w / locked.h, 2);
  const corner = drag('nw', -900, -900, 2);
  assert.equal(corner.x + corner.w, 300);
  assert.equal(corner.y + corner.h, 200);
  assert.ok(corner.x >= 0 && corner.y >= 0);
  assert.equal(corner.w / corner.h, 2);
});

test('the view keeps a strip of the image inside the visible area', () => {
  const area = { x: 0, y: 50, width: 400, height: 300 };
  assert.deepEqual(keepImageInView({ x: -5000, y: 9000, scale: 1 }, 200, 100, area), { x: 96 - 200, y: 50 + 300 - 96, scale: 1 });
  assert.deepEqual(keepImageInView({ x: 10, y: 60, scale: 1 }, 200, 100, area), { x: 10, y: 60, scale: 1 });
  // A tiny image only needs to stay fully inside.
  assert.deepEqual(keepImageInView({ x: 900, y: -900, scale: 0.1 }, 200, 100, area), { x: 400 - 20, y: 50, scale: 0.1 });
});

test('rotation swaps the canvas and maps layer centers with it', () => {
  assert.deepEqual(transformSize(400, 300, 'rotate-right'), { width: 300, height: 400 });
  assert.deepEqual(transformPoint({ x: 20, y: 30 }, 400, 300, 'rotate-right'), { x: 270, y: 20 });
  const layer = transformElement({ id: 'text', x: 10, y: 20 }, { x: 10, y: 20, w: 100, h: 40 }, 400, 300, 'rotate-right');
  assert.equal(layer.rotation, 90);
  assert.deepEqual({ x: layer.x, y: layer.y }, { x: 210, y: 40 });
});

test('straighten expands the canvas and flips retain dimensions', () => {
  const size = transformSize(100, 50, 'straighten', 90);
  assert.ok(Math.abs(size.width - 50) <= 1);
  assert.ok(Math.abs(size.height - 100) <= 1);
  assert.deepEqual(transformSize(100, 50, 'flip-horizontal'), { width: 100, height: 50 });
});

test('sharpen changes edges while preserving alpha', () => {
  const data = new Uint8ClampedArray(3 * 3 * 4).fill(255);
  const center = (1 * 3 + 1) * 4;
  data[center] = 100;
  data[center + 1] = 100;
  data[center + 2] = 100;
  data[center + 3] = 127;
  const image = { width: 3, height: 3, data };
  sharpenImageData(image, 0.5);
  assert.ok(image.data[center] < 100);
  assert.equal(image.data[center + 3], 127);
});
