import test from 'node:test';
import assert from 'node:assert/strict';
import { hatchTileGroups } from '../../../../../packages/pdf-editor/src/pdf-editor/model/hatch-tiles.js';

const area = (first, x, y, cols, rows, side = 4) => Array.from({ length: cols * rows }, (_, n) => ({
  objectIndex: first + n, x: x + (n % cols) * side, y: y + Math.floor(n / cols) * side, w: side, h: side,
}));
const areas = pictures => [...new Set(hatchTileGroups(pictures).values())].map(tiles => tiles.length).sort((a, b) => a - b);

test('the tiles of one hatched area belong together, those of the next area do not', () => {
  // Painted right after each other and side by side, but not touching.
  const pictures = [...area(0, 10, 10, 5, 4), ...area(20, 60, 10, 3, 3)];
  assert.deepEqual(areas(pictures), [9, 20]);
  assert.equal(hatchTileGroups(pictures).get(pictures[0]).includes(pictures[19]), true);
  assert.equal(hatchTileGroups(pictures).get(pictures[0]).includes(pictures[20]), false);
});

test('an object painted in between separates touching areas', () => {
  assert.deepEqual(areas([...area(0, 10, 10, 5, 2), ...area(11, 10, 18, 5, 2)]), [10, 10]);
});

test('a hatch painted twice at the same place is one area', () => {
  assert.deepEqual(areas([...area(0, 10, 10, 5, 4), ...area(900, 10, 10, 5, 4)]), [40]);
});

test('photos, lone icons and strips are no hatch', () => {
  assert.deepEqual(areas(area(0, 10, 10, 3, 3, 60)), []);
  assert.deepEqual(areas([0, 1, 2, 3].map(n => ({ objectIndex: n, x: n * 30, y: 10, w: 10, h: 10 }))), []);
  assert.deepEqual(areas(area(0, 10, 10, 2, 1)), []);
  assert.deepEqual(areas([]), []);
});

test('ten thousand tiles are sorted at once', () => {
  const pictures = Array.from({ length: 100 }, (_, n) => area(n * 101, (n % 10) * 60, Math.floor(n / 10) * 60, 10, 10)).flat();
  const started = performance.now();
  assert.equal(areas(pictures).length, 100);
  assert.ok(performance.now() - started < 500);
});
