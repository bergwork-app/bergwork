import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLayoutGuides, normalizePageGuides, displayPageGuides, sourceGuideForDisplay, rulerTicks, MAX_PAGE_GUIDES } from '../../../../../packages/pdf-editor/src/pdf-editor/model/layout-guides.js';
import { createMoveSnapIndex, resolveMoveSnap } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/move-snapping.js';

const page = { id: 'p1', width: 600, height: 800, rotation: 0 };
const guides = [{ id: 'vertical', axis: 'x', position: 123.75 }, { id: 'horizontal', axis: 'y', position: 215.5 }];

test('manual guides round-trip their physical source coordinates at all page rotations', () => {
  const expected = [
    [['x', 123.75], ['y', 215.5]], [['y', 123.75], ['x', 584.5]],
    [['x', 476.25], ['y', 584.5]], [['y', 476.25], ['x', 215.5]],
  ];
  for (const [index, rotation] of [0, 90, 180, 270].entries()) {
    const sheet = { ...page, rotation };
    const display = displayPageGuides(guides, sheet);
    assert.deepEqual(display.map(guide => [guide.axis, guide.position]), expected[index]);
    assert.deepEqual(display.map(guide => sourceGuideForDisplay(guide, sheet)), guides);
  }
  assert.deepEqual(displayPageGuides(guides, { ...page, rotation: 45 }), []);
  assert.deepEqual(displayPageGuides(guides, { ...page, width: NaN }), []);
});

test('project guide state retains only valid bounded page-scoped coordinates and copies inputs', () => {
  const value = { p1: [...guides, guides[0], { id: 'bad', axis: 'x', position: -1 },
    { id: 'bad2', axis: 'x', position: 601 }, { id: 'bad3', axis: 'y', position: Infinity },
    { id: 'bad4', axis: 'z', position: 4 }], other: guides };
  const normalized = normalizeLayoutGuides(value, [page]);
  assert.deepEqual(normalized, { p1: guides });
  normalized.p1[0].position = 99;
  assert.equal(value.p1[0].position, 123.75);
  assert.deepEqual(normalizeLayoutGuides(null), {});
  assert.equal(normalizePageGuides(Array.from({ length: 100 }, (_, index) => ({ id: String(index), axis: 'x', position: index })), page).length, MAX_PAGE_GUIDES);
});

test('rulers use physical unit values and screen-density bounds without rounding small pages away', () => {
  for (const zoom of [0.05, 0.5, 1, 4, 20]) for (const unit of ['pt', 'mm', 'in']) {
    const ticks = rulerTicks(800, zoom, unit);
    assert.ok(ticks.length > 0 && ticks.length <= 1001);
    assert.ok(ticks.every(tick => Number.isFinite(tick.position) && tick.position <= 800));
    const major = ticks.filter(tick => tick.major);
    if (major.length > 1) assert.ok((major[1].position - major[0].position) * zoom >= 48 - 1e-8);
  }
  assert.deepEqual(rulerTicks(100, NaN), []);
  assert.deepEqual(rulerTicks(Infinity, 1), []);
  assert.deepEqual(rulerTicks(100, 1, 'unknown'), []);
  assert.equal(rulerTicks(0.01, 1)[0].label, '0');
});

test('manual snap targets act on one axis, win exact ties, honor Alt and disappear when hidden', () => {
  const pageRect = { x: 0, y: 0, w: 600, h: 800 };
  const rect = { x: 10, y: 20, w: 30, h: 10 };
  const manual = [{ id: 'position', axis: 'x', position: 123 }];
  const index = createMoveSnapIndex(pageRect, [{ id: 'object', rect: { x: 123, y: 99, w: 100, h: 100 } }], [], manual);
  assert.equal(index.y.filter(target => target.source === 'manual').length, 0);
  const result = resolveMoveSnap(index, rect, 115, 33, { zoom: 1 });
  assert.equal(result.dx, 113);
  assert.equal(result.dy, 33);
  assert.equal(result.guides[0].targetId, 'guide:position');
  assert.equal(resolveMoveSnap(index, rect, 115, 33, { zoom: 1, altKey: true }).dx, 115);
  const hidden = createMoveSnapIndex(pageRect, [], [], []);
  assert.equal(resolveMoveSnap(hidden, rect, 115, 33, { zoom: 1 }).dx, 115);
});
