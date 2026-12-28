// u4a1-review-leftovers (Florian: a jump is a blocker): a line's glyph box (Umbau U4a1) carried to another size of its
// frame keeps its distance to each frame edge (glyphBoxFollowingFrame); such a box (followsFrame) draws at any frame
// size, a measured box only at the size it was measured for (textOutlineRect).
import test from 'node:test';
import assert from 'node:assert/strict';
import { glyphBoxFollowingFrame, textOutlineRect } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

const box = { x: 1, y: 2.7, w: 38, h: 9, forW: 40, forH: 15.5 };

test('a measured glyph box draws only at its own frame size', () => {
  assert.deepEqual(textOutlineRect({ x: 10, y: 20, w: 40, h: 15.5 }, box), { x: 11, y: 22.7, w: 38, h: 9 });
  const wider = { x: 10, y: 20, w: 80, h: 27.5 };
  assert.equal(textOutlineRect(wider, box), wider);
});

test('a grip-resized frame keeps the glyph box at the same distance to each edge', () => {
  const follows = glyphBoxFollowingFrame(box, { x: 10, y: 20, w: 80, h: 27.5 });
  assert.equal(follows.followsFrame, true);
  assert.deepEqual([follows.x, follows.y, follows.forW, follows.forH], [1, 2.7, 80, 27.5]);
  assert.ok(Math.abs(follows.w - 78) < 1e-9 && Math.abs(follows.h - 21) < 1e-9);
  // Drawn at any later size of the frame, still with the same distances (right 1, bottom 3.8).
  const shown = textOutlineRect({ x: 5, y: 6, w: 60, h: 15.5 }, follows);
  assert.deepEqual([shown.x, shown.y], [6, 8.7]);
  assert.ok(Math.abs(shown.w - 58) < 1e-9 && Math.abs(shown.h - 9) < 1e-9);
});

test('no following box for a frame smaller than the distances, nor for a turned frame', () => {
  assert.equal(glyphBoxFollowingFrame(box, { x: 0, y: 0, w: 2, h: 15.5 }), null);
  assert.equal(glyphBoxFollowingFrame(null, { x: 0, y: 0, w: 40, h: 15.5 }), null);
  const frame = { x: 0, y: 0, w: 40, h: 15.5 };
  assert.equal(textOutlineRect(frame, glyphBoxFollowingFrame(box, frame), Math.PI / 2), frame);
});
