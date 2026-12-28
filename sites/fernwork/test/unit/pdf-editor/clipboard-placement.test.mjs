import test from 'node:test';
import assert from 'node:assert/strict';
import { clipboardPlacementOffset } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/clipboard-placement.js';

test('clipboard preserves the familiar offset when the whole selection fits', () => {
  assert.deepEqual(clipboardPlacementOffset([{ x: 40, y: 60, w: 100, h: 40 }], { width: 420, height: 420 }), { x: 16, y: 16 });
});
test('clipboard returns a large-page selection to a small visible page without scaling', () => {
  const rects = [{ x: 1400, y: 2200, w: 100, h: 40 }, { x: 1530, y: 2240, w: 60, h: 30 }];
  const before = structuredClone(rects);
  assert.deepEqual(clipboardPlacementOffset(rects, { width: 220, height: 180 }), { x: -1370, y: -2090 });
  assert.deepEqual(rects, before);
});
test('oversized objects remain original size with their top-left reachable', () => {
  assert.deepEqual(clipboardPlacementOffset([{ x: 500, y: 800, w: 800, h: 300 }], { width: 200, height: 150 }), { x: -500, y: -800 });
});
