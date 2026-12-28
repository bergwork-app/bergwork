import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

// Fonts kept in the file go through base64. The browser's own conversion and the one for browsers without it have to give the
// same: the text is compared with what an earlier version wrote.
let worker;
before(async () => { worker = await inspectionWorker({ extraExports: ['fontResourceCatalogBase64', 'fontResourceCatalogBytes'] }); });
after(() => worker.close());

test('both ways of base64 give the same text and the same bytes, broken text is refused by both', () => {
  const { fontResourceCatalogBase64: encode, fontResourceCatalogBytes: decode } = worker.api;
  const samples = [0, 1, 2, 3, 12_000, 70_001].map(length => Uint8Array.from({ length }, (_, index) => (index * 31 + (index >> 8)) & 0xff));
  const run = () => ({ texts: samples.map(encode), bytes: samples.map(sample => [...decode(encode(sample))]),
    refused: ['ab', '@@@@', 'abc'].map(text => { try { return [...decode(text)]; } catch { return 'refused'; } }) });
  const own = [Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64'), Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64')];
  const native = run();
  let plain;
  try {
    delete Uint8Array.prototype.toBase64;
    delete Uint8Array.fromBase64;
    plain = run();
  } finally {
    if (own[0]) Object.defineProperty(Uint8Array.prototype, 'toBase64', own[0]);
    if (own[1]) Object.defineProperty(Uint8Array, 'fromBase64', own[1]);
  }
  assert.deepEqual(native, plain);
  assert.deepEqual(native.texts, samples.map(sample => Buffer.from(sample).toString('base64')));
  assert.deepEqual(native.bytes, samples.map(sample => [...sample]));
});
