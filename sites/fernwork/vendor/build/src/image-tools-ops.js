export function cropAspectRatio(value, width, height) {
  if (value === 'free') return null;
  if (value === 'original') return width > 0 && height > 0 ? width / height : null;
  const match = /^(\d+):(\d+)$/.exec(value || '');
  if (!match) return null;
  return Number(match[1]) / Number(match[2]);
}

export function fittedCropRect(width, height, ratio, coverage = 0.8) {
  let w = width * coverage;
  let h = height * coverage;
  if (ratio) {
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
  }
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

const clampTo = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * The crop box while the pointer drags it, like a photo editor: the box stays inside the image, a dragged edge
 * stops at the border, the edges that are not dragged never move, an edge never crosses the opposite one (the box
 * stops at `minSize`), and with a ratio the box stops growing as soon as any edge reaches the border.
 *
 * `hit` is 'move', 'new' (a box drawn from `start`) or the dragged edges ('n', 'se', 'w' …); `start` and `point`
 * are image pixels, `initial` is the box when the drag began.
 */
export function cropDragRect({ hit, start, point, initial, ratio = null, minSize = 4 }, imageWidth, imageHeight) {
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const min = Math.max(1, Math.min(minSize, imageWidth, imageHeight));

  if (hit === 'move') {
    const w = Math.min(initial.w, imageWidth);
    const h = Math.min(initial.h, imageHeight);
    return {
      x: clampTo(initial.x + dx, 0, imageWidth - w),
      y: clampTo(initial.y + dy, 0, imageHeight - h),
      w,
      h,
    };
  }

  if (hit === 'new') {
    const ax = clampTo(start.x, 0, imageWidth);
    const ay = clampTo(start.y, 0, imageHeight);
    const left = dx < 0;
    const up = dy < 0;
    const maxW = left ? ax : imageWidth - ax;
    const maxH = up ? ay : imageHeight - ay;
    let w = Math.min(Math.abs(dx), maxW);
    let h = Math.min(Math.abs(dy), maxH);
    if (ratio) {
      if (Math.abs(dx) / Math.max(1e-9, Math.abs(dy)) > ratio) h = w / ratio;
      else w = h * ratio;
      if (w > maxW) { w = maxW; h = w / ratio; }
      if (h > maxH) { h = maxH; w = h * ratio; }
    }
    w = Math.max(w, Math.min(min, maxW));
    h = Math.max(h, Math.min(min, maxH));
    return { x: left ? ax - w : ax, y: up ? ay - h : ay, w, h };
  }

  const x0 = initial.x;
  const y0 = initial.y;
  const x1 = initial.x + initial.w;
  const y1 = initial.y + initial.h;
  const west = hit.includes('w');
  const east = hit.includes('e');
  const north = hit.includes('n');
  const south = hit.includes('s');
  let left = west ? clampTo(x0 + dx, 0, x1 - min) : x0;
  let right = east ? clampTo(x1 + dx, x0 + min, imageWidth) : x1;
  let top = north ? clampTo(y0 + dy, 0, y1 - min) : y0;
  let bottom = south ? clampTo(y1 + dy, y0 + min, imageHeight) : y1;
  if (!ratio) return { x: left, y: top, w: right - left, h: bottom - top };

  const horizontal = west || east;
  const vertical = north || south;
  let w = right - left;
  let h = bottom - top;
  if (horizontal && vertical) {
    // Corner: the opposite corner is the anchor; the box follows the smaller side so it never leaves the image.
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
  } else if (horizontal) {
    // Side edge: the height follows, centred on the box; it stops where the top or bottom reaches the border.
    const cy = (y0 + y1) / 2;
    const maxH = 2 * Math.min(cy, imageHeight - cy);
    h = w / ratio;
    if (h > maxH) { h = maxH; w = h * ratio; }
  } else {
    const cx = (x0 + x1) / 2;
    const maxW = 2 * Math.min(cx, imageWidth - cx);
    w = h * ratio;
    if (w > maxW) { w = maxW; h = w / ratio; }
  }
  // Keep the minimum size without crossing the border on the anchored side.
  const minW = Math.max(min, min * ratio);
  if (w < minW) { w = minW; h = w / ratio; }

  let x;
  let y;
  if (horizontal) x = west ? x1 - w : x0;
  else x = (x0 + x1) / 2 - w / 2;
  if (vertical) y = north ? y1 - h : y0;
  else y = (y0 + y1) / 2 - h / 2;
  return { x, y, w, h };
}

/**
 * A view (x, y in CSS px, scale) moved so that at least a strip of the image (up to 96 px, half the area at most)
 * stays inside the visible area: panning or zooming can never throw the photo off screen.
 */
export function keepImageInView(view, imageWidth, imageHeight, area) {
  if (!imageWidth || !imageHeight || !area?.width || !area?.height) return view;
  const w = imageWidth * view.scale;
  const h = imageHeight * view.scale;
  const keepX = Math.min(96, w, area.width / 2);
  const keepY = Math.min(96, h, area.height / 2);
  return {
    ...view,
    x: clampTo(view.x, area.x + keepX - w, area.x + area.width - keepX),
    y: clampTo(view.y, area.y + keepY - h, area.y + area.height - keepY),
  };
}

export function transformSize(width, height, operation, angle = 0) {
  if (operation === 'rotate-left' || operation === 'rotate-right') {
    return { width: height, height: width };
  }
  if (operation !== 'straighten') return { width, height };
  const radians = angle * Math.PI / 180;
  return {
    width: Math.max(1, Math.ceil(Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians)))),
    height: Math.max(1, Math.ceil(Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians)))),
  };
}

