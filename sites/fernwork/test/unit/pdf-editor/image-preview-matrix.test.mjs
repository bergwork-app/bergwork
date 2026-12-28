import test from 'node:test';
import assert from 'node:assert/strict';

import { validateImagePreviewFloatTransform } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/image-preview-matrix.js';

function multiply(left, right) {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

function invert(matrix) {
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  return {
    a: matrix.d / determinant,
    b: -matrix.b / determinant,
    c: -matrix.c / determinant,
    d: matrix.a / determinant,
    e: (matrix.c * matrix.f - matrix.d * matrix.e) / determinant,
    f: (matrix.b * matrix.e - matrix.a * matrix.f) / determinant,
  };
}

function suppliedFor(imageMatrix, displayMatrix, localToBitmap) {
  return multiply(multiply(localToBitmap, invert(imageMatrix)), invert(displayMatrix));
}

test('float32 preview transform preserves rotated and sheared image-local corners', () => {
  const imageMatrix = { a: 60.40036, b: 13.75, c: -8.125, d: 62.98218, e: 2013.1106, f: 1484.5818 };
  const displayMatrix = { a: 0, b: 1, c: 1, d: 0, e: -15, f: -20 };
  const localToBitmap = { a: 512, b: 0, c: 0, d: -509, e: 0, f: 509 };
  const result = validateImagePreviewFloatTransform({
    suppliedTransform: suppliedFor(imageMatrix, displayMatrix, localToBitmap),
    defaultDisplayMatrix: displayMatrix,
    imageMatrix,
    localToBitmap,
  });
  assert.equal(result.ok, true);
  assert.equal(result.reason, '');
  assert.ok(result.maxErrorPixels <= 0.25);
  assert.deepEqual(Object.values(result.matrix), Object.values(result.matrix).map(Math.fround));
});

test('float32 preview transform rejects ABI overflow before PDFium render', () => {
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const result = validateImagePreviewFloatTransform({
    suppliedTransform: { ...identity, a: Number.MAX_VALUE },
    defaultDisplayMatrix: identity,
    imageMatrix: identity,
    localToBitmap: identity,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'non-finite-float32-matrix');
  assert.equal(result.matrix, null);
});

test('float32 preview transform rejects catastrophic translation cancellation', () => {
  const imageMatrix = { a: 100, b: 0, c: 17, d: 80, e: 1_000_000_003, f: 1_000_000_007 };
  const displayMatrix = { a: 1, b: 0, c: 0, d: -1, e: 0, f: 4_000 };
  const localToBitmap = { a: 512, b: 0, c: 0, d: -410, e: 0, f: 410 };
  const result = validateImagePreviewFloatTransform({
    suppliedTransform: suppliedFor(imageMatrix, displayMatrix, localToBitmap),
    defaultDisplayMatrix: displayMatrix,
    imageMatrix,
    localToBitmap,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'float32-coordinate-loss');
  assert.ok(result.maxErrorPixels > 0.25);
});

test('matrix validation performs a fixed four-corner calculation', () => {
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  assert.throws(
    () => validateImagePreviewFloatTransform({
      suppliedTransform: identity,
      defaultDisplayMatrix: identity,
      imageMatrix: identity,
      localToBitmap: identity,
      tolerancePixels: Number.NaN,
    }),
    /tolerancePixels/,
  );
});
