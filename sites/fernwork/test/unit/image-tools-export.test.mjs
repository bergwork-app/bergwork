import test from 'node:test';
import assert from 'node:assert/strict';
import { canPreserveOriginal, encodeForTarget, isLossyMime, savingsPercent, stripJpegMetadata, stripPngMetadata } from '../../vendor/build/src/image-tools-export.js';

test('target-size search returns the highest tested quality below the limit', async () => {
  const result = await encodeForTarget(async (quality) => ({ size: Math.round(quality * 1000) }), 500, 10);
  assert.ok(result.blob.size <= 500);
  assert.ok(result.blob.size >= 498);
  assert.ok(result.quality > 0.49 && result.quality < 0.502);
});

test('target-size search reports the minimum when the target is impossible', async () => {
  const result = await encodeForTarget(async () => ({ size: 800 }), 500);
  assert.equal(result.quality, 0.01);
  assert.equal(result.blob.size, 800);
});

test('metadata preservation is limited to an untouched same-format original', () => {
  const original = new Blob(['jpeg'], { type: 'image/jpeg' });
  const doc = { versions: [{ blob: original }], elements: [], imageOpacity: 100 };
  assert.equal(canPreserveOriginal(doc, 'image/jpeg'), true);
  assert.equal(canPreserveOriginal({ ...doc, elements: [{ id: 'x' }] }, 'image/jpeg'), false);
  assert.equal(canPreserveOriginal(doc, 'image/png'), false);
});

test('format and saving helpers report meaningful values', () => {
  assert.equal(isLossyMime('image/jpeg'), true);
  assert.equal(isLossyMime('image/png'), false);
  assert.equal(savingsPercent(1000, 400), 60);
  assert.equal(savingsPercent(1000, 1200), -20);
});

test('an unchanged PNG loses its text, EXIF and time chunks but keeps image and colour chunks', () => {
  const chunk = (type, body = []) => {
    const length = body.length;
    return [length >>> 24, (length >>> 16) & 255, (length >>> 8) & 255, length & 255, ...[...type].map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0];
  };
  const png = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk('IHDR', Array(13).fill(1)), ...chunk('sRGB', [0]), ...chunk('tEXt', [65, 0, 66]), ...chunk('eXIf', [1, 2]),
    ...chunk('IDAT', [9, 9, 9]), ...chunk('tIME', Array(7).fill(0)), ...chunk('IEND'),
  ]);
  const stripped = stripPngMetadata(png);
  const types = [];
  for (let at = 8; at < stripped.length;) {
    const length = (stripped[at] << 24) | (stripped[at + 1] << 16) | (stripped[at + 2] << 8) | stripped[at + 3];
    types.push(String.fromCharCode(...stripped.subarray(at + 4, at + 8)));
    at += 12 + length;
  }
  assert.deepEqual(types, ['IHDR', 'sRGB', 'IDAT', 'IEND']);
  assert.equal(stripPngMetadata(new Uint8Array([1, 2, 3])), null);
  assert.equal(stripPngMetadata(png.subarray(0, png.length - 12)), null, 'truncated PNG');
});

test('an unchanged JPEG loses EXIF, IPTC and comments but keeps JFIF, ICC and the image data (start check w13)', () => {
  const segment = (marker, body) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  // EXIF with one IFD entry: Orientation = value (big-endian TIFF).
  const exif = (value) => [...'Exif'].map((c) => c.charCodeAt(0)).concat([0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
  const jpeg = (orientation) => new Uint8Array([
    0xff, 0xd8,
    ...segment(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, exif(orientation)),
    ...segment(0xe2, [73, 67, 67, 0, 1, 1]),
    ...segment(0xed, [80, 104, 111]),
    ...segment(0xfe, [104, 105]),
    ...segment(0xdb, [0, 1, 2]),
    0xff, 0xda, 0, 4, 9, 9, 7, 7, 7, 0xff, 0xd9,
  ]);
  const stripped = stripJpegMetadata(jpeg(1));
  const markers = [];
  for (let at = 2; at < stripped.length;) {
    markers.push(stripped[at + 1].toString(16));
    if (stripped[at + 1] === 0xda) break;
    at += 2 + ((stripped[at + 2] << 8) | stripped[at + 3]);
  }
  assert.deepEqual(markers, ['e0', 'e2', 'db', 'da']);
  assert.deepEqual([...stripped.subarray(-7)], [9, 9, 7, 7, 7, 0xff, 0xd9]);
  assert.equal(stripJpegMetadata(jpeg(6)), null, 'a turned photo is re-encoded upright, not stripped of its orientation');
  assert.equal(stripJpegMetadata(new Uint8Array([1, 2, 3])), null);
});
