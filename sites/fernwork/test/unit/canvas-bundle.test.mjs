import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const vendor = resolve('tools/vendor/excalidraw');

test('Excalidraw ships a small entry point and a separate subset worker', () => {
  const entrySize = statSync(resolve(vendor, 'oo-excalidraw.js')).size;
  assert.ok(entrySize < 1_000_000, `entry bundle is ${entrySize} bytes`);
  const chunks = readdirSync(resolve(vendor, 'chunks'));
  assert.ok(chunks.some(name => name.startsWith('subset-worker.chunk-') && name.endsWith('.js')));
});
