import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';

const workerPath = path.resolve(import.meta.dirname, '../../../../../packages/pdf-editor/src/pdfium-worker.js');
// Finds a codec that hangs, not a slow one: the work takes well under 100 ms, a full machine needed more than 2 s for it.
const deadlineMs = 30_000;

function extractHelpers(workerSource) {
  workerSource = workerSource.replace(/\r\n/g, '\n');
  const startMarker = '// Losslessly retain one complete immutable baseline raster';
  const endMarker = '\n\nconst UNSAFE_PAGE_CONTENT_MESSAGE =';
  const start = workerSource.indexOf(startMarker);
  const end = workerSource.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, 'Could not locate fidelity baseline helpers.');
  return workerSource.slice(start, end);
}

function loadCodec(helperSource) {
  const load = new Function(
    'CONTENT_REGENERATION_PROBE_LIMITS',
    'PDFIUM_RENDER_FLAGS',
    'engineSessions',
    'MessageChannel',
    `${helperSource}\nreturn {
      deflateFidelityBaselineBytes,
      inflateFidelityBaselineTile,
    };`,
  );
  return load(
    Object.freeze({ scale: 2, tileEdge: 2048 }),
    Object.freeze({ annotations: 1, lcdText: 2 }),
    new Map(),
    undefined,
  );
}

function deterministicEntropy(byteLength, seed = 0x6d2b79f5) {
  const bytes = new Uint8Array(byteLength);
  let state = seed >>> 0;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[index] = state & 0xff;
  }
  return bytes;
}

async function withinDeadline(label, operation) {
  let timer;
  const work = Promise.resolve().then(operation);
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} exceeded ${deadlineMs}ms.`)), deadlineMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function expectRejected(label, operation, pattern, allowBareTypeError = false) {
  try {
    await withinDeadline(label, operation);
  } catch (error) {
    const message = String(error?.message || error);
    const bareTypeError = allowBareTypeError && error?.name === 'TypeError' && !error?.message;
    assert.ok(pattern.test(message) || bareTypeError, `${label} rejected unexpectedly: ${message}`);
    return;
  }
  assert.fail(`${label} unexpectedly succeeded.`);
}

function tile(compressed, rawBytes) {
  return { rawBytes, compressedChunks: compressed.chunks };
}

test('fidelity baseline codec contract', { timeout: 120_000 }, async t => {
  const helperSource = extractHelpers(await readFile(workerPath, 'utf8'));
  const { deflateFidelityBaselineBytes, inflateFidelityBaselineTile } = loadCodec(helperSource);
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await t.test('round trip without releasing a finished reader', async t => {
      const release = t.mock.method(ReadableStreamDefaultReader.prototype, 'releaseLock');
      const raw = deterministicEntropy(4096);
      const compressed = await deflateFidelityBaselineBytes(raw, 8192);
      assert.deepEqual(await inflateFidelityBaselineTile(tile(compressed, raw.length)), raw);
      assert.equal(release.mock.callCount(), 0);
    });

    await t.test('lossless 1 MiB round trip', async () => {
      const raw = deterministicEntropy(1024 * 1024);
      const compressed = await withinDeadline(
        '1 MiB compression',
        () => deflateFidelityBaselineBytes(raw, 2 * 1024 * 1024),
      );
      const decoded = await withinDeadline(
        '1 MiB decompression',
        () => inflateFidelityBaselineTile(tile(compressed, raw.byteLength)),
      );
      assert.deepEqual(decoded, raw);
    });

    await t.test('compressor enforces output cap without deadlock', async () => {
      const raw = deterministicEntropy(1024 * 1024, 0xa511e9b3);
      await expectRejected(
        '512 KiB cap',
        () => deflateFidelityBaselineBytes(raw, 512 * 1024),
        /exceeds its byte limit/i,
      );
    });

    await t.test('compressor observes cancellation between chunks', async () => {
      const raw = deterministicEntropy(1024 * 1024, 0x9e3779b9);
      let checks = 0;
      await expectRejected(
        'chunk cancellation',
        () => deflateFidelityBaselineBytes(raw, 2 * 1024 * 1024, () => ++checks >= 3),
        /cancelled/i,
      );
      assert.ok(checks >= 3);
    });

    await t.test('malformed deflate rejects promptly', async () => {
      await expectRejected(
        'malformed deflate',
        () => inflateFidelityBaselineTile({
          rawBytes: 64,
          compressedChunks: [Uint8Array.of(0xff, 0, 0xff, 0, 0x13, 0x37)],
        }),
        /deflate|decompress|compressed|compression|invalid|unexpected|incorrect|malformed/i,
        true,
      );
    });

    await t.test('truncated deflate rejects promptly', async () => {
      const raw = deterministicEntropy(64 * 1024, 0x243f6a88);
      const compressed = await deflateFidelityBaselineBytes(raw, 128 * 1024);
      const flattened = new Uint8Array(compressed.byteLength);
      let offset = 0;
      for (const chunk of compressed.chunks) {
        flattened.set(chunk, offset);
        offset += chunk.byteLength;
      }
      await expectRejected(
        'truncated deflate',
        () => inflateFidelityBaselineTile({
          rawBytes: raw.byteLength,
          compressedChunks: [flattened.subarray(0, flattened.byteLength - 8)],
        }),
        /deflate|decompress|compressed|compression|invalid|unexpected|incorrect|malformed|wrong size/i,
        true,
      );
    });

    await t.test('inflate rejects expansion beyond declared size', async () => {
      const raw = deterministicEntropy(64 * 1024, 0xb7e15162);
      const compressed = await deflateFidelityBaselineBytes(raw, 128 * 1024);
      await expectRejected(
        'over-expansion',
        () => inflateFidelityBaselineTile(tile(compressed, raw.byteLength - 1)),
        /expands beyond its declared size/i,
      );
    });

    await t.test('inflate rejects decoded output shorter than declared size', async () => {
      const raw = deterministicEntropy(64 * 1024, 0xdeadbeef);
      const compressed = await deflateFidelityBaselineBytes(raw, 128 * 1024);
      await expectRejected(
        'short output',
        () => inflateFidelityBaselineTile(tile(compressed, raw.byteLength + 1)),
        /decoded to the wrong size/i,
      );
    });

    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(unhandled, [], 'Codec helpers leaked unhandled promise rejections.');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});
