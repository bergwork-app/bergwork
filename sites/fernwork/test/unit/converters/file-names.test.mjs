import assert from 'node:assert/strict';
import test from 'node:test';
import { errorMessage, uniqueFileName } from '../../../tools/js/converters/file-names.js';

test('allocates case-insensitive collision-safe download names', () => {
  const used = new Set();
  assert.equal(uniqueFileName('photo.webp', used), 'photo.webp');
  assert.equal(uniqueFileName('Photo.webp', used), 'Photo (2).webp');
  assert.equal(uniqueFileName('photo.webp', used), 'photo (3).webp');
});

test('normalizes non-Error failures for useful UI messages', () => {
  assert.equal(errorMessage(new Error('Decoder failed')), 'Decoder failed');
  assert.equal(errorMessage({}), 'Unknown conversion error');
  assert.equal(errorMessage({ message: 'Bad pixels' }), 'Bad pixels');
});
