import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectOctreeRetentionIds,
  octreeInteractionAllowsEviction,
} from '../../../tools/js/viewers/pointcloud-streaming-policy.js';

test('only orbit and zoom interactions allow octree eviction', () => {
  assert.equal(octreeInteractionAllowsEviction('orbit'), true);
  assert.equal(octreeInteractionAllowsEviction('zoom'), true);
  assert.equal(octreeInteractionAllowsEviction('pan'), false);
  assert.equal(octreeInteractionAllowsEviction('idle'), false);
  assert.equal(octreeInteractionAllowsEviction('box-edit'), false);
});

test('retention includes selected and still-visible loaded nodes', () => {
  const visible = [{ id: 'visible-selected' }];
  const prefetch = [{ id: 'prefetch' }, { id: 'visible-selected' }];
  const loaded = new Map([
    ['visible-resident', { node: { id: 'visible-resident', inView: true } }],
    ['offscreen-resident', { node: { id: 'offscreen-resident', inView: false } }],
  ]);

  const retained = collectOctreeRetentionIds(
    [visible, prefetch],
    loaded.entries(),
    (node) => node.inView,
  );

  assert.deepEqual([...retained].sort(), [
    'prefetch',
    'visible-resident',
    'visible-selected',
  ]);
});
