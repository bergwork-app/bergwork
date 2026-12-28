// Which resize handles an upright object shows: a short text box drops the side handles its corners crowd, and past the
// page edge a corner pulled in onto another one goes (page-edge-grips-rest).
// Run: node --test sites/fernwork/test/unit/pdf-editor/visible-resize-handles.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visibleResizeHandles } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/object-handle-styles.js';

const page = { width: 595, height: 842, rotation: 0 };
const eight = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const corners = ['nw', 'ne', 'se', 'sw'];

test('a text box tall and wide enough keeps all eight handles, with a mouse and with touch', () => {
  const box = { left: 515, top: 200, width: 68, height: 25.19 };
  assert.deepEqual(visibleResizeHandles(eight, box, page, 1), eight);
  assert.deepEqual(visibleResizeHandles(eight, box, page, 1, { coarse: true }), eight);
});

test('a one-line text box shorter than its corners need drops E and W, with a mouse and with touch', () => {
  assert.deepEqual(visibleResizeHandles(eight, { left: 300, top: 200, width: 41, height: 15 }, page, 1),
    ['nw', 'n', 'ne', 'se', 's', 'sw']);
  assert.deepEqual(visibleResizeHandles(eight, { left: 300, top: 200, width: 41, height: 20 }, page, 1, { coarse: true }),
    ['nw', 'n', 'ne', 'se', 's', 'sw']);
  assert.deepEqual(visibleResizeHandles(eight, { left: 300, top: 200, width: 41, height: 25 }, page, 1, { coarse: true }), eight);
});

test('a narrow box drops N and S; a tiny one keeps one corner of each crowded pair', () => {
  assert.deepEqual(visibleResizeHandles(eight, { left: 300, top: 200, width: 18, height: 60 }, page, 1),
    ['nw', 'ne', 'e', 'se', 'sw', 'w']);
  assert.deepEqual(visibleResizeHandles(corners, { left: 300, top: 300, width: 2, height: 2 }, page, 1), ['nw']);
});

test('past the right edge the corners pulled in stay while there is room, and go when they would sit on the near ones', () => {
  assert.deepEqual(visibleResizeHandles(corners, { left: 475, top: 200, width: 270, height: 80 }, page, 1), corners);
  assert.deepEqual(visibleResizeHandles(corners, { left: 585, top: 200, width: 270, height: 80 }, page, 1), ['nw', 'sw']);
  assert.deepEqual(visibleResizeHandles(corners, { left: -265, top: 200, width: 270, height: 80 }, page, 1), ['ne', 'se']);
  assert.deepEqual(visibleResizeHandles(corners, { left: 100, top: 836, width: 80, height: 80 }, page, 1), ['nw', 'ne']);
});

test('a side handle whose middle lies beyond the page edge goes; zoom scales the page', () => {
  assert.deepEqual(visibleResizeHandles(eight, { left: 500, top: 200, width: 300, height: 40 }, page, 1),
    ['nw', 'ne', 'e', 'se', 'sw', 'w']);
  assert.deepEqual(visibleResizeHandles(eight, { left: 1000, top: 400, width: 300, height: 40 }, page, 2), eight);
});

test('an object wholly beside or below the page shows no handle, none swapped onto the edge', () => {
  assert.deepEqual(visibleResizeHandles(corners, { left: 600, top: 200, width: 100, height: 80 }, page, 1), []);
  assert.deepEqual(visibleResizeHandles(corners, { left: 100, top: 900, width: 100, height: 80 }, page, 1), []);
  assert.deepEqual(visibleResizeHandles(corners, { left: -120, top: 200, width: 100, height: 80 }, page, 1), []);
});

test('without a page or a size every handle stays', () => {
  assert.deepEqual(visibleResizeHandles(eight, { left: 0, top: 0, width: 0, height: 0 }, page, 1), eight);
  assert.deepEqual(visibleResizeHandles(corners, { left: 10, top: 10, width: 100, height: 100 }, null, 1), corners);
});
