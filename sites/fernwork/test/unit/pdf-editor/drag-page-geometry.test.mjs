import assert from 'node:assert/strict';
import test from 'node:test';
import { captureDragPageAnchor, dragPageDelta, logicalDragDimension,
  pointerMovedBeyondSlop } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-page-geometry.js';

test('page anchor follows an off-center pointer through scroll and transient zoom', () => {
  const page = { width: 612, height: 792 };
  const startRect = { left: 100, top: 200, width: 612, height: 792 };
  const start = { clientX: 130, clientY: 245 }; // 30,45 inside the page, not object center
  const anchor = captureDragPageAnchor(start, startRect, page);
  const moved = dragPageDelta(anchor, { clientX: 172, clientY: 223 }, startRect);
  assert.deepEqual([moved.dx, moved.dy], [42, -22]);
  const scrolled = dragPageDelta(anchor, { clientX: 172, clientY: 223 },
    { left: 100, top: 120, width: 612, height: 792 });
  assert.deepEqual([scrolled.dx, scrolled.dy], [42, 58]);
  const transformed = dragPageDelta(anchor, { clientX: 172, clientY: 223 },
    { left: 100, top: 120, width: 918, height: 1188 });
  assert.ok(Math.abs(transformed.dx - 18) < 1e-9);
  assert.ok(Math.abs(transformed.dy - (103 / 1.5 - 45)) < 1e-9);
});

test('8px CSS hitbox never inflates native geometry and newer draft wins', () => {
  const zoom = 0.10364583333333334;
  assert.equal(logicalDragDimension(8, 61, zoom), 61);
  assert.equal(logicalDragDimension(8, 61, zoom, 59), 59);
  assert.equal(logicalDragDimension(26, 61, zoom), 26 / zoom);
});

test('invalid or detached page geometry fails closed', () => {
  assert.equal(captureDragPageAnchor({ clientX: 1, clientY: 1 },
    { left: 0, top: 0, width: 0, height: 5 }, { width: 612, height: 792 }), null);
  assert.equal(dragPageDelta(null, { clientX: 1, clientY: 1 },
    { left: 0, top: 0, width: 612, height: 792 }), null);
});

test('stationary pointer does not arm after page motion alone', () => {
  const pointer = { clientX: 130, clientY: 245 };
  const anchor = captureDragPageAnchor(pointer,
    { left: 100, top: 200, width: 612, height: 792 }, { width: 612, height: 792 });
  assert.equal(pointerMovedBeyondSlop(pointer, pointer, 4), false);
  assert.equal(dragPageDelta(anchor, pointer,
    { left: 100, top: 120, width: 612, height: 792 }).dy, 80);
  assert.equal(pointerMovedBeyondSlop(pointer, { clientX: 135, clientY: 245 }, 4), true);
});
