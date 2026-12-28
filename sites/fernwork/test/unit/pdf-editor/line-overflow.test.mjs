import assert from 'node:assert/strict';
import test from 'node:test';
import { lineOverflowIntoNeighbours, MIN_FIT_SCALE } from '../../../../../packages/pdf-editor/src/pdf-editor/text/line-overflow.js';

const line = { x: 40, y: 100, w: 200, h: 12 };
const nextColumn = { x: 246, y: 101, w: 60, h: 10 };

test('a line that fits, or grows into empty space, is not flagged', () => {
  assert.equal(lineOverflowIntoNeighbours({ line, width: 199, neighbours: [nextColumn] }), null);
  assert.equal(lineOverflowIntoNeighbours({ line, width: 205, neighbours: [nextColumn] }), null);
  assert.equal(lineOverflowIntoNeighbours({ line, width: 400, neighbours: [] }), null);
});

test('growing into the next column is flagged with the condensing it needs', () => {
  const warning = lineOverflowIntoNeighbours({ line, width: 228, neighbours: [nextColumn] });
  assert.ok(warning);
  assert.equal(warning.collisions, 1);
  assert.equal(warning.overflow, 28);
  assert.ok(Math.abs(warning.fitScale - 200 / 228) < 1e-9);
  assert.equal(warning.canFit, true);
  const tooLong = lineOverflowIntoNeighbours({ line, width: 300, neighbours: [nextColumn] });
  assert.equal(tooLong.canFit, false);
  assert.ok(tooLong.fitScale < MIN_FIT_SCALE);
});

test('content the line already sits on or rows above/below do not count', () => {
  const cellFill = { x: 30, y: 95, w: 400, h: 22 };
  const ownGlyph = { x: 100, y: 101, w: 8, h: 10 };
  const rowAbove = { x: 250, y: 86, w: 80, h: 15 };
  const rowBelow = { x: 250, y: 111, w: 80, h: 12 };
  assert.equal(lineOverflowIntoNeighbours({
    line, width: 260, neighbours: [cellFill, ownGlyph, rowAbove, rowBelow],
  }), null);
  // A table cell border to the right is a collision.
  const border = { x: 244, y: 90, w: 0.5, h: 40 };
  assert.equal(lineOverflowIntoNeighbours({ line, width: 260, neighbours: [border] }).collisions, 1);
});

test('running off the page is flagged even without neighbours', () => {
  const warning = lineOverflowIntoNeighbours({ line, width: 600, neighbours: [], pageWidth: 612 });
  assert.equal(warning.leavesPage, true);
  assert.equal(warning.collisions, 0);
});

test('a part of the line right behind it goes along: only what stands behind the last part is in the way', () => {
  const word = { x: 243, y: 100, w: 30, h: 12, text: true };
  const digit = { x: 273, y: 98, w: 4, h: 7, text: true };
  const grown = (neighbours, extra = {}) => lineOverflowIntoNeighbours({ line, width: 220, neighbours, fontSize: 10, ...extra });
  assert.equal(grown([word, digit]), null);
  const column = { x: 290, y: 101, w: 60, h: 10, text: true };
  assert.equal(grown([word, digit, column]).collisions, 1);
  assert.equal(grown([column]), null);
  // A drawn border does not move, and the part must not leave the page.
  assert.equal(grown([word, { x: 280, y: 90, w: 0.5, h: 40 }]).collisions, 1);
  assert.equal(grown([word], { pageWidth: 285 }).leavesPage, true);
  assert.equal(grown([word], { fontSize: 0 }).collisions, 1);
});
