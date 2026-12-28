import assert from 'node:assert/strict';
import test from 'node:test';

import { textFrameNeighbourRoom } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

// selection-frame-through-neighbour-lines: the selection frame of a line stays in the room to the text above and below.
const page = { width: 595, height: 842 };
// A tight paragraph as in the Writer export office-report: glyph boxes 8.8 pt high, pitch 10.9 pt (display, top-left).
const text = (stableId, x, y, w, h, extra = {}) => ({ stableId, typeName: 'text', bbox: { x, y, w, h }, ...extra });
const line = { x: 66, y: 403.6, w: 428, h: 8.8 };
const objects = [
  text('above', 66, 392.7, 436, 8.8),
  text('self', 66, 403.6, 428, 8.8),
  text('below', 66, 414.5, 455, 8.8),
  text('empty-run', 66, 410.5, 0, 0),
  text('beside', 500, 403.6, 40, 8.8),
  text('far-left-above', 0, 380, 40, 8.8),
  { stableId: 'rule', typeName: 'path', bbox: { x: 60, y: 413, w: 470, h: 0.8 } },
];

test('the room to the lines above and below, without own, empty, side-by-side or non-text objects', () => {
  const room = textFrameNeighbourRoom(page, line, () => objects, 'self');
  assert.ok(Math.abs(room.top - 2.1) < 1e-6, `top ${room.top}`);
  assert.ok(Math.abs(room.bottom - 2.1) < 1e-6, `bottom ${room.bottom}`);
});

test('a line with nothing around it has unlimited room; overlapping text gives none', () => {
  assert.deepEqual(textFrameNeighbourRoom(page, line, () => [objects[1]], 'self'), { top: Infinity, bottom: Infinity, covers: false });
  assert.deepEqual(textFrameNeighbourRoom(page, line, null), { top: Infinity, bottom: Infinity, covers: false });
  const touching = textFrameNeighbourRoom(page, line, () => [text('tight', 66, 396, 100, 8.8)], 'self');
  assert.equal(touching.top, 0);
  assert.equal(touching.bottom, Infinity);
});

// u4a1-leftovers-suspected-and-session: a frame a grip pulled 12 pt down over the next line covers that line (its middle
// in the box's lower third); the room stays as it is, `covers` says so. A line beside in the same row covers nothing.
test('a frame pulled over the next line covers it; text in the same row does not', () => {
  const pulled = { x: 66, y: 403.6, w: 470, h: 20.8 };
  const room = textFrameNeighbourRoom(page, pulled, () => objects, 'self');
  assert.equal(room.covers, true);
  assert.equal(room.bottom, Infinity);
  assert.equal(textFrameNeighbourRoom(page, line, () => [text('same-row', 200, 404, 60, 7.5)], 'self').covers, false);
  assert.equal(textFrameNeighbourRoom(page, line, () => objects, 'self').covers, false);
});