export function transformPoint(point, width, height, operation, angle = 0) {
  if (operation === 'rotate-left') return { x: point.y, y: width - point.x };
  if (operation === 'rotate-right') return { x: height - point.y, y: point.x };
  if (operation === 'flip-horizontal') return { x: width - point.x, y: point.y };
  if (operation === 'flip-vertical') return { x: point.x, y: height - point.y };
  if (operation !== 'straighten') return { ...point };
  const radians = angle * Math.PI / 180;
  const size = transformSize(width, height, operation, angle);
  const x = point.x - width / 2;
  const y = point.y - height / 2;
  return {
    x: x * Math.cos(radians) - y * Math.sin(radians) + size.width / 2,
    y: x * Math.sin(radians) + y * Math.cos(radians) + size.height / 2,
  };
}

export function transformElement(element, bounds, width, height, operation, angle = 0) {
  const center = transformPoint({
    x: bounds.x + bounds.w / 2,
    y: bounds.y + bounds.h / 2,
  }, width, height, operation, angle);
  let rotation = Number(element.rotation) || 0;
  let scaleX = Number(element.scaleX) || 1;
  let scaleY = Number(element.scaleY) || 1;
  if (operation === 'rotate-left') rotation -= 90;
  if (operation === 'rotate-right') rotation += 90;
  if (operation === 'straighten') rotation += Number(angle) || 0;
  if (operation === 'flip-horizontal') scaleX *= -1;
  if (operation === 'flip-vertical') scaleY *= -1;
  return {
    ...element,
    x: center.x - bounds.w / 2,
    y: center.y - bounds.h / 2,
    rotation,
    scaleX,
    scaleY,
  };
}

export function sharpenImageData(imageData, amount) {
  const strength = Math.max(0, Math.min(1, Number(amount) || 0));
  if (!strength) return imageData;
  const { width, height, data } = imageData;
  const source = new Uint8ClampedArray(data);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const neighbors = source[index - width * 4 + channel] + source[index + width * 4 + channel]
          + source[index - 4 + channel] + source[index + 4 + channel];
        data[index + channel] = source[index + channel] * (1 + 4 * strength) - neighbors * strength;
      }
    }
  }
  return imageData;
}
