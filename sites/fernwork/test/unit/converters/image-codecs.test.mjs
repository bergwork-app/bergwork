import assert from 'node:assert/strict';
import test from 'node:test';
import {
  copyJpegMetadata,
  encodeBmpPixels,
  encodeGifPixels,
} from '../../../tools/js/converters/image-codecs.js';

const pixels = {
  width: 2,
  height: 2,
  data: Uint8ClampedArray.from([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]),
};

test('writes a 24-bit BMP with matching dimensions and payload size', () => {
  const bytes = encodeBmpPixels(pixels);
  const view = new DataView(bytes.buffer);
  assert.equal(Buffer.from(bytes.subarray(0, 2)).toString(), 'BM');
  assert.equal(view.getUint32(2, true), bytes.length);
  assert.equal(view.getInt32(18, true), 2);
  assert.equal(view.getInt32(22, true), 2);
  assert.equal(view.getUint16(28, true), 24);
});

test('writes a complete GIF89a stream with matching dimensions', () => {
  const bytes = encodeGifPixels(pixels);
  const view = new DataView(bytes.buffer);
  assert.equal(Buffer.from(bytes.subarray(0, 6)).toString(), 'GIF89a');
  assert.equal(view.getUint16(6, true), 2);
  assert.equal(view.getUint16(8, true), 2);
  assert.equal(bytes.at(-1), 0x3b);
});

test('copies JPEG EXIF and ICC segments while normalizing orientation', () => {
  const exif = Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0, 0,
    0x49, 0x49, 0x2a, 0, 8, 0, 0, 0,
    1, 0,
    0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
    0, 0, 0, 0,
  ]);
  const icc = Uint8Array.from([0xff, 0xe2, 0x00, 0x04, 0x49, 0x43]);
  const source = Uint8Array.from([0xff, 0xd8, ...exif, ...icc, 0xff, 0xda, 0, 2]);
  const encoded = Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
  const output = copyJpegMetadata(source, encoded);
  assert.equal(output.length, encoded.length + exif.length + icc.length);
  assert.equal(output[2], 0xff);
  assert.equal(output[3], 0xe1);
  assert.equal(output[30], 1);
  assert.equal(output[31], 0);
  assert.deepEqual(output.subarray(-encoded.length + 2), encoded.subarray(2));
});
