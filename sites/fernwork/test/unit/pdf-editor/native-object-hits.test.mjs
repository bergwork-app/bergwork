// XC-7: native objects hit as data (interaction/native-object-hits.js). The browser comparison on real pages is
// pdf-native-hit-data.spec.ts; these pin the geometry and the order on small cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  flattenSvgPath, mergeStackPaint, nativeHitCandidate, nativeHitsAt, nodeBox, rankedNativeHitsAt, windingNumber,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-object-hits.js';
import { clickTarget } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/selection-stack.js';

const image = (key, x, y, w, h, extra = {}) => ({ key, typeName: 'image', x, y, w, h, z: 100, order: 0, ...extra });
const text = (key, x, y, w, h, extra = {}) => ({ key, typeName: 'text', text: true, x, y, w, h, z: 100, order: 0, ...extra });
const path = (key, x, y, w, h, pathD, extra = {}) => ({ key, typeName: 'path', x, y, w, h, pathD, z: 100, order: 0, ...extra });
const line = (key, a, b, extra = {}) => ({
  key, typeName: 'path', x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y),
  line: { a, b }, z: 100, order: 0, ...extra,
});

test('a box takes the press inside its node, which is at least 8 px', () => {
  const box = image('i', 10, 10, 2, 2);
  assert.deepEqual(nodeBox(box, 1), { left: 10, top: 10, width: 8, height: 8 });
  assert.ok(nativeHitCandidate(box, { x: 17, y: 17 }, 1));
  assert.equal(nativeHitCandidate(box, { x: 18.5, y: 17 }, 1), null);
  // At 200 % the same object is 8 px too (2 × 2 = 4 < 8), from 20 px.
  assert.ok(nativeHitCandidate(box, { x: 27, y: 27 }, 2));
  const hit = nativeHitCandidate(text('t', 0, 0, 100, 20), { x: 50, y: 10 }, 1);
  assert.equal(hit.text, true);
  assert.equal(hit.area, 100 * 20);
  assert.equal(hit.distance, Infinity);
});

test('a turned object is hit inside its quad polygon, not in the corners of its box', () => {
  // A diamond in a 100 × 100 box; the polygon is stretched over the node inside its 1 px border.
  const diamond = image('d', 0, 0, 100, 100, { quad: true, quadPoints: [{ x: 50, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 50 }] });
  const centre = nativeHitCandidate(diamond, { x: 50, y: 50 }, 1);
  assert.ok(centre);
  assert.equal(centre.area, 100 * 100, 'measured by its node box, as before');
  assert.equal(nativeHitCandidate(diamond, { x: 8, y: 8 }, 1), null, 'a corner of the box outside the diamond');
});

test('a turned object without its quad and an unfilled path inside take no press', () => {
  assert.equal(nativeHitCandidate(image('q', 0, 0, 100, 100, { quad: true }), { x: 50, y: 50 }, 1), null);
  const square = path('p', 0, 0, 100, 100, 'M 0 0 L 100 0 L 100 100 L 0 100 Z');
  assert.equal(nativeHitCandidate(square, { x: 50, y: 50 }, 1), null, 'inside, far from the outline');
  assert.ok(nativeHitCandidate(square, { x: 50, y: 4 }, 1), 'near the outline (the 10 px stroke)');
  assert.equal(nativeHitCandidate(square, { x: 50, y: -6 }, 1), null, 'beyond the stroke');
  assert.equal(nativeHitCandidate(path('n', 0, 0, 100, 100, ''), { x: 50, y: 1 }, 1), null, 'no outline, no box');
});

test('a filled path takes the press inside (nonzero rule); its edge is no line', () => {
  const square = path('f', 0, 0, 100, 100, 'M 0 0 L 100 0 L 100 100 L 0 100 Z', { interior: true, fillAttr: true });
  const inside = nativeHitCandidate(square, { x: 50, y: 50 }, 1);
  assert.ok(inside);
  assert.equal(inside.stroke, false);
  assert.ok(inside.area > 9000);
  const edge = nativeHitCandidate(square, { x: 50, y: 2 }, 1);
  assert.equal(edge.stroke, false, 'a filled area is no line near its edge');
  // A ring drawn as two subpaths in the same direction: nonzero fills the hole too, as the browser did.
  const ring = 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 30 30 L 70 30 L 70 70 L 30 70 Z';
  assert.equal(windingNumber(flattenSvgPath(ring), { x: 50, y: 50 }), 2);
  const evenRing = 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 30 30 L 30 70 L 70 70 L 70 30 Z';
  assert.equal(windingNumber(flattenSvgPath(evenRing), { x: 50, y: 50 }), 0);
});

