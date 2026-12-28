import assert from 'node:assert/strict';
import test from 'node:test';

import { textLineLeavesPage } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

// Umbau U5b3: textLineLeavesPage moved into model/text-frame-geometry.js and is imported.
const page = { width: 595, height: 842 };

test('a line that grows past the right page edge is reported once', () => {
  assert.equal(textLineLeavesPage({ x: 400, w: 150 }, { w: 260 }, page), true);
  // It was already past the edge before this edit: no repeated warning.
  assert.equal(textLineLeavesPage({ x: 400, w: 220 }, { w: 260 }, page), false);
  assert.equal(textLineLeavesPage({ x: 400, w: 150 }, { w: 180 }, page), false);
});

test('frames wrap and rotated text has its own geometry', () => {
  assert.equal(textLineLeavesPage({ x: 400, w: 150, textBlock: true }, { w: 260 }, page), false);
  assert.equal(textLineLeavesPage({ x: 400, w: 150 }, { w: 260, textBlock: true }, page), false);
  assert.equal(textLineLeavesPage({ x: 400, w: 150, angle: Math.PI / 2 }, { w: 260 }, page), false);
  assert.equal(textLineLeavesPage({ x: 400, w: 150 }, {}, page), false);
});
