// Picture rectangles use fractions of the original pixels, from the top left. The PDF matrix maps the
// unit square from its bottom left. All fitting and panning happens before rotation or reflection.
export const wholePicture = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

export function fitPicture(frameAspect, imageAspect) {
  const w = Math.min(1, imageAspect / frameAspect);
  const h = Math.min(1, frameAspect / imageAspect);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

export function pictureMatrix(matrix, rect) {
  const { a, b, c, d, e, f } = matrix;
  const { x, y, w, h } = rect;
  return { a: a * w, b: b * w, c: c * h, d: d * h,
    e: e + a * x + c * (1 - y - h), f: f + b * x + d * (1 - y - h) };
}

// A camera turn is often baked into the PDF placement, not into the pixels. Express the
// displayed right and up directions in the old picture's axes, including its containing
// Form and the page rotation. Undo only axis-aligned import transforms, never a user's turn.
// Inserted pictures already use the author's orientation (turn = null).
export function replacementPlacement(matrix, frame, imageAspect, pageRotation, turn) {
  const { a, b, c, d } = matrix;
  const width = Math.hypot(a, b), height = Math.hypot(c, d);
  const orient = {};
  if (turn != null) {
    const angle = (pageRotation - turn) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const xx = (cos * a + sin * b) / width, xy = (cos * b - sin * a) / width;
    const yx = (cos * c + sin * d) / height, yy = (cos * d - sin * c) / height;
    if (Math.abs(xx) < 1e-6 && Math.abs(yy) < 1e-6) orient.swapAxes = true;
    if (orient.swapAxes || (Math.abs(xy) < 1e-6 && Math.abs(yx) < 1e-6)) {
      if ((orient.swapAxes ? yx : xx) < 0) orient.flipX = true;
      if ((orient.swapAxes ? xy : yy) < 0) orient.flipY = true;
    }
  }
  const fit = fitPicture(width * frame.w / (height * frame.h), orient.swapAxes ? 1 / imageAspect : imageAspect);
  return { ...frameWithin(frame, fit), ...orient };
}

// The journal stores a permutation of the unit square. Apply it in the local matrix,
// so nested Forms work too. Older replacement commands keep their original axes.
export function replacementMatrix(matrix, placement) {
  const fitted = pictureMatrix(matrix, placement);
  let { a, b, c, d, e, f } = fitted;
  if (placement.swapAxes === true) [a, b, c, d] = [c, d, a, b];
  if (placement.flipX === true) { e += a; f += b; a = -a; b = -b; }
  if (placement.flipY === true) { e += c; f += d; c = -c; d = -d; }
  return { a, b, c, d, e, f };
}

export function pictureQuad({ a, b, c, d, e, f }) {
  return [{ x: e, y: f }, { x: e + a, y: f + b }, { x: e + a + c, y: f + b + d }, { x: e + c, y: f + d }];
}

export function frameWithin(frame, rect) {
  const angle = frame.angle || 0;
  const dx = rect.x * frame.w, dy = rect.y * frame.h;
  return { x: frame.x + Math.cos(angle) * dx - Math.sin(angle) * dy,
    y: frame.y + Math.sin(angle) * dx + Math.cos(angle) * dy, w: rect.w * frame.w, h: rect.h * frame.h };
}

export function validPictureRect(rect) {
  return rect && [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) &&
    rect.x >= -1e-7 && rect.y >= -1e-7 && rect.w > 0 && rect.h > 0 &&
    rect.x + rect.w <= 1.0000001 && rect.y + rect.h <= 1.0000001;
}

// Retain only complete pixels. Rounding a fractional edge outwards could keep information
// that the user deliberately put just outside the frame.
export function retainedPixels(crop, size) {
  const x = Math.ceil(crop.x * size.width - 1e-6), y = Math.ceil(crop.y * size.height - 1e-6);
  const width = Math.floor((crop.x + crop.w) * size.width + 1e-6) - x;
  const height = Math.floor((crop.y + crop.h) * size.height + 1e-6) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function trimPictureReason(crop, size) {
  if (!size || size.width > 8192 || size.height > 8192 || size.width * size.height > 16 * 1024 * 1024) {
    return 'This picture is too large to trim at its original resolution.';
  }
  if (crop.w === 1 && crop.h === 1) return 'Crop a picture before deleting the hidden areas.';
  return retainedPixels(crop, size) ? '' : 'The frame must contain at least one complete pixel.';
}
