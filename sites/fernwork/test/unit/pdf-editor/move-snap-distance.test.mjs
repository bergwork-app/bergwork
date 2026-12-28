import test from 'node:test';
import assert from 'node:assert/strict';
import { snapGuideDistance, snapDistanceLabel, placeSnapDistanceLabel } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/move-snap-distance.js';

const targetRect = { x: 100, y: 200, w: 80, h: 40 };
test('vertical alignment measures the actual gap above and below a target object', () => {
  const guide = { axis: 'x', position: 100, targetRect, source: 'object' };
  assert.deepEqual(snapGuideDistance(guide, { x: 100, y: 70, w: 50, h: 30 }),
    { axis: 'y', position: 100, start: 100, end: 200, length: 100 });
  assert.deepEqual(snapGuideDistance(guide, { x: 100, y: 300, w: 50, h: 30 }),
    { axis: 'y', position: 100, start: 240, end: 300, length: 60 });
  assert.equal(snapGuideDistance(guide, { x: 100, y: 220, w: 50, h: 30 }), null);
  assert.equal(snapGuideDistance(guide, { x: 100, y: 170, w: 50, h: 30 }), null);
});

test('horizontal alignment and page guides use display axes and the nearest page edge', () => {
  assert.deepEqual(snapGuideDistance({ axis: 'y', position: 200, targetRect, source: 'object' },
    { x: 250, y: 200, w: 50, h: 30 }), { axis: 'x', position: 200, start: 180, end: 250, length: 70 });
  const page = { axis: 'x', position: 400, targetRect: { x: 0, y: 0, w: 800, h: 600 }, source: 'page' };
  assert.equal(snapGuideDistance(page, { x: 400, y: 70, w: 50, h: 30 }).length, 70);
  assert.deepEqual(snapGuideDistance(page, { x: 400, y: 500, w: 50, h: 30 }),
    { axis: 'y', position: 400, start: 530, end: 600, length: 70 });
  assert.equal(snapGuideDistance(page, { x: 400, y: -1, w: 50, h: 30 }), null);
});

test('invalid inputs cannot leak NaN or misleading zero distances into the UI', () => {
  const guide = { axis: 'x', position: 100, targetRect, source: 'object' };
  assert.equal(snapGuideDistance(guide, { x: 100, y: NaN, w: 50, h: 30 }), null);
  assert.equal(snapGuideDistance({ ...guide, axis: 'z' }, targetRect), null);
  assert.equal(snapDistanceLabel(NaN), '');
  assert.equal(snapDistanceLabel(0), '');
  assert.equal(snapDistanceLabel(72), '72 pt');
  assert.equal(snapDistanceLabel(12.56), '12.6 pt');
  assert.equal(snapDistanceLabel(0.0042), '0.0042 pt');
});

test('distance labels avoid rotate/resize controls and earlier labels inside the page', () => {
  const page = { x: 0, y: 0, w: 280, h: 600 };
  const handle = { x: 145, y: 10, w: 44, h: 44 };
  const first = placeSnapDistanceLabel({ x: 140, y: 22 }, page, [handle]);
  assert.ok(first);
  assert.ok(first.rect.x + first.rect.w <= handle.x - 4 || first.rect.y >= handle.y + handle.h + 4);
  const second = placeSnapDistanceLabel(first, page, [handle, first.rect]);
  assert.ok(second);
  assert.ok(second.rect.x >= 0 && second.rect.x + second.rect.w <= 280);
  assert.ok(second.rect.y >= 0 && second.rect.y + second.rect.h <= 600);
  assert.notDeepEqual(second, first);
  assert.equal(placeSnapDistanceLabel({ x: 5, y: 5 }, page, [page]), null);
  assert.equal(placeSnapDistanceLabel({ x: NaN, y: 5 }, page), null);
});
