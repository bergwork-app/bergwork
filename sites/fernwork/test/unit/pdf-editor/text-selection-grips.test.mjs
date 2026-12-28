import test from 'node:test';
import assert from 'node:assert/strict';
import { gripPosition } from '../../../../../packages/pdf-editor/src/pdf-editor/ui/text-selection-grips.js';

test('phone selection grips stay eight CSS pixels beyond the glyph edge at every zoom and rotation', () => {
  const stop = { x: 50, y: 80 };
  const zoom = { x: 2, y: 3 };
  assert.deepEqual(gripPosition(stop, { x: 0, y: -7 }, zoom), { x: 100, y: 211 });
  assert.deepEqual(gripPosition(stop, { x: 4, y: 0 }, zoom), { x: 116, y: 240 });
  const point = gripPosition(stop, { x: -6, y: 3 }, zoom);
  assert.equal(point.x, 88 - 8 * 4 / 5);
  assert.equal(point.y, 249 + 8 * 3 / 5);
});
