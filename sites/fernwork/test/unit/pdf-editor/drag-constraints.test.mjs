import test from 'node:test';
import assert from 'node:assert/strict';
import { constrainMoveDelta } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-constraints.js';

test('move deltas remain free without Shift', () => {
  assert.deepEqual(constrainMoveDelta(18, -11, false), { dx: 18, dy: -11 });
});

test('Shift constrains to the dominant horizontal or vertical axis', () => {
  assert.deepEqual(constrainMoveDelta(18, -11, true), { dx: 18, dy: 0 });
  assert.deepEqual(constrainMoveDelta(-7, 21, true), { dx: 0, dy: 21 });
  assert.deepEqual(constrainMoveDelta(-9, 9, true), { dx: -9, dy: 0 });
});
