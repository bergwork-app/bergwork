import assert from 'node:assert/strict';
import test from 'node:test';
import { createMoveSnapIndex, resolveMoveSnap, MAX_SNAP_TARGETS } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/move-snapping.js';

const page = { x: 0, y: 0, w: 600, h: 800 };
const moving = { x: 20, y: 30, w: 40, h: 20 };
const target = { id: 'target', rect: { x: 120, y: 200, w: 80, h: 40 } };

test('snaps moved object edges and centers without changing frame or font geometry', () => {
  const index = createMoveSnapIndex(page, [target]);
  const result = resolveMoveSnap(index, moving, 98, 168);
  assert.deepEqual([result.dx, result.dy], [100, 170]);
  assert.deepEqual(result.guides.map(guide => [guide.axis, guide.position]), [['x', 120], ['y', 200]]);
  assert.equal(result.w, undefined);
  assert.equal(result.fontSize, undefined);
  assert.deepEqual(moving, { x: 20, y: 30, w: 40, h: 20 });
  const center = resolveMoveSnap(index, moving, 119, 181);
  assert.deepEqual([center.dx, center.dy], [120, 180]);
  assert.ok(center.guides.every(guide => guide.movingAnchor === 0.5 && guide.targetAnchor === 0.5));
});

test('screen-pixel threshold stays constant at different zoom levels', () => {
  const index = createMoveSnapIndex(page, [target]);
  assert.equal(resolveMoveSnap(index, moving, 96, 160, { zoom: 1 }).dx, 100);
  assert.equal(resolveMoveSnap(index, moving, 96, 160, { zoom: 2 }).dx, 96);
  assert.equal(resolveMoveSnap(index, moving, 98, 160, { zoom: 2 }).dx, 100);
});

test('Alt bypasses magnets while Shift still constrains the dominant display axis', () => {
  const index = createMoveSnapIndex(page, [target]);
  assert.deepEqual(resolveMoveSnap(index, moving, 98, 40, { altKey: true, shiftKey: true }), { dx: 98, dy: 0, guides: [] });
  const result = resolveMoveSnap(index, moving, 98, 40, { shiftKey: true });
  assert.equal(result.dx, 100);
  assert.equal(result.dy, 0);
  assert.deepEqual(result.guides.map(guide => guide.axis), ['x']);
});

test('hidden objects and all members of the dragged selection are excluded', () => {
  const index = createMoveSnapIndex(page, [target, { id: 'self', rect: moving },
    { id: 'hidden', hidden: true, rect: { x: 118, y: 198, w: 50, h: 50 } }], ['self', 'target']);
  assert.ok(index.x.every(entry => entry.source === 'page'));
  assert.equal(resolveMoveSnap(index, moving, 98, 168).guides.length, 0);
});

test('page edges and centers work in rotated display dimensions', () => {
  const index = createMoveSnapIndex({ x: 0, y: 0, w: 800, h: 600 });
  const result = resolveMoveSnap(index, moving, 359, 259);
  assert.deepEqual([result.dx, result.dy], [360, 260]);
  assert.deepEqual(result.guides.map(guide => [guide.position, guide.source]), [[400, 'page'], [300, 'page']]);
});

test('equal candidates are deterministic and object guides outrank coincident page guides', () => {
  const a = { id: 'a', rect: { x: 300, y: 200, w: 30, h: 20 } };
  const z = { ...a, id: 'z' };
  const first = resolveMoveSnap(createMoveSnapIndex(page, [z, a]), moving, 279, 169);
  const second = resolveMoveSnap(createMoveSnapIndex(page, [a, z]), moving, 279, 169);
  assert.deepEqual(first, second);
  assert.ok(first.guides.every(guide => guide.targetId === 'a'));
});

test('returning to the gesture origin and disabling magnets are exact no-ops', () => {
  const index = createMoveSnapIndex(page, [{ id: 'near', rect: { x: 22, y: 31, w: 40, h: 20 } }]);
  assert.deepEqual(resolveMoveSnap(index, moving, 0, 0), { dx: 0, dy: 0, guides: [] });
  assert.deepEqual(resolveMoveSnap(index, moving, 1, 2, { enabled: false }), { dx: 1, dy: 2, guides: [] });
});

test('invalid geometry is ignored and very large target sets degrade only to page guides', () => {
  const index = createMoveSnapIndex(page, [{ id: 'bad', rect: { ...moving, x: Infinity } }]);
  assert.equal(index.x.length, 3);
  assert.deepEqual(resolveMoveSnap(index, moving, 1, 2, { zoom: 0 }), { dx: 1, dy: 2, guides: [] });
  const limited = createMoveSnapIndex(page, Array.from({ length: MAX_SNAP_TARGETS + 1 }, () => target));
  assert.equal(limited.objectLimitExceeded, true);
  assert.equal(limited.x.length, 3);
  assert.ok(Object.isFrozen(limited) && Object.isFrozen(limited.x));
});

test('indexed nearest alignment agrees with an independent exhaustive search', () => {
  let seed = 62517;
  const random = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let sample = 0; sample < 200; sample++) {
    const targets = Array.from({ length: 35 }, (_, index) => ({ id: `object-${index}`,
      rect: { x: random() * 500, y: random() * 700, w: 8 + random() * 80, h: 8 + random() * 80 } }));
    const index = createMoveSnapIndex(page, targets);
    const dx = 5 + random() * 400, dy = 5 + random() * 600, zoom = 0.25 + random() * 4;
    const result = resolveMoveSnap(index, moving, dx, dy, { zoom });
    for (const [axis, delta, extent, key] of [['x', dx, 'w', 'dx'], ['y', dy, 'h', 'dy']]) {
      let nearest = null;
      for (const target of index[axis]) for (const anchor of [0, 0.5, 1]) {
        const correction = target.position - (moving[axis] + delta + moving[extent] * anchor);
        if (Math.abs(correction) <= 6 / zoom && (!nearest || Math.abs(correction) < Math.abs(nearest.correction))) {
          nearest = { correction };
        }
      }
      assert.ok(Math.abs(result[key] - (delta + (nearest?.correction || 0))) < 1e-10);
    }
  }
});
