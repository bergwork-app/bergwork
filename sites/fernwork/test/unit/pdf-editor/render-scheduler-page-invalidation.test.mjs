import test from 'node:test';
import assert from 'node:assert/strict';

import { RenderScheduler } from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/render-scheduler.js';

test('page invalidation rejects every queued rotation and visibility variant', async () => {
  const scheduler = new RenderScheduler({ maxConcurrent: 1 });
  let release;
  const running = scheduler.schedule({
    jobId: 'running-old-page',
    pageId: 'page-1:rotation-0:visibility-',
    revision: 1,
    run: () => new Promise(resolve => { release = resolve; }),
  });
  const hidden = scheduler.schedule({
    jobId: 'queued-hidden',
    pageId: 'page-1:rotation-0:visibility-native-4',
    revision: 1,
    run: async () => 'must-not-run',
  });
  const rotated = scheduler.schedule({
    jobId: 'queued-rotated',
    pageId: 'page-1:rotation-90:visibility-',
    revision: 1,
    run: async () => 'must-not-run',
  });
  const other = scheduler.schedule({
    jobId: 'other-page',
    pageId: 'page-10:rotation-0:visibility-',
    revision: 1,
    run: async () => 'other',
  });

  scheduler.invalidatePage('page-1', 2);
  await assert.rejects(hidden, /stale/);
  await assert.rejects(rotated, /stale/);
  release('old');
  await assert.rejects(running, /stale/);
  assert.equal(await other, 'other');
});
