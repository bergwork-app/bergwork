import test from 'node:test';
import assert from 'node:assert/strict';

import { RenderScheduler, RenderPriority } from
  '../../../../../packages/pdf-editor/src/pdf-editor/rendering/render-scheduler.js';

test('idle retry callback waits for all visible and queued raster work to drain', async () => {
  const scheduler = new RenderScheduler({ maxConcurrent: 1 });
  let releaseFirst;
  let releaseSecond;
  const first = scheduler.schedule({ jobId: 'first-visible', pageId: 'page-1', revision: 1,
    priority: RenderPriority.VISIBLE,
    run: () => new Promise(resolve => { releaseFirst = resolve; }) });
  const second = scheduler.schedule({ jobId: 'second-visible', pageId: 'page-1', revision: 1,
    priority: RenderPriority.VISIBLE,
    run: () => new Promise(resolve => { releaseSecond = resolve; }) });
  let idleCalls = 0;
  let idleResolved;
  const idle = new Promise(resolve => { idleResolved = resolve; });
  let unsubscribe;
  unsubscribe = scheduler.onIdle(() => {
    idleCalls += 1;
    unsubscribe();
    idleResolved();
  });
  assert.equal(scheduler.queued, 1);
  await Promise.resolve();
  assert.equal(typeof releaseFirst, 'function');
  releaseFirst('first');
  assert.equal(await first, 'first');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(idleCalls, 0, 'a queued visible tile keeps the scheduler non-idle');
  assert.equal(typeof releaseSecond, 'function');
  releaseSecond('second');
  assert.equal(await second, 'second');
  await idle;
  assert.equal(idleCalls, 1);
  assert.equal(scheduler.queued, 0);
  assert.equal(scheduler.running, 0);
});

test('an already idle scheduler wakes one subscribed retry on a microtask', async () => {
  const scheduler = new RenderScheduler();
  let calls = 0;
  const unsubscribe = scheduler.onIdle(() => { calls += 1; });
  assert.equal(calls, 0, 'an idle callback must not run inside effect registration');
  await Promise.resolve();
  assert.equal(calls, 1);
  unsubscribe();
});

test('a full queue can lose a thumbnail but never an already visible page', async () => {
  const scheduler = new RenderScheduler({ maxConcurrent: 1, maxQueued: 1 });
  let release;
  const blocker = scheduler.schedule({ jobId: 'running', pageId: 'p', revision: 0,
    run: () => new Promise(resolve => { release = resolve; }) });
  const request = (jobId, priority) => scheduler.schedule({
    jobId, pageId: jobId, revision: 0, priority, run: async () => jobId,
  });
  const thumbnail = request('thumbnail', RenderPriority.BACKGROUND);
  const first = request('first', RenderPriority.VISIBLE);
  const second = request('second', RenderPriority.VISIBLE);
  const results = Promise.allSettled([thumbnail, first, second, request('next', RenderPriority.OVERSCAN)]);
  await Promise.resolve();
  release();
  await blocker;
  assert.deepEqual((await results).map(result => result.value || result.status), ['rejected', 'first', 'second', 'rejected']);
});
