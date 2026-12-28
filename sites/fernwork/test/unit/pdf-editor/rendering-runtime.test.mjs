import test from 'node:test';
import assert from 'node:assert/strict';

import { RasterCache } from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/raster-cache.js';
import {
  RenderPriority,
  RenderScheduler,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/render-scheduler.js';

function key(pageId, revision) {
  return { pageId, revision, scale: 1, tile: null };
}

test('raster cache evicts by bytes and closes disposed bitmaps', () => {
  const closed = [];
  const cache = new RasterCache({ byteLimit: 8 });
  cache.set(key('page-1', 0), { close: () => closed.push('old') }, 4);
  cache.set(key('page-2', 0), { close: () => closed.push('other') }, 4);
  assert.ok(cache.get(key('page-1', 0)));
  cache.set(key('page-3', 0), { close: () => closed.push('new') }, 4);
  assert.deepEqual(closed, ['other']);
  assert.equal(cache.byteSize, 8);
  cache.invalidatePageBefore('page-1', 1);
  assert.deepEqual(closed, ['other', 'old']);
});

test('raster cache adapts its budget and trims least recently used entries under pressure', () => {
  const closed = [];
  const cache = new RasterCache({ byteLimit: 16 });
  for (const id of ['a', 'b', 'c', 'd']) cache.set(key(id, 0), { close: () => closed.push(id) }, 4);
  assert.ok(cache.get(key('a', 0)));
  cache.setByteLimit(12);
  assert.deepEqual(closed, ['b']);
  assert.equal(cache.byteLimit, 12);
  assert.equal(cache.trimTo(4), 2);
  assert.deepEqual(closed, ['b', 'c', 'd']);
  assert.equal(cache.byteSize, 4);
  assert.ok(cache.get(key('a', 0)));
  assert.equal(cache.byteLimit, 12);
  assert.throws(() => cache.setByteLimit(0), TypeError);
});

test('render scheduler prioritizes visible work and rejects stale revisions', async () => {
  const scheduler = new RenderScheduler({ maxConcurrent: 1, maxQueued: 3 });
  const order = [];
  let release;
  const blocker = scheduler.schedule({
    jobId: 'blocker',
    pageId: 'page-0',
    revision: 0,
    run: () => new Promise(resolve => { release = resolve; }),
  });
  const background = scheduler.schedule({
    jobId: 'background',
    pageId: 'page-1',
    revision: 1,
    priority: RenderPriority.BACKGROUND,
    run: async () => { order.push('background'); return 'background'; },
  });
  const visible = scheduler.schedule({
    jobId: 'visible',
    pageId: 'page-2',
    revision: 1,
    priority: RenderPriority.VISIBLE,
    run: async () => { order.push('visible'); return 'visible'; },
  });
  await Promise.resolve();
  release('done');
  await blocker;
  assert.equal(await visible, 'visible');
  assert.equal(await background, 'background');
  assert.deepEqual(order, ['visible', 'background']);

  const stale = scheduler.schedule({
    jobId: 'stale',
    pageId: 'page-3',
    revision: 1,
    run: async () => 'stale',
  });
  scheduler.invalidate('page-3', 2);
  await assert.rejects(stale, /stale/);
});

test('render scheduler orders visible tiles centre-first, then overscan', async () => {
  const scheduler = new RenderScheduler({ maxConcurrent: 1, maxQueued: 8 });
  const order = [];
  let release;
  const blocker = scheduler.schedule({
    jobId: 'blocker', pageId: 'blocker', revision: 0,
    run: () => new Promise(resolve => { release = resolve; }),
  });
  const jobs = [
    ['visible-far', RenderPriority.VISIBLE, 300],
    ['overscan-near', RenderPriority.OVERSCAN, 1],
    ['visible-centre', RenderPriority.VISIBLE, 0],
    ['visible-middle', RenderPriority.VISIBLE, 100],
  ].map(([jobId, priority, distance]) => scheduler.schedule({
    jobId, pageId: jobId, revision: 0, priority, order: distance,
    run: async () => { order.push(jobId); },
  }));
  await Promise.resolve();
  release();
  await blocker;
  await Promise.all(jobs);
  assert.deepEqual(order, ['visible-centre', 'visible-middle', 'visible-far', 'overscan-near']);
});

test('aborting a retired grid removes its queued tiles before replacement work is enqueued', async () => {
  const scheduler = new RenderScheduler({ maxConcurrent: 1, maxQueued: 3 });
  let release;
  const blocker = scheduler.schedule({
    jobId: 'blocker', pageId: 'blocker', revision: 0,
    run: () => new Promise(resolve => { release = resolve; }),
  });
  const retired = new AbortController();
  const obsolete = ['old-a', 'old-b', 'old-c'].map(jobId => scheduler.schedule({
    jobId, pageId: jobId, revision: 0, signal: retired.signal, run: async () => jobId,
  }));
  assert.equal(scheduler.queued, 3);
  retired.abort();
  await Promise.all(obsolete.map(job => assert.rejects(job, { name: 'AbortError' })));
  assert.equal(scheduler.queued, 0);
  const replacement = scheduler.schedule({
    jobId: 'new-centre', pageId: 'new-centre', revision: 0,
    priority: RenderPriority.VISIBLE, run: async () => 'new-centre',
  });
  release();
  await blocker;
  assert.equal(await replacement, 'new-centre');
});
