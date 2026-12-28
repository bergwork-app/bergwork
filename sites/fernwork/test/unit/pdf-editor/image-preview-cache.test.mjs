import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const start = source.indexOf('function disposeEvictedImagePreview(');
const end = source.indexOf('function LazyImageBitmap(', start);
assert.ok(start >= 0 && end > start);
const lazyEnd = source.indexOf('\nfunction resizeMatrixMetadata(', end);
function model(bytesLimit = Infinity) {
  return new Function('imagePreviewCache', 'IMAGE_PREVIEW_CACHE_LIMIT', 'IMAGE_PREVIEW_CACHE_BYTES',
    source.slice(start, end) + 'return cachedImagePreview;')(new Map(), 2, bytesLimit);
}
function bitmap() { return { closed: 0, close() { this.closed += 1; } }; }

test('preview eviction waits for every active consumer, then closes exactly once', async () => {
  const acquire = model();
  const image = bitmap();
  const first = acquire('one', () => image);
  const second = acquire('one', () => assert.fail('shared bitmap loaded twice'));
  assert.equal(await first.promise, image);
  assert.equal(await second.promise, image);
  const two = acquire('two', bitmap);
  const three = acquire('three', bitmap);
  await Promise.all([two.promise, three.promise]);
  assert.equal(image.closed, 0);
  first.release();
  assert.equal(first.active, false);
  assert.equal(second.active, true);
  assert.equal(image.closed, 0);
  second.release();
  second.release();
  assert.equal(image.closed, 1);
  two.release();
  three.release();
});

test('an evicted pending bitmap is closed when it arrives after its consumer unmounts', async () => {
  const acquire = model();
  let resolve;
  const image = bitmap();
  const first = acquire('one', () => new Promise(done => { resolve = done; }));
  await Promise.resolve();
  const two = acquire('two', bitmap);
  const three = acquire('three', bitmap);
  first.release();
  resolve(image);
  await first.promise;
  assert.equal(image.closed, 1);
  two.release();
  three.release();
});

test('a missing preview does not poison a later successful request', async () => {
  const acquire = model();
  const empty = acquire('one', () => null);
  assert.equal(await empty.promise, null);
  empty.release();
  const image = bitmap();
  const loaded = acquire('one', () => image);
  assert.equal(await loaded.promise, image);
  loaded.release();
  assert.equal(image.closed, 0, 'an unleased cached bitmap remains reusable until eviction');
});

test('a changed preview key keeps the previous canvas mounted until its replacement arrives', () => {
  const lazySource = source.slice(end, lazyEnd);
  assert.match(lazySource, /const previous = bitmapRef\.current/u);
  assert.match(lazySource, /if \(previous\?\.lease !== lease\) previous\?\.lease\.release\(\)/u);
  assert.doesNotMatch(lazySource, /bitmap\.cacheKey === cacheKey/u,
    'rendering must not hide the previous verified bitmap while a new key is loading');
});

test('a visible bitmap canvas is sized and painted during its commit', () => {
  const lazySource = source.slice(end, lazyEnd);
  assert.match(lazySource, /const paintCanvas = useCallback/u);
  assert.match(lazySource, /ref=\{paintCanvas\}/u);
  assert.match(lazySource, /width=\{bitmap\.value\.width\}/u);
  assert.match(lazySource, /context\.drawImage\(value, 0, 0\)/u);
});

test('previews that follow the zoom are also bounded by their decoded bytes (PDF-F56)', async () => {
  const acquire = model(1000);
  const large = () => ({ width: 10, height: 20, closed: 0, close() { this.closed += 1; } });
  const first = acquire('one', large);
  const one = await first.promise;
  first.release();
  const second = acquire('two', large);
  await second.promise;
  assert.equal(one.closed, 1, 'two 800-byte bitmaps exceed 1000 bytes: the older unread one closes');
  const third = acquire('two', () => assert.fail('the kept entry is shared'));
  assert.ok(await third.promise);
  second.release();
  third.release();
});