test('a curve is hit along the curve, measured like the hit rule (anchors)', () => {
  // A flat arc from (0, 50) to (100, 50) bulging up to about y = 12.5.
  const arc = path('c', 0, 0, 100, 50, 'M 0 50 C 0 0 100 0 100 50', { strokeAttr: true });
  const top = nativeHitCandidate(arc, { x: 50, y: 14 }, 1);
  assert.ok(top, 'on the curve, far from the chord through its anchors');
  // The hit rule's distance uses the anchors (selection-stack.js svgPathPolylines), as before.
  assert.ok(top.distance > 30);
  assert.equal(top.stroke, false);
  assert.equal(nativeHitCandidate(arc, { x: 50, y: 40 }, 1), null, 'under the curve, inside its unfilled body');
});

test('a straight line is hit within 5 px of its stroke and counts as a line', () => {
  const l = line('l', { x: 10, y: 10 }, { x: 110, y: 10 });
  const near = nativeHitCandidate(l, { x: 60, y: 14 }, 1);
  assert.ok(near);
  assert.equal(near.stroke, true);
  assert.equal(near.area, 0);
  assert.equal(nativeHitCandidate(l, { x: 60, y: 17 }, 1), null);
  // The ends are measured inside the node's 1 px border, like the browser's SVG.
  assert.ok(Math.abs(near.distance - 3) < 1e-9);
});

test('paint order: higher z first, then the later node; ranking text, lines, then the smallest area', () => {
  const shapes = [
    image('big', 0, 0, 200, 200, { order: 0 }),
    image('small', 40, 40, 40, 40, { order: 1 }),
    path('area', 0, 0, 300, 300, 'M 0 0 L 300 0 L 300 300 L 0 300 Z', { interior: true, fillAttr: true, order: 2, z: 50 }),
    line('wire', { x: 0, y: 60 }, { x: 200, y: 60 }, { order: 3 }),
    text('label', 55, 50, 30, 20, { order: 4, z: 90 }),
  ];
  const hits = nativeHitsAt(shapes, { x: 60, y: 61 }, 1);
  assert.deepEqual(hits.map(hit => hit.key), ['wire', 'small', 'big', 'label', 'area']);
  const ranked = rankedNativeHitsAt(shapes, { x: 60, y: 61 }, 1);
  assert.deepEqual(ranked.map(hit => hit.key), ['label', 'wire', 'small', 'big', 'area']);
  assert.equal(clickTarget(ranked).key, 'label');
  // Away from the label and the wire: the smaller image wins over the bigger one painted below it.
  assert.equal(clickTarget(rankedNativeHitsAt(shapes, { x: 45, y: 75 }, 1)).key, 'small');
  // A page-sized background never takes a click.
  const page = [image('scan', 0, 0, 600, 800, { background: true }), image('logo', 10, 10, 50, 50, { order: 1 })];
  assert.equal(clickTarget(rankedNativeHitsAt(page, { x: 300, y: 300 }, 1)), null);
  assert.equal(clickTarget(rankedNativeHitsAt(page, { x: 20, y: 20 }, 1)).key, 'logo');
});

test('merging DOM and data candidates places other layers around the native layer and its nodes by z-index', () => {
  const dom = [
    { key: 'text:a', paint: 0, place: { above: true } },
    { key: 'nativeObject:sel', paint: 1, place: { z: 1_000_000_100 } },
    { key: 'nativeObject:edited', paint: 2, place: { z: 150 } },
    { key: 'image:b', paint: 3, place: { above: false } },
  ];
  const data = [{ key: 'nativeObject:x', paint: 0, z: 200 }, { key: 'nativeObject:y', paint: 1, z: 120 }];
  const merged = mergeStackPaint(dom, data, candidate => candidate.place);
  assert.deepEqual(merged.map(candidate => [candidate.key, candidate.paint]), [
    ['text:a', 0], ['nativeObject:sel', 1], ['nativeObject:x', 2], ['nativeObject:edited', 3], ['nativeObject:y', 4], ['image:b', 5],
  ]);
});

test('a path is laid out at one scale: its SVG is as wide as the node, as high as its viewBox makes it', () => {
  // A flat path 76.6 × 4.24 at 100 %: the node is 8 px high (its minimum), the SVG inside only 74.6 × 4.13.
  const flat = path('flat', 0, 0, 76.6, 4.24, 'M 0.5 0.5 L 76.1 0.5 L 76.1 3.74 L 0.5 3.74 Z', { interior: true, fillAttr: true });
  assert.ok(nativeHitCandidate(flat, { x: 40, y: 3 }, 1));
  const hit = nativeHitCandidate(flat, { x: 40, y: 3 }, 1);
  assert.ok(Math.abs(hit.area - (75.6 * 3.24) * (74.6 / 76.6) ** 2) < 0.5);
});
