// A drag is anchored in display-page coordinates, never in a CSS hit box.
// Reading the current surface rectangle accounts for scrolling and for the
// temporary page-stack transform used by wheel zoom before React settles it.
const positive = value => Number.isFinite(value) && value > 0;

export function captureDragPageAnchor(pointer, surfaceRect, pageSize) {
  if (!surfaceRect || !positive(surfaceRect.width) || !positive(surfaceRect.height) ||
      !positive(pageSize?.width) || !positive(pageSize?.height) ||
      !Number.isFinite(pointer?.clientX) || !Number.isFinite(pointer?.clientY)) return null;
  const scaleX = surfaceRect.width / pageSize.width;
  const scaleY = surfaceRect.height / pageSize.height;
  return {
    pageWidth: pageSize.width,
    pageHeight: pageSize.height,
    startX: (pointer.clientX - surfaceRect.left) / scaleX,
    startY: (pointer.clientY - surfaceRect.top) / scaleY,
    startScaleX: scaleX,
    startScaleY: scaleY,
  };
}

export function dragPageDelta(anchor, pointer, surfaceRect) {
  if (!anchor || !surfaceRect || !positive(surfaceRect.width) || !positive(surfaceRect.height) ||
      !Number.isFinite(pointer?.clientX) || !Number.isFinite(pointer?.clientY)) return null;
  const scaleX = surfaceRect.width / anchor.pageWidth;
  const scaleY = surfaceRect.height / anchor.pageHeight;
  return {
    dx: (pointer.clientX - surfaceRect.left) / scaleX - anchor.startX,
    dy: (pointer.clientY - surfaceRect.top) / scaleY - anchor.startY,
    scaleX,
    scaleY,
  };
}

// What stays on the page of a placed object, in page units: 24 px to grab it
// again, half of a smaller object, at least 4 px. Large objects keep 10 % of
// their shorter side, and an object under 4 px stays wholly on the page.
export function grabAreaLength(length, otherLength, pageLength, scale) {
  const grab = Math.max(4, Math.min(24, length * scale / 2)) / scale;
  return Math.min(length, pageLength, Math.max(grab, Math.min(length, otherLength) * 0.1));
}

export function positionWithinGrabArea(position, length, otherLength, pageLength, scale) {
  const overlap = grabAreaLength(length, otherLength, pageLength, scale);
  return Math.max(overlap - length, Math.min(pageLength - overlap, position));
}

// A relative move stops at the grab area. An object already past it, such as
// one from the file, may still move back but does not jump.
export function limitMoveToGrabArea(rect, dx, dy, pageSize, scale) {
  const limit = (position, delta, length, otherLength, pageLength) => {
    const overlap = grabAreaLength(length, otherLength, pageLength, scale);
    const low = Math.min(position, overlap - length), high = Math.max(position, pageLength - overlap);
    return Math.max(low, Math.min(high, position + delta)) - position;
  };
  return { dx: limit(rect.x, dx, rect.w, rect.h, pageSize.width),
    dy: limit(rect.y, dy, rect.h, rect.w, pageSize.height) };
}

// Offsets per object (a typed X or Y for a multi-selection, Arrange): each object stops at its own grab area.
// `offsets` is a Map key → { dx, dy }, `entries` [{ key, rect }]; offsets without a rect pass unchanged.
export function limitOffsetsToGrabArea(offsets, entries, pageSize, scale) {
  const rects = new Map((entries || []).filter(entry => entry?.rect).map(entry => [entry.key, entry.rect]));
  return new Map([...offsets].map(([key, offset]) => {
    const rect = rects.get(key);
    if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return [key, offset];
    return [key, { ...offset, ...limitMoveToGrabArea(rect, Number(offset?.dx) || 0, Number(offset?.dy) || 0, pageSize, scale) }];
  }));
}

// Placing copies with their top-left corner at `at` (Paste here, Alt+drag, Ctrl+D repeating it): the group keeps
// its grab area on the page like a move. Returns the offset { x, y } that moves the rects there.
export function placedAtWithinGrabArea(rects, at, pageSize, scale) {
  const finite = (rects || []).map(rect => ({ x: Number(rect?.x), y: Number(rect?.y),
    w: Number(rect?.w ?? rect?.width), h: Number(rect?.h ?? rect?.height) }))
    .filter(rect => Number.isFinite(rect.x) && Number.isFinite(rect.y));
  if (!finite.length) return { x: 0, y: 0 };
  const left = Math.min(...finite.map(rect => rect.x)), top = Math.min(...finite.map(rect => rect.y));
  const sized = finite.filter(rect => Number.isFinite(rect.w) && Number.isFinite(rect.h));
  if (!sized.length || !positive(pageSize?.width) || !positive(pageSize?.height) || !positive(scale)) {
    return { x: at.x - left, y: at.y - top };
  }
  const width = Math.max(...sized.map(rect => rect.x + rect.w)) - left;
  const height = Math.max(...sized.map(rect => rect.y + rect.h)) - top;
  return {
    x: positionWithinGrabArea(at.x, width, height, pageSize.width, scale) - left,
    y: positionWithinGrabArea(at.y, height, width, pageSize.height, scale) - top,
  };
}

export function pointerMovedBeyondSlop(start, current, slop) {
  return Number.isFinite(start?.clientX) && Number.isFinite(start?.clientY) &&
    Number.isFinite(current?.clientX) && Number.isFinite(current?.clientY) &&
    Math.hypot(current.clientX - start.clientX, current.clientY - start.clientY) >= slop;
}

// A CSS minimum hit size improves selection without changing PDF geometry.
// The logical value is written by the draft compositor after every resize so
// a rapid successor gesture can use newer visible geometry before React lands.
export function logicalDragDimension(stylePixels, modelPoints, zoom, draftPoints = NaN) {
  const scale = Number(zoom);
  const style = Number(stylePixels);
  const model = Number(modelPoints);
  const draft = Number(draftPoints);
  if (positive(draft)) return draft;
  if (!positive(scale) || !positive(style)) return model;
  if (positive(model) && style <= 8.001 && model * scale <= 8.001) return model;
  return style / scale;
}
