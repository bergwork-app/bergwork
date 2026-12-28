import assert from 'node:assert/strict';
import test from 'node:test';
import { RasterPrefetches, pageViewInViewport } from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/raster-prefetch.js';

// XC-5: the tiles of a zoom gesture's final scale render while the gesture runs; the settled grid joins them.

test('a prefetched raster is pending until it settles, then forgotten', async () => {
  const prefetches = new RasterPrefetches();
  let resolve;
  const job = new Promise(done => { resolve = done; });
  prefetches.track('a', job);
  assert.equal(prefetches.pending('a'), job);
  assert.equal(prefetches.pending('b'), null);
  resolve({ revision: 3 });
  assert.deepEqual(await prefetches.pending('a'), { revision: 3 });
  await Promise.resolve();
  assert.equal(prefetches.pending('a'), null);
  assert.equal(prefetches.size, 0);
});

test('a failed prefetch is forgotten, and an older job never removes a newer one of the same key', async () => {
  const prefetches = new RasterPrefetches();
  let fail;
  const first = new Promise((_, reject) => { fail = reject; });
  first.catch(() => {});
  prefetches.track('a', first);
  const second = new Promise(() => {});
  prefetches.track('a', second);
  fail(new Error('cancelled'));
  await first.catch(() => {});
  await Promise.resolve();
  assert.equal(prefetches.pending('a'), second);
});

test('the view of a page in the viewport, in page units, follows the page rectangle (a gesture transform included)', () => {
  const viewport = { left: 0, top: 50, right: 1000, bottom: 750 };
  // A 600 × 800 pt page at 400 %: 2400 × 3200 px, shifted so that the viewport looks at its middle.
  const view = pageViewInViewport(viewport, { left: -700, top: -1150, width: 2400, height: 3200 }, { width: 600, height: 800 });
  assert.deepEqual(view, { x: 175, y: 300, w: 250, h: 175, zoom: 4 });
  // Only part of the page on screen: clipped to the page.
  assert.deepEqual(pageViewInViewport(viewport, { left: 800, top: 600, width: 600, height: 800 }, { width: 600, height: 800 }),
    { x: 0, y: 0, w: 200, h: 150, zoom: 1 });
  // Off screen or degenerate: nothing.
  assert.equal(pageViewInViewport(viewport, { left: 1200, top: 0, width: 600, height: 800 }, { width: 600, height: 800 }), null);
  assert.equal(pageViewInViewport(viewport, { left: 0, top: 0, width: 0, height: 800 }, { width: 600, height: 800 }), null);
});
