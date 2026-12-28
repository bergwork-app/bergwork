import { fitPicture, frameWithin } from '../model/picture-frame.js';

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
export function cropAspect(crop, ratio, aspect) {
  return ratio ? frameWithin(crop, fitPicture(crop.w * aspect / crop.h, ratio)) : crop;
}

export function pictureDelta(dx, dy, inline, block) {
  const det = inline.x * block.y - inline.y * block.x;
  return { x: (block.y * dx - block.x * dy) / det, y: (inline.x * dy - inline.y * dx) / det };
}

// Pan is relative to the matrix at entry. The crop is always in the original image, including while
// panning: the two displacements cancel, leaving the page-space opening exactly where it was.
export function dragCrop(start, handle, delta, { ratio = 0, centred = false, minWidth = .005, minHeight = .005 } = {}) {
  const { crop, pan } = start;
  if (!handle) {
    const x = clamp(crop.x - delta.x, 0, 1 - crop.w), y = clamp(crop.y - delta.y, 0, 1 - crop.h);
    return { crop: { ...crop, x, y }, pan: { x: pan.x + crop.x - x, y: pan.y + crop.y - y } };
  }
  const horizontal = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const vertical = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const ax = centred || !horizontal ? .5 : horizontal > 0 ? 0 : 1;
  const ay = centred || !vertical ? .5 : vertical > 0 ? 0 : 1;
  const x = crop.x + ax * crop.w, y = crop.y + ay * crop.h;
  const limit = (at, anchor) => anchor === 0 ? 1 - at : anchor === 1 ? at : 2 * Math.min(at, 1 - at);
  const maxW = limit(x, ax), maxH = limit(y, ay);
  let w = crop.w + horizontal * delta.x * (centred ? 2 : 1);
  let h = crop.h + vertical * delta.y * (centred ? 2 : 1);
  if (ratio) {
    // When locked, the limiting axis also limits its partner. A side grip grows around the opposite
    // side's centre, a corner keeps the opposite corner fixed.
    if (!horizontal || (vertical && Math.abs(h - crop.h) * ratio > Math.abs(w - crop.w))) w = h * ratio;
    w = clamp(w, Math.max(minWidth, minHeight * ratio), Math.min(maxW, maxH * ratio));
    h = w / ratio;
  } else {
    w = clamp(w, Math.min(minWidth, crop.w), maxW);
    h = clamp(h, Math.min(minHeight, crop.h), maxH);
  }
  return { crop: { x: Math.max(0, x - ax * w), y: Math.max(0, y - ay * h), w, h }, pan };
}

// CSS cursors do not turn with an element's transform. Project each direction onto the page,
// including the reflection, then choose the closest of the four double-ended arrows.
export function cropCursor(grip, inline, block) {
  const horizontal = grip.includes('e') ? 1 : grip.includes('w') ? -1 : 0;
  const vertical = grip.includes('s') ? 1 : grip.includes('n') ? -1 : 0;
  const iw = horizontal / Math.hypot(inline.x, inline.y), bh = vertical / Math.hypot(block.x, block.y);
  const angle = Math.atan2(iw * inline.y + bh * block.y, iw * inline.x + bh * block.x);
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][(Math.round(4 * angle / Math.PI) + 4) % 4];
}
