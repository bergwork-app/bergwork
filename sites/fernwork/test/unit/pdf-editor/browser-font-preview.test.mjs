import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { installBrowserFontPreviews } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/browser-font-preview.js';

const bytes = value => new TextEncoder().encode(value);
const hash = value => createHash('sha256').update(value).digest('hex');

test('browser font previews verify content hashes, isolate families, cap bytes, and dispose owned faces', async () => {
  const one = bytes('one'); const two = bytes('two');
  class Face { constructor(family, data, descriptors) { Object.assign(this, { family, data, descriptors }); } async load() { return this; } }
  const added = new Set();
  const result = await installBrowserFontPreviews({
    catalog: [
      { hash: hash(one), fontWeight: '400', fontStyle: 'normal' },
      { hash: hash(two), fontWeight: '700', fontStyle: 'italic' },
      { hash: '0'.repeat(64), fontWeight: '400', fontStyle: 'normal' },
    ],
    copyResource: async resourceHash => ({ bytes: resourceHash === hash(one) ? one : two }),
    FontFaceCtor: Face, fontSet: { add: face => added.add(face), delete: face => added.delete(face) },
    subtle: webcrypto.subtle, maxBytes: one.length + two.length,
  });
  assert.equal(result.families.size, 2);
  assert.notEqual(result.families.get(hash(one)), result.families.get(hash(two)));
  assert.deepEqual([...added].map(face => face.descriptors), [
    { weight: '400', style: 'normal' }, { weight: '700', style: 'italic' },
  ]);
  result.dispose();
  assert.equal(added.size, 0);
});

test('browser font preview failures and unavailable browser APIs stay nonblocking', async () => {
  const value = bytes('font'); const digest = hash(value);
  class BadFace { async load() { throw new Error('font sanitizer rejected'); } }
  const result = await installBrowserFontPreviews({
    catalog: [{ hash: digest }], copyResource: async () => ({ bytes: value }),
    FontFaceCtor: BadFace, fontSet: { add() { throw new Error('must not add'); }, delete() {} },
    subtle: webcrypto.subtle,
  });
  assert.equal(result.families.size, 0);
  assert.equal((await installBrowserFontPreviews()).families.size, 0);
});

test('hash mismatches and the face-count cap cannot register font previews', async () => {
  const one = bytes('one'); const two = bytes('two');
  class Face { async load() { return this; } }
  const added = [];
  const mismatch = await installBrowserFontPreviews({
    catalog: [{ hash: '0'.repeat(64) }], copyResource: async () => ({ bytes: one }),
    FontFaceCtor: Face, fontSet: { add: face => added.push(face), delete() {} }, subtle: webcrypto.subtle,
  });
  assert.equal(mismatch.families.size, 0);
  const capped = await installBrowserFontPreviews({
    catalog: [{ hash: hash(one) }, { hash: hash(two) }],
    copyResource: async resourceHash => ({ bytes: resourceHash === hash(one) ? one : two }),
    FontFaceCtor: Face, fontSet: { add: face => added.push(face), delete() {} }, subtle: webcrypto.subtle,
    maxFaces: 1,
  });
  assert.deepEqual([...capped.families.keys()], [hash(one)]);
});

test('an obsolete document epoch cannot register a face after asynchronous loading', async () => {
  const value = bytes('epoch-font'); const digest = hash(value);
  let release;
  class DeferredFace { async load() { await new Promise(resolve => { release = resolve; }); return this; } }
  const added = [];
  const controller = new AbortController();
  const pending = installBrowserFontPreviews({
    catalog: [{ hash: digest }], copyResource: async () => ({ bytes: value }),
    FontFaceCtor: DeferredFace, fontSet: { add: face => added.push(face), delete() {} },
    subtle: webcrypto.subtle, signal: controller.signal,
  });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  release();
  const result = await pending;
  assert.equal(result.families.size, 0);
  assert.equal(added.length, 0);
});

test('disposing a partly loaded epoch removes faces registered before cancellation', async () => {
  const one = bytes('first'); const two = bytes('second');
  let release;
  let loads = 0;
  class Face { async load() { loads += 1; if (loads === 2) await new Promise(resolve => { release = resolve; }); return this; } }
  const added = new Set();
  const controller = new AbortController();
  const pending = installBrowserFontPreviews({
    catalog: [{ hash: hash(one) }, { hash: hash(two) }],
    copyResource: async resourceHash => ({ bytes: resourceHash === hash(one) ? one : two }),
    FontFaceCtor: Face, fontSet: { add: face => added.add(face), delete: face => added.delete(face) },
    subtle: webcrypto.subtle, signal: controller.signal,
  });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal(added.size, 1);
  controller.abort(); release();
  const result = await pending;
  result.dispose();
  assert.equal(added.size, 0);
});

test('rejected faces do not consume the registered-byte budget and loading has a distinct status', async () => {
  const rejected = bytes('reject-me'); const valid = bytes('valid-face');
  const oversized = bytes('this-face-exceeds-the-per-face-budget');
  const events = [];
  class Face {
    constructor(family) { this.family = family; }
    async load() { if (this.family.endsWith(hash(rejected))) throw new Error('sanitizer'); return this; }
  }
  const resources = new Map([rejected, valid, oversized].map(value => [hash(value), value]));
  const result = await installBrowserFontPreviews({
    catalog: [...resources.keys()].map(hash => ({ hash })),
    copyResource: async digest => ({ bytes: resources.get(digest) }),
    FontFaceCtor: Face, fontSet: { add() {}, delete() {} }, subtle: webcrypto.subtle,
    maxBytes: valid.length, maxFaceBytes: valid.length,
    onStatus: (digest, status) => events.push([digest, status]),
  });
  assert.deepEqual([...result.families.keys()], [hash(valid)]);
  assert.deepEqual([...result.statuses], [[hash(rejected), 'failed'], [hash(valid), 'ready'], [hash(oversized), 'limited']]);
  assert.deepEqual(events, [[hash(rejected), 'loading'], [hash(rejected), 'failed'],
    [hash(valid), 'loading'], [hash(valid), 'ready'], [hash(oversized), 'loading'], [hash(oversized), 'limited']]);
});
