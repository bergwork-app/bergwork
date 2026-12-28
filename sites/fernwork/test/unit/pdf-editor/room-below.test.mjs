import test from 'node:test';
import assert from 'node:assert/strict';
import { roomBelow } from '../../../../../packages/pdf-editor/src/pdf-editor/text/room-below.js';

// Lines of 10 pt, 14 pt from one to the next; a row at `top` is 10 high.
const row = (id, top, left = 50, right = 350) => ({ id, left, right, top, bottom: top + 10 });
const base = { line: row(0, 100), right: 200, step: 14, size: 10, others: [], page: { top: 0, bottom: 800 } };
const plan = extra => roomBelow({ ...base, ...extra });

test('the lines of the paragraph move, up to the first gap that takes a line', () => {
  assert.deepEqual(plan({ texts: [row(1, 114), row(2, 128), row(3, 170)] }), { moves: [1, 2], blocked: false });
});
test('a gap between paragraphs that is too small moves the next one along', () => {
  assert.deepEqual(plan({ texts: [row(1, 114), row(2, 134), row(3, 148), row(4, 200)] }), { moves: [1, 2, 3], blocked: false });
});
test('room right below: nothing moves', () => {
  assert.deepEqual(plan({ texts: [row(1, 130), row(2, 144)] }), { moves: [], blocked: false });
  assert.deepEqual(plan({ texts: [] }), { moves: [], blocked: false });
});
test('the pieces of a line go together, text above stays', () => {
  assert.deepEqual(plan({ texts: [row(1, 114, 50, 120), row(2, 114, 123, 200), row(3, 86)] }), { moves: [1, 2], blocked: false });
});
test('text of another column that is not beside a moving line is no obstacle', () => {
  assert.deepEqual(plan({ line: row(0, 100, 50, 200), texts: [row(1, 114, 50, 200), row(2, 300, 260, 400)] }), { moves: [1], blocked: false });
});
test('never half a table: text beside a moving line stops all', () => {
  assert.deepEqual(plan({ line: row(0, 100, 50, 120), right: 120, texts: [row(1, 114, 50, 120), row(2, 114, 250, 300)] }), { moves: [], blocked: true });
});
test('a picture, a drawn line, a field or a mark on the way stops it; a ground that holds everything does not', () => {
  const texts = [row(1, 114), row(2, 128)];
  assert.equal(plan({ texts, others: [{ left: 40, right: 360, top: 140, bottom: 140.5 }] }).blocked, true, 'a line below');
  assert.equal(plan({ texts, others: [{ left: 60, right: 90, top: 114, bottom: 124 }] }).blocked, true, 'a mark on a line');
  assert.equal(plan({ texts, others: [{ left: 40, right: 360, top: 200, bottom: 260 }] }).blocked, false, 'a picture further down');
  assert.equal(plan({ texts, others: [{ left: 0, right: 600, top: 0, bottom: 800 }] }).blocked, false, 'the ground of the page');
  assert.equal(plan({ texts, others: [{ left: 40, right: 360, top: 90, bottom: 145 }] }).blocked, true, 'a box that ends before');
});
test('nothing goes into the foot of the page', () => {
  const line = row(0, 700);
  assert.equal(plan({ line, texts: [row(1, 714), row(2, 728)] }).blocked, true, 'a line in the last tenth');
  assert.equal(plan({ line: row(0, 650), texts: [row(1, 664), row(2, 678)] }).blocked, false);
});
