// What a click must not take: objects hidden behind an opaque picture or area (interaction/what-covers.js), and one
// photo in strips (model/picture-strips.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { forgetPictureAlpha, hiddenCandidates, isScanTile, keepPictureAlpha, markPictureAlphaAsked, paintRank, pictureCovers, picturesOverObjects } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/what-covers.js';
import { fillHolds } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-object-hits.js';
import { clickTarget, onlyHidden, rankHiddenLast, rankStackCandidates } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/selection-stack.js';
import { pictureStrips } from '../../../../../packages/pdf-editor/src/pdf-editor/model/picture-strips.js';

const box = (left, bottom, right, top) => ({ left, bottom, right, top });
const picture = (over = {}) => ({ typeName: 'image', objectIndex: 5, cover: box(0, 0, 100, 50), pageBounds: box(0, 0, 100, 50),
  pageMatrix: { a: 100, b: 0, c: 0, d: 50, e: 0, f: 0 }, ...over });
/** Left half clear, right half solid. */
const half = { width: 4, height: 2, pixels: new Uint8Array(32).map((_, at) => (at % 4 === 3 && at % 16 >= 8 ? 255 : 0)) };

test('a smaller area behind a picture comes after it, also in the list; text and what lies above stay first', () => {
  const small = { key: 'small', paint: 1, area: 100 }, photo = { key: 'photo', paint: 2, area: 5000 }, above = { key: 'above', paint: 0, area: 9000 };
  const words = { key: 'words', paint: 3, area: 50, text: true };
  const order = new Map([[small, 1], [photo, 5], [above, 7], [words, 0]]);
  const ranked = rankStackCandidates([small, photo, above, words]);
  assert.equal(clickTarget(rankStackCandidates([small, photo])).key, 'small', 'without the paint order the smallest wins');
  const seen = rankHiddenLast(ranked, hiddenCandidates(ranked, [5], candidate => order.get(candidate)));
  assert.deepEqual(seen.map(candidate => candidate.key), ['words', 'photo', 'above', 'small']);
  const boxes = ranked.filter(candidate => !candidate.text);
  assert.equal(clickTarget(rankHiddenLast(boxes, hiddenCandidates(boxes, [5], candidate => order.get(candidate)))).key, 'photo');
  const behind = rankHiddenLast([small], hiddenCandidates([small], [5], candidate => order.get(candidate)));
  assert.equal(clickTarget(behind), null);
  assert.equal(onlyHidden(behind), true);
  assert.deepEqual(hiddenCandidates(ranked, [], () => 0), []);
  assert.deepEqual(hiddenCandidates([above], [5], () => null), [], 'a comment has no place in the page paint order');
});

test('the clear part of a picture hides nothing; before its raster arrives it counts as opaque', () => {
  const png = picture();
  assert.equal(pictureCovers(png, { x: 80, y: 20 }), false, 'never asked, no JPEG: nothing is certain');
  markPictureAlphaAsked(png);
  assert.equal(pictureCovers(png, { x: 20, y: 20 }), true);
  keepPictureAlpha(png, half);
  assert.equal(pictureCovers(png, { x: 20, y: 20 }), false);
  assert.equal(pictureCovers(png, { x: 80, y: 20 }), true);
  assert.equal(pictureCovers(png, { x: 120, y: 20 }), false);
  const mirrored = picture({ pageMatrix: { a: -100, b: 0, c: 0, d: 50, e: 100, f: 0 } });
  keepPictureAlpha(mirrored, half);
  assert.equal(pictureCovers(mirrored, { x: 20, y: 20 }), true);
  forgetPictureAlpha(png);
  assert.equal(pictureCovers(png, { x: 80, y: 20 }), false);
  assert.equal(pictureCovers(picture({ image: { filters: ['DCTDecode'] } }), { x: 20, y: 20 }), true);
  assert.equal(pictureCovers(picture({ cover: undefined, image: { filters: ['DCTDecode'] } }), { x: 20, y: 20 }), false);
});

test('only pictures over something other than text are asked for their clear parts, once', () => {
  const lone = picture({ objectIndex: 1 }), over = picture();
  const objects = [{ typeName: 'path', objectIndex: 2, pageBounds: box(10, 10, 20, 20) }, { typeName: 'text', objectIndex: 0, pageBounds: box(10, 10, 20, 20) }, lone, over];
  assert.deepEqual(picturesOverObjects([lone], [objects[1], lone]), []);
  assert.deepEqual(picturesOverObjects([lone, over], objects), [over]);
  markPictureAlphaAsked(over);
  assert.deepEqual(picturesOverObjects([lone, over], objects), []);
});

test('the paint order: a picture inside a form hides what lies under the form, never the form', () => {
  const nested = { nested: true, objectIndex: 0, parentObjectIndex: 3, formPath: [0] };
  assert.equal(paintRank(nested), 3);
  assert.equal(paintRank({ objectIndex: null }), null);
  const form = { key: 'form', objectIndex: 3 }, under = { key: 'under', objectIndex: 2 };
  assert.deepEqual(hiddenCandidates([form, under], [paintRank(nested)], paintRank), [under]);
});

test('the tiles of a scanned map are the page, a photo in a form is a picture', () => {
  const tile = (left, parentObjectIndex) => ({ nested: true, typeName: 'image', parentObjectIndex, pageBounds: box(left, 0, left + 100, 300) });
  const tiles = [tile(0, 1), tile(100, 1)], photo = tile(0, 2);
  assert.equal(isScanTile(tiles[0], [...tiles, photo], 300 * 300), true);
  assert.equal(isScanTile(photo, [...tiles, photo], 300 * 300), false);
});

test('a ring covers its band, not its hole', () => {
  const ring = { x: 0, y: 0, w: 100, h: 100, interior: true, pathD: 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 30 30 L 70 30 L 70 70 L 30 70 Z' };
  assert.equal(fillHolds(ring, { x: 10, y: 10 }, 1, true), true);
  assert.equal(fillHolds(ring, { x: 50, y: 50 }, 1, true), false);
  assert.equal(fillHolds(ring, { x: 50, y: 50 }, 1, false), true);
  assert.equal(fillHolds({ ...ring, interior: false }, { x: 10, y: 10 }), false);
});

test('the strips of one photo belong together; photos side by side, two strips or a gap do not', () => {
  const strips = [36, 113, 190, 267].map(x => ({ x, y: 36, w: 79, h: 720 }));
  const seal = { x: 200, y: 100, w: 40, h: 40 };
  assert.deepEqual(pictureStrips([seal, strips[2], strips[0], strips[3], strips[1]], strips[1]), strips);
  assert.deepEqual(pictureStrips([seal, ...strips], seal), []);
  assert.deepEqual(pictureStrips(strips.slice(0, 2), strips[0]), []);
  const photos = [0, 100, 200].map(x => ({ x, y: 0, w: 100, h: 140 }));
  assert.deepEqual(pictureStrips(photos, photos[0]), []);
  const apart = [0, 90, 180].map(x => ({ x, y: 0, w: 79, h: 720 }));
  assert.deepEqual(pictureStrips(apart, apart[0]), []);
  const rows = [0, 20, 40].map(y => ({ x: 10, y, w: 400, h: 20 }));
  assert.deepEqual(pictureStrips(rows, rows[2]), rows);
});
