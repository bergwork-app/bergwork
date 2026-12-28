import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IMAGE_OUTPUT_FORMATS,
  assertImageBlobFormat,
  detectImageBytes,
  normalizeImageOutput,
} from '../../../tools/js/converters/image-formats.js';

test('only encoders with a real implementation are exposed', () => {
  assert.deepEqual(IMAGE_OUTPUT_FORMATS.map((format) => format.mime), [
    'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/bmp',
    'image/tiff', 'image/jxl', 'image/x-icon',
  ]);
  assert.equal(normalizeImageOutput('avif'), 'image/avif');
  assert.equal(normalizeImageOutput('gif'), 'image/gif');
  assert.equal(normalizeImageOutput('bmp'), 'image/bmp');
});

test('detects supported image signatures independently of extensions and MIME metadata', () => {
  assert.equal(detectImageBytes(Uint8Array.from([0xff, 0xd8, 0xff, 0xdb])), 'image/jpeg');
  assert.equal(detectImageBytes(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(detectImageBytes(Uint8Array.from(Buffer.from('RIFF1234WEBP'))), 'image/webp');
  assert.equal(detectImageBytes(Uint8Array.from(Buffer.from('GIF89a'))), 'image/gif');
  assert.equal(detectImageBytes(Uint8Array.from(Buffer.from('BM'))), 'image/bmp');
});

test('rejects a mislabeled canvas fallback', async () => {
  const png = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]);
  await assert.rejects(assertImageBlobFormat(png, 'image/avif'), /returned PNG, expected AVIF/);
});
