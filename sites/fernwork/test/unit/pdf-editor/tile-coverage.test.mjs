import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTileCoverage,
  tileCoverageComplete,
  tileCoveragePublished,
  updateTileCoverage,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/tile-coverage.js';

test('coverage completes only when every current tile is ready', () => {
  let state = createTileCoverage('revision-1', ['a', 'b']);
  assert.equal(tileCoverageComplete(state), false);
  state = updateTileCoverage(state, 'revision-1', 'a', true);
  assert.equal(tileCoverageComplete(state), false);
  state = updateTileCoverage(state, 'revision-1', 'b', true);
  assert.equal(tileCoverageComplete(state), true);
  state = updateTileCoverage(state, 'revision-1', 'a', false);
  assert.equal(tileCoverageComplete(state), false);
});

test('new key, missing tiles, failures and stale stale notifications fail open to overview', () => {
  let state = createTileCoverage('old', ['a']);
  state = updateTileCoverage(state, 'old', 'a', true);
  assert.equal(tileCoverageComplete(state), true);
  const next = createTileCoverage('new', ['b', 'c']);
  assert.equal(tileCoverageComplete(next), false);
  assert.equal(updateTileCoverage(next, 'old', 'a', true), next);
  assert.equal(updateTileCoverage(next, 'new', 'unknown', true), next);
  assert.equal(tileCoverageComplete(createTileCoverage('no-tiles', [])), false);
});

test('same-key scroll suspension reveals fallback and republishes completed coverage after settle', () => {
  let state = createTileCoverage('same-window', ['a', 'b']);
  state = updateTileCoverage(state, 'same-window', 'a', true);
  state = updateTileCoverage(state, 'same-window', 'b', true);
  assert.equal(tileCoveragePublished(state, 'same-window', false), true);
  assert.equal(tileCoveragePublished(state, 'same-window', true), false);
  assert.equal(tileCoveragePublished(state, 'same-window', false), true);
  assert.equal(tileCoveragePublished(state, 'different-window', false), false);
});
