// Drawing, resizing and turning shapes with Shift and Ctrl, one shape or a selection, as in PowerPoint (Rückmeldung 2026-12-22).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  drawnCorners, drawnCornersOnPage, frameScale, groupTransformPoint, lineEnds, resizeFromCentre,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/shape-gestures.js';

import { shapeResizeHandles } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/object-handle-styles.js';

const round = value => JSON.parse(JSON.stringify(value, (_, item) => (typeof item === 'number' ? Math.round(item * 1000) / 1000 + 0 : item)));

test('Shift draws a square or a straight line, Ctrl from the centre', () => {
  const start = { x: 100, y: 100 };
  assert.deepEqual(drawnCorners({ start, end: { x: 160, y: 80 }, shift: true }), { start, end: { x: 160, y: 40 } });
  assert.deepEqual(round(drawnCorners({ start, end: { x: 200, y: 108 }, line: true, shift: true })).end, { x: 200, y: 100 });
  assert.deepEqual(drawnCorners({ start, end: { x: 130, y: 120 }, ctrl: true }), { start: { x: 70, y: 80 }, end: { x: 130, y: 120 } });
  assert.deepEqual(drawnCorners({ start, end: { x: 130, y: 120 } }), { start, end: { x: 130, y: 120 } });
});

test('a square at the page edge stays a square on the page', () => {
  const page = { left: 0, top: 0, right: 200, bottom: 120 };
  assert.deepEqual(drawnCornersOnPage({ start: { x: 100, y: 100 }, end: { x: 180, y: 110 }, shift: true }, page).end, { x: 120, y: 120 });
});

test('Ctrl resizes about the centre', () => {
  const box = { x: 10, y: 10, w: 100, h: 50 };
  const east = (dx) => ({ x: box.x, y: box.y, w: box.w + dx, h: box.h });
  assert.deepEqual(resizeFromCentre(box, east, 20, 0), { x: -10, y: 10, w: 140, h: 50 });
});

test('every corner of a selection scales about the opposite one', () => {
  const bounds = { x: 0, y: 0, w: 200, h: 100 };
  assert.deepEqual(frameScale(bounds, 'se', 100, 0), { scaleX: 1.5, scaleY: 1.5, anchor: { x: 0, y: 0 } });
  assert.deepEqual(frameScale(bounds, 'nw', 100, 50), { scaleX: 0.5, scaleY: 0.5, anchor: { x: 200, y: 100 } });
  assert.deepEqual(frameScale(bounds, 'se', 50, 0, { ctrl: true }).anchor, { x: 100, y: 50 });
});

test('a line in a turned selection turns with its ends', () => {
  const bounds = { x: 0, y: 0, w: 200, h: 100 };
  const [a, b] = lineEnds({ x: 40, y: 40, x1: 10, y1: 10, x2: 110, y2: 10 });
  const turned = [a, b].map(point => groupTransformPoint({ kind: 'rotate', degrees: 90 }, bounds, point));
  assert.deepEqual(round(turned), [{ x: 100, y: 0 }, { x: 100, y: 100 }]);
});

test('side handles need room between them: a small shape can still be moved with a finger', () => {
  assert.equal(shapeResizeHandles(200, 160).length, 8);
  assert.deepEqual(shapeResizeHandles(200, 20), ['nw', 'n', 'ne', 'se', 's', 'sw']);
  assert.deepEqual(shapeResizeHandles(48, 48, { coarse: true }), ['nw', 'ne', 'se', 'sw']);
});
