// Dimension lines move parallel to themselves, and measuring snaps to ends, crossings, midpoints and lines
// (Rückmeldung 2026-12-22).
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { DIMENSION_STYLE, dimensionLayout, dimensionOffset, dimensionStyle } from '../../../../../packages/pdf-editor/src/pdf-editor/model/dimension.js';
import { createMeasureSnap, pathSegmentsFromObjects } from '../../../../../packages/pdf-editor/src/pdf-editor/model/measure-snap.js';

const near = (a, b) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, `${JSON.stringify(a)} ≈ ${JSON.stringify(b)}`);

test('the dimension line moves across the measuring direction only, the measured points stay', () => {
  const points = [{ x: 10, y: 20 }, { x: 110, y: 20 }];
  const offset = dimensionOffset(points, { x: 500, y: 50 });
  assert.equal(offset, 30);
  const layout = dimensionLayout(points, { offset, gap: 2, overshoot: 4 });
  near(layout.line[0], { x: 10, y: 50 });
  near(layout.line[1], { x: 110, y: 50 });
  near(layout.extensions[0][0], { x: 10, y: 22 });
  near(layout.extensions[0][1], { x: 10, y: 54 });
  // The other side: gap and overshoot turn with it.
  const below = dimensionLayout(points, { offset: -30, gap: 2, overshoot: 4 });
  near(below.extensions[1][0], { x: 110, y: 18 });
  near(below.extensions[1][1], { x: 110, y: -14 });
  assert.deepEqual(dimensionLayout(points, { offset: 0 }).extensions, []);
});

test('a chain keeps one straight dimension line over points at different heights', () => {
  const { line, extensions } = dimensionLayout([{ x: 0, y: 0 }, { x: 40, y: 12 }, { x: 100, y: 0 }], { offset: 30, gap: 2, overshoot: 4 });
  assert.deepEqual(line.map(point => Math.round(point.y)), [30, 30, 30]);
  near(line[1], { x: 40, y: 30 });
  near(extensions[1][0], { x: 40, y: 14 });
});

test('style fields are valid or the default', () => {
  assert.deepEqual(dimensionStyle({}), { ...DIMENSION_STYLE });
  assert.equal(dimensionStyle({ ends: 'arrow', gap: 0 }).gap, 0);
  assert.equal(dimensionStyle({ ends: 'heart', fontSize: 1 }).ends, 'bar');
  assert.equal(dimensionStyle({ fontSize: 1 }).fontSize, 4);
});

test('measuring snaps to an end before a crossing, a midpoint and the line itself', () => {
  const snap = createMeasureSnap({ segments: [
    { a: { x: 0, y: 0 }, b: { x: 200, y: 0 } }, { a: { x: 50, y: -50 }, b: { x: 50, y: 70 } },
  ] });
  assert.deepEqual(snap.nearest({ x: 3, y: 3 }, 8), { x: 0, y: 0, type: 'end' });
  assert.deepEqual(snap.nearest({ x: 53, y: 2 }, 8), { x: 50, y: 0, type: 'crossing' });
  assert.deepEqual(snap.nearest({ x: 103, y: 2 }, 8), { x: 100, y: 0, type: 'middle' });
  assert.deepEqual(snap.nearest({ x: 150, y: 4 }, 8), { x: 150, y: 0, type: 'line' });
  assert.equal(snap.nearest({ x: 150, y: 40 }, 8), null);
});

test('segments of a closed path include its closing side, in page space', () => {
  const object = { typeName: 'path', pageMatrix: { a: 2, b: 0, c: 0, d: 2, e: 10, f: 0 }, path: { sampledSegments: [
    { type: 2, point: { x: 0, y: 0 } }, { type: 0, point: { x: 10, y: 0 } }, { type: 0, point: { x: 10, y: 10 }, close: true }] } };
  const segments = pathSegmentsFromObjects([object]);
  assert.equal(segments.length, 3);
  assert.deepEqual(segments[2], { a: { x: 30, y: 20 }, b: { x: 10, y: 0 } });
});

test('measure snaps to the turned corners and edges of rectangles and placed images', () => {
  const layer = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/measure-layer.jsx', import.meta.url), 'utf8');
  const segments = new Function(layer.slice(layer.indexOf('function viewBoxOf('), layer.indexOf('function SnapMark('))
    .replaceAll('export function ', 'function ') + '\nreturn shapeSegments;')();
  const page = { width: 400, height: 300, rotation: 90, viewBox: [20, 40, 420, 340] };
  const rect = { type: 'rect', x: 100, y: 80, w: 80, h: 40, angle: Math.PI / 4 };
  const image = { ...rect, type: 'image' };
  const placed = { ...image, liveStableId: 'photo', liveCommitted: true };
  const quad = [{ x: 20, y: 70 }, { x: 60, y: 100 }, { x: 45, y: 120 }, { x: 5, y: 90 }];
  const k = Math.SQRT1_2;
  for (const [shape, a, mid] of [
    [rect, { x: 120 - 60 * k, y: 180 - 20 * k }, { x: 120 - 20 * k, y: 180 + 20 * k }],
    [image, { x: 100, y: 220 }, { x: 100 + 20 * k, y: 220 + 20 * k }],
    [placed, quad[0], { x: 40, y: 85 }],
  ]) {
    const snap = createMeasureSnap({ segments: segments(page, [shape], [{ typeName: 'image', stableId: 'photo', pageQuad: quad }]) });
    assert.equal(snap.nearest(a, 0.1)?.type, 'end');
    assert.equal(snap.nearest(mid, 0.1)?.type, 'middle');
    assert.equal(snap.nearest({ x: 100, y: 140 }, 0.1), null);
  }
});
