import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeTextPreviewUpperPaint,
  textPreviewRasterSafety,
  TEXT_PREVIEW_MAX_UPPER_PAINT_OBSTACLES,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-preview-paint-order.js';

const pageBounds = { x: 0, y: 0, width: 600, height: 800 };
const sourceBounds = { x: 40, y: 50, width: 80, height: 30 };

test('permits raster only when source and translated destination avoid upper paint', () => {
  const order = normalizeTextPreviewUpperPaint({
    targetObjectIndex: 3, pageBounds, aaPadding: 1,
    obstacles: [{ objectIndex: 4, bounds: { x: 300, y: 300, width: 20, height: 20 } }],
  });
  assert.equal(order.valid, true);
  assert.deepEqual(textPreviewRasterSafety(order, { sourceBounds, dx: 100, dy: 20 }), {
    safe: true, reason: '', destination: { x: 140, y: 70, width: 80, height: 30 },
  });
  assert.equal(textPreviewRasterSafety(order, { sourceBounds, dx: 200, dy: 240 }).safe, false);
});

test('source overlap and AA-edge contact both fail closed', () => {
  const sourceOverlap = normalizeTextPreviewUpperPaint({
    targetObjectIndex: 1, pageBounds, obstacles: [{ objectIndex: 2, bounds: { x: 60, y: 55, width: 5, height: 5 } }],
  });
  assert.equal(textPreviewRasterSafety(sourceOverlap, { sourceBounds, dx: 400, dy: 0 }).reason, 'upper-paint-overlap');
  const paddedContact = normalizeTextPreviewUpperPaint({
    targetObjectIndex: 1, pageBounds, aaPadding: 2,
    obstacles: [{ objectIndex: 2, bounds: { x: 124, y: 50, width: 5, height: 5 } }],
  });
  assert.equal(textPreviewRasterSafety(paddedContact, { sourceBounds, dx: 0, dy: 0 }).safe, false);
});

test('translation outside the proven source page requires an outline', () => {
  const order = normalizeTextPreviewUpperPaint({
    targetObjectIndex: 1, pageBounds, obstacles: [],
  });
  assert.equal(textPreviewRasterSafety(order, { sourceBounds, dx: 480, dy: 0 }).safe, true);
  assert.deepEqual(textPreviewRasterSafety(order, { sourceBounds, dx: 481, dy: 0 }), {
    safe: false, reason: 'destination-outside-proven-page',
  });
  assert.equal(textPreviewRasterSafety(order, { sourceBounds, dx: 0, dy: -51 }).reason,
    'destination-outside-proven-page');
});

test('unknown geometry becomes a conservative whole-page obstacle', () => {
  const order = normalizeTextPreviewUpperPaint({
    targetObjectIndex: 7, pageBounds, obstacles: [{ objectIndex: 8, bounds: null }],
  });
  assert.equal(order.valid, true);
  assert.deepEqual(order.obstacles, [pageBounds]);
  assert.equal(textPreviewRasterSafety(order, { sourceBounds, dx: 0, dy: 0 }).safe, false);
});

test('malformed or ambiguous ordering and malformed translations reject', () => {
  for (const obstacles of [
    [{ objectIndex: 3, bounds: sourceBounds }],
    [{ objectIndex: 5, bounds: sourceBounds }, { objectIndex: 5, bounds: sourceBounds }],
    [{ objectIndex: 6, bounds: sourceBounds }, { objectIndex: 5, bounds: sourceBounds }],
    [{ objectIndex: NaN, bounds: sourceBounds }],
    [{ objectIndex: '4', bounds: sourceBounds }],
  ]) assert.equal(normalizeTextPreviewUpperPaint({ targetObjectIndex: 3, pageBounds, obstacles }).valid, false);
  const valid = normalizeTextPreviewUpperPaint({ targetObjectIndex: 3, pageBounds, obstacles: [] });
  assert.equal(textPreviewRasterSafety(valid, { sourceBounds, dx: NaN, dy: 0 }).safe, false);
  assert.equal(textPreviewRasterSafety(valid, { sourceBounds, dx: null, dy: 0 }).safe, false);
  assert.equal(textPreviewRasterSafety(valid, { sourceBounds, dx: 1e9, dy: 0 }).safe, false);
  assert.equal(normalizeTextPreviewUpperPaint({ targetObjectIndex: 3, pageBounds: null, obstacles: [] }).valid, false);
});

test('forged normalized values cannot bypass padding, bounds or pointer-work caps', () => {
  for (const paintOrder of [
    { valid: true, pageBounds, obstacles: [], aaPadding: undefined },
    { valid: true, pageBounds, obstacles: [], aaPadding: -1 },
    { valid: true, pageBounds, obstacles: [], aaPadding: 65 },
    { valid: true, pageBounds, obstacles: [{ bounds: null }], aaPadding: 1 },
    { valid: true, pageBounds, obstacles: Array.from({ length: 129 }, () => sourceBounds), aaPadding: 1 },
    { valid: true, obstacles: [], aaPadding: 1 },
  ]) assert.equal(textPreviewRasterSafety(paintOrder, { sourceBounds, dx: 0, dy: 0 }).safe, false);
  assert.equal(textPreviewRasterSafety(
    { valid: true, pageBounds, obstacles: [], aaPadding: 1 },
    { sourceBounds: { x: 1e9, y: 0, width: 20, height: 20 }, dx: 20, dy: 0 },
  ).safe, false);
  assert.equal(normalizeTextPreviewUpperPaint({
    targetObjectIndex: 1, pageBounds,
    obstacles: Array.from({ length: 100_001 }, (_, index) => ({ objectIndex: index + 2, bounds: sourceBounds })),
  }).valid, false);
});

test('oversized lists collapse once to a conservative union for bounded pointer work', () => {
  const obstacles = Array.from({ length: TEXT_PREVIEW_MAX_UPPER_PAINT_OBSTACLES + 1 }, (_, index) => ({
    objectIndex: index + 2,
    bounds: { x: 300 + index, y: 400, width: 1, height: 1 },
  }));
  const order = normalizeTextPreviewUpperPaint({ targetObjectIndex: 1, pageBounds, obstacles });
  assert.equal(order.valid, true);
  assert.equal(order.reason, 'obstacle-union');
  assert.equal(order.obstacles.length, 1);
  assert.deepEqual(order.obstacles[0], { x: 300, y: 400, width: 129, height: 1 });
  assert.equal(textPreviewRasterSafety(order, { sourceBounds, dx: 270, dy: 350 }).safe, false);
});
