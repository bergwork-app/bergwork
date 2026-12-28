import assert from 'node:assert/strict';
import test from 'node:test';

import { BucketWriter } from '../../../tools/js/viewers/pointcloud-octree-worker.js';

test('LAS buckets share one shard and keep segment metadata across flushes', async () => {
  const stored = new Uint8Array(1024);
  const calls = { handles: 0, truncate: 0, flush: 0, close: 0, writes: 0 };
  const access = {
    truncate(size) {
      calls.truncate += 1;
      assert.equal(size, 0);
    },
    write(bytes, { at }) {
      calls.writes += 1;
      const count = Math.min(7, bytes.byteLength);
      stored.set(bytes.subarray(0, count), at);
      return count;
    },
    flush() { calls.flush += 1; },
    close() { calls.close += 1; },
  };
  const dir = {
    async getFileHandle(name, options) {
      calls.handles += 1;
      assert.equal(name, 'las-points.bin');
      assert.deepEqual(options, { create: true });
      return { async createSyncAccessHandle() { return access; } };
    },
  };
  const grid = { origin: { x: 0, y: 0, z: 0 }, cellSize: 10 };
  const writer = await BucketWriter.create(dir, grid, { x: 0, y: 0, z: 0 });

  writer.addPoint(1, 2, 3, 10, 20, 30);
  await writer.flush();
  writer.addPoint(4, 5, 6, 40, 50, 60);
  writer.addPoint(12, 2, 3, 70, 80, 90);
  await writer.close();

  const nodes = writer.nodeMetadata().sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(calls.handles, 1);
  assert.equal(calls.truncate, 1);
  assert.equal(calls.flush, 1);
  assert.equal(calls.close, 1);
  assert.ok(calls.writes > 3, 'short sync writes should be retried');
  assert.deepEqual(nodes.map((node) => ({
    id: node.id,
    file: node.file,
    count: node.count,
    byteLength: node.byteLength,
    segments: node.segments,
  })), [
    {
      id: 'n_0_0_0',
      file: 'las-points.bin',
      count: 2,
      byteLength: 32,
      segments: [
        { file: 'las-points.bin', offset: 0, byteLength: 16 },
        { file: 'las-points.bin', offset: 16, byteLength: 16 },
      ],
    },
    {
      id: 'n_1_0_0',
      file: 'las-points.bin',
      count: 1,
      byteLength: 16,
      segments: [{ file: 'las-points.bin', offset: 32, byteLength: 16 }],
    },
  ]);
  assert.deepEqual([...stored.slice(0, 4)], [0, 0, 128, 63]);
});
