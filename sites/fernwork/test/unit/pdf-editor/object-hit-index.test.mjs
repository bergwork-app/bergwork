import test from 'node:test';
import assert from 'node:assert/strict';
import { createObjectHitIndex } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/object-hit-index.js';
import { uhr } from '../../../../../packages/test-tempo/tempo.mjs';

const box = (id, x, y, w, h) => ({ id, bbox: { x, y, w, h } });

test('the index finds the boxes at a point, in input (paint) order', () => {
  const items = [box('frame', 0, 0, 1000, 800), box('a', 10, 10, 20, 20), box('b', 15, 15, 5, 5), box('far', 600, 600, 10, 10)];
  const index = createObjectHitIndex(items, { width: 1000, height: 800 });
  assert.deepEqual(index.at(17, 17).map(item => item.id), ['frame', 'a', 'b']);
  assert.deepEqual(index.at(605, 605).map(item => item.id), ['frame', 'far']);
  assert.deepEqual(index.at(500, 500).map(item => item.id), ['frame']);
});

test('the radius reaches thin lines and boxes beside the point', () => {
  const items = [box('line', 100, 50, 200, 0), box('dot', 400, 400, 1, 1)];
  const index = createObjectHitIndex(items, { width: 600, height: 600 });
  assert.deepEqual(index.at(150, 52).map(item => item.id), []);
  assert.deepEqual(index.at(150, 52, 3).map(item => item.id), ['line']);
  assert.deepEqual(index.at(403, 398, 2).map(item => item.id), ['dot']);
});

test('boxes outside the page and boxes over many cells are found', () => {
  const items = [box('outside', 1200, 900, 50, 50), box('hatch', 0, 0, 1300, 1000)];
  const index = createObjectHitIndex(items, { width: 1000, height: 800 });
  assert.deepEqual(index.at(1210, 910).map(item => item.id), ['outside', 'hatch']);
});

test('a dense page answers a point query without scanning every object', () => {
  const items = [];
  let seed = 3;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 50_000; i += 1) items.push(box(i, random() * 2380, random() * 1680, random() * 30, random() * 30));
  const index = createObjectHitIndex(items, { width: 2384, height: 1684 });
  const brute = (x, y) => items.filter(({ bbox }) => x >= bbox.x - 2 && x <= bbox.x + bbox.w + 2 && y >= bbox.y - 2 && y <= bbox.y + bbox.h + 2).map(item => item.id);
  // Against a scan of every object on the same machine, not against milliseconds: about 200 times faster in quiet.
  const points = Array.from({ length: 1000 }, () => [random() * 2384, random() * 1684]);
  let found = 0;
  const indexed = uhr();
  for (const [x, y] of points) found += index.indicesAt(x, y, 2).length;
  const perQuery = indexed() / points.length;
  const scanned = uhr();
  for (const [x, y] of points.slice(0, 50)) brute(x, y);
  const perScan = scanned() / 50;
  assert.ok(perQuery < perScan / 10, `a query takes ${perQuery.toFixed(4)} ms, a scan of every object ${perScan.toFixed(4)} ms`);
  for (const [x, y] of [[100, 100], [1200, 840], [2380, 1680]]) assert.deepEqual(index.at(x, y, 2).map(item => item.id), brute(x, y));
  assert.ok(found > 0);
});
