import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TilePatchBases,
  compositeTilePatch,
  tileDirtyPatchCrop,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/tile-dirty-patch.js';
import {
  historyCommitDirtyRegions,
  workerCommitDirtyRegions,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/commit-dirty-regions.js';

function raster(width, height, fill, revision = 1) {
  const pixels = new Uint8Array(width * height * 4).fill(fill);
  return { width, height, stride: width * 4, format: 'RGBA', revision, scale: 2, pixels };
}

test('a dirty rectangle inside a tile becomes a crop from the tile origin with a guard band', () => {
  // Tile at 100,50 pt, 128 x 128 pt, scale 2: pixels 200..456 x 100..356.
  const tile = { x: 100, y: 50, width: 128, height: 128 };
  const crop = tileDirtyPatchCrop(tile, [{ x: 120, y: 60, w: 10, h: 5 }], 2, raster(256, 256, 0));
  // 240..260 x 120..130 px absolute, plus 2 px for antialiasing.
  assert.deepEqual(crop.write, { x: 38, y: 18, width: 24, height: 14 });
  assert.equal(crop.offsetX, 38);
  assert.equal(crop.offsetY, 18);
  // The same origin as the tile (the same device matrix), 8 px past the written part.
  assert.equal(crop.tile.x, 100);
  assert.equal(crop.tile.y, 50);
  assert.equal(Math.round(crop.tile.width * 2), 70);
  assert.equal(Math.round(crop.tile.height * 2), 40);
  // Near the far edge the crop stops at the tile's own edge.
  const corner = tileDirtyPatchCrop(tile, [{ x: 220, y: 60, w: 6, h: 5 }], 2, raster(256, 256, 0));
  assert.equal(Math.round(corner.tile.width * 2), 256);
});

test('a rectangle that misses the tile leaves it untouched; one covering most of it renders it whole', () => {
  const tile = { x: 0, y: 0, width: 100, height: 100 };
  assert.deepEqual(tileDirtyPatchCrop(tile, [{ x: 300, y: 300, w: 10, h: 10 }], 1, raster(100, 100, 0)), { empty: true });
  assert.equal(tileDirtyPatchCrop(tile, [{ x: 70, y: 70, w: 20, h: 20 }], 1, raster(100, 100, 0)), null);
  assert.equal(tileDirtyPatchCrop(tile, [{ x: NaN, y: 0, w: 1, h: 1 }], 1, raster(100, 100, 0)), null);
});

test('the composite writes only the crop interior over the base and carries the new revision', () => {
  const base = raster(10, 10, 10, 4);
  const crop = { write: { x: 2, y: 3, width: 4, height: 2 }, offsetX: 1, offsetY: 1 };
  const patch = raster(8, 6, 200, 5);
  const out = compositeTilePatch(base, crop, patch);
  assert.equal(out.revision, 5);
  assert.equal(out.patchedFromRevision, 4);
  assert.equal(base.pixels[(3 * 10 + 2) * 4], 10, 'the base itself is not changed');
  for (let y = 0; y < 10; y += 1) {
    for (let x = 0; x < 10; x += 1) {
      const inside = x >= 2 && x < 6 && y >= 3 && y < 5;
      assert.equal(out.pixels[(y * 10 + x) * 4], inside ? 200 : 10, `${x},${y}`);
    }
  }
  // A crop the page clipped too short is refused (the tile then renders whole).
  assert.equal(compositeTilePatch(base, crop, raster(4, 6, 200, 5)), null);
  assert.equal(compositeTilePatch(base, crop, { ...patch, format: 'BGRA' }), null);
});

test('waiting bases follow later commits of their page and are dropped by unknown ones', () => {
  const bases = new TilePatchBases();
  const key = { pageId: 'p1:rotation-0:visibility-|', revision: 5, scale: 2, tile: { x: 0, y: 0, width: 1, height: 1 } };
  bases.stash(key, raster(1, 1, 0, 4), [{ x: 0, y: 0, w: 1, h: 1 }]);
  bases.advancePage('p2', 6, []);
  assert.ok(bases.get(key));
  bases.advancePage('p1', 6, [{ x: 5, y: 5, w: 1, h: 1 }]);
  assert.equal(bases.get(key), null);
  const moved = bases.get({ ...key, revision: 6 });
  assert.equal(moved.rects.length, 2);
  bases.advancePage('p1', 7, null);
  assert.equal(bases.size, 0);
});

test('worker regions map every dirty page or nothing; history reuses a step\'s rectangles', () => {
  const pages = { a: { id: 'a' }, b: { id: 'b' } };
  const toRect = (_page, bounds) => ({ x: bounds.left, y: bounds.bottom, w: bounds.right - bounds.left, h: bounds.top - bounds.bottom });
  const result = { dirtyPages: ['a'], dirtyRegions: { a: [{ left: 10, bottom: 20, right: 30, top: 25 }] } };
  const regions = workerCommitDirtyRegions(result, id => pages[id], toRect, 6);
  assert.deepEqual(regions.get('a'), [{ x: 4, y: 14, w: 32, h: 17 }]);
  assert.equal(workerCommitDirtyRegions({ ...result, dirtyPages: ['a', 'b'] }, id => pages[id], toRect, 6), null);
  assert.equal(workerCommitDirtyRegions({ dirtyPages: ['a'] }, id => pages[id], toRect, 6), null);
  const undo = historyCommitDirtyRegions({ dirtyPages: ['a', 'b'] }, regions);
  assert.deepEqual([...undo.keys()], ['a', 'b']);
  assert.deepEqual(undo.get('b'), []);
  assert.equal(historyCommitDirtyRegions({ dirtyPages: ['a'] }, undefined), null);
});
