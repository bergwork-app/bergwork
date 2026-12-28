// @ts-check

function finiteMatrix(matrix) {
  if (!matrix || typeof matrix !== 'object') return null;
  const values = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(matrix[key]));
  if (!values.every(Number.isFinite)) return null;
  return Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((key, index) => [key, values[index]]));
}

function float32Matrix(matrix) {
  const finite = finiteMatrix(matrix);
  if (!finite) return null;
  const values = new Float32Array([
    finite.a,
    finite.b,
    finite.c,
    finite.d,
    finite.e,
    finite.f,
  ]);
  if (![...values].every(Number.isFinite)) return null;
  return {
    a: values[0],
    b: values[1],
    c: values[2],
    d: values[3],
    e: values[4],
    f: values[5],
  };
}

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

function transform(matrix, point) {
  return {
    x: matrix.a * point.x + matrix.c * point.y + matrix.e,
    y: matrix.b * point.x + matrix.d * point.y + matrix.f,
  };
}

/**
 * Validate the transform PDFium will actually consume after its JavaScript
 * numbers cross the FS_MATRIX float ABI. Four unit-square corners completely
 * characterize the affine image-local mapping.
 *
 * @param {object} input
 * @param {Record<string, number>} input.suppliedTransform
 * @param {Record<string, number>} input.defaultDisplayMatrix
 * @param {Record<string, number>} input.imageMatrix
 * @param {Record<string, number>} input.localToBitmap
 * @param {number} [input.tolerancePixels]
 * @returns {{ ok: boolean, matrix: Record<string, number> | null, maxErrorPixels: number | null, reason: string }}
 */
export function validateImagePreviewFloatTransform({
  suppliedTransform,
  defaultDisplayMatrix,
  imageMatrix,
  localToBitmap,
  tolerancePixels = 0.25,
}) {
  if (!Number.isFinite(tolerancePixels) || tolerancePixels < 0) {
    throw new TypeError('tolerancePixels must be a non-negative finite number.');
  }
  const suppliedFloat32 = float32Matrix(suppliedTransform);
  const displayFloat32 = float32Matrix(defaultDisplayMatrix);
  const imageFloat32 = float32Matrix(imageMatrix);
  const expected = finiteMatrix(localToBitmap);
  if (!suppliedFloat32 || !displayFloat32 || !imageFloat32 || !expected) {
    return Object.freeze({
      ok: false,
      matrix: null,
      maxErrorPixels: null,
      reason: 'non-finite-float32-matrix',
    });
  }
  // PDFium applies the image matrix, then its private default page display
  // matrix, then the caller-supplied post-transform.
  const actual = multiply(multiply(suppliedFloat32, displayFloat32), imageFloat32);
  const corners = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  let maxErrorPixels = 0;
  for (const corner of corners) {
    const actualPoint = transform(actual, corner);
    const expectedPoint = transform(expected, corner);
    const error = Math.hypot(
      actualPoint.x - expectedPoint.x,
      actualPoint.y - expectedPoint.y,
    );
    if (!Number.isFinite(error)) {
      return Object.freeze({
        ok: false,
        matrix: suppliedFloat32,
        maxErrorPixels: null,
        reason: 'non-finite-rendered-corner',
      });
    }
    maxErrorPixels = Math.max(maxErrorPixels, error);
  }
  return Object.freeze({
    ok: maxErrorPixels <= tolerancePixels,
    matrix: Object.freeze(suppliedFloat32),
    maxErrorPixels,
    reason: maxErrorPixels <= tolerancePixels ? '' : 'float32-coordinate-loss',
  });
}
