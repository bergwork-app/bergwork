// Appearances of comment markups (polyline, polygon, cloud, stamp, callout). Writing them: native-annotation-writes.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { calloutAppearance, cloudPath, stampDetail, wrapText } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';

test('cloud path bulges outward for both orientations', () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  for (const points of [square, [...square].reverse()]) {
    const path = cloudPath(points, 5);
    const ys = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+) c/gu)].map(match => Number(match[2]));
    // The bottom edge's arcs reach below y = 0, so they lie outside the square.
    assert.ok(Math.min(...ys) < -3, `min y ${Math.min(...ys)}`);
  }
});

test('text wrapping and callout geometry', () => {
  assert.deepEqual(wrapText('aaa bbb ccc', 30, 10), ['aaa', 'bbb', 'ccc']);
  assert.deepEqual(wrapText('one\ntwo', 200, 10), ['one', 'two']);
  const callout = calloutAppearance({ tip: { x: 100, y: 100 }, anchor: { x: 200, y: 150 }, value: 'Check this', style: {} });
  assert.equal(callout.callout[0].x, 100);
  assert.ok(callout.box[0] >= 200);
  assert.ok(callout.rect[0] <= 100 - 5 && callout.rect[2] >= callout.box[2]);
});

test('stamp detail: date in the locale and the name', () => {
  assert.match(stampDetail({ author: 'Flo', locale: 'de-DE', now: new Date('2026-10-29T10:00:00Z') }), /29\.10\.2026.*Flo/u);
});
