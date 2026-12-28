// What the modifier keys and handles do to a shape, as in PowerPoint (support.microsoft.com: "Resize a picture, shape,
// text box, or other object"): Shift keeps the proportions or steps a line by 45°, Ctrl works from the centre. Pure
// geometry in display points (y down); one place for one shape and for a whole selection.

const EIGHTH_TURN = Math.PI / 4;

/** `end` on the nearest 45° direction from `start`, keeping the pointer's way along it. */
export function lineEndIn45(start, end) {
  const dx = end.x - start.x, dy = end.y - start.y;
  if (!dx && !dy) return { x: end.x, y: end.y };
  const angle = Math.round(Math.atan2(dy, dx) / EIGHTH_TURN) * EIGHTH_TURN;
  const along = dx * Math.cos(angle) + dy * Math.sin(angle);
  return { x: start.x + Math.cos(angle) * along, y: start.y + Math.sin(angle) * along };
}

/** The two corners (or line ends) a drawing gesture gives: Shift draws a square, circle or straight line, Ctrl from the centre. */
export function drawnCorners({ start, end, line = false, shift = false, ctrl = false }) {
  let to = { x: end.x, y: end.y };
  if (shift && line) to = lineEndIn45(start, end);
  else if (shift) {
    const side = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
    to = { x: start.x + (end.x < start.x ? -side : side), y: start.y + (end.y < start.y ? -side : side) };
  }
  return { start: ctrl ? { x: 2 * start.x - to.x, y: 2 * start.y - to.y } : { x: start.x, y: start.y }, end: to };
}

/** A square that would leave the page shrinks as a whole; `room` is the page inside the stroke. */
export function drawnCornersOnPage(gesture, { left, top, right, bottom }) {
  const { start, end } = drawnCorners(gesture);
  if (!gesture.shift && !gesture.ctrl) return { start, end };
  const from = gesture.start;
  const reach = (origin, value, low, high) => (value > origin ? (high - origin) / (value - origin) : value < origin ? (origin - low) / (origin - value) : Infinity);
  const share = Math.max(0, Math.min(1, reach(from.x, end.x, left, right), reach(from.y, end.y, top, bottom),
    gesture.ctrl ? reach(from.x, start.x, left, right) : Infinity, gesture.ctrl ? reach(from.y, start.y, top, bottom) : Infinity));
  const shrink = point => ({ x: from.x + (point.x - from.x) * share, y: from.y + (point.y - from.y) * share });
  return { start: gesture.ctrl ? shrink(start) : start, end: shrink(end) };
}

/** `resize(dx, dy)` gives the box for a handle's way; with Ctrl both sides move, the centre stays. */
export function resizeFromCentre(box, resize, dx, dy) {
  const next = resize(dx * 2, dy * 2);
  if (!next) return next;
  return { ...next, x: box.x + box.w / 2 - next.w / 2, y: box.y + box.h / 2 - next.h / 2 };
}

/**
 * The scale of a selection's frame while one of its handles is dragged: { scaleX, scaleY, anchor }. A corner keeps the
 * proportions (text and turned objects cannot be stretched one way), Ctrl scales about the centre.
 */
export function frameScale(bounds, handle, dx, dy, { ctrl = false, minimum = 0.05 } = {}) {
  const factor = ctrl ? 2 : 1;
  const wide = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const high = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const across = wide ? (bounds.w + wide * dx * factor) / Math.max(1e-6, bounds.w) : 0;
  const down = high ? (bounds.h + high * dy * factor) / Math.max(1e-6, bounds.h) : 0;
  const scale = Math.max(minimum, wide && high ? Math.max(across, down) : wide ? across : down);
  const side = letter => (ctrl ? 0.5 : letter);
  const anchor = {
    x: bounds.x + bounds.w * side(wide > 0 ? 0 : wide < 0 ? 1 : 0.5),
    y: bounds.y + bounds.h * side(high > 0 ? 0 : high < 0 ? 1 : 0.5),
  };
  return { scaleX: scale, scaleY: scale, anchor };
}

/** The point a group transform leaves in place: a scale's anchor (its frame's top left unless it names one), a turn's centre. */
export function groupTransformAnchor(transform, bounds) {
  if (transform?.kind === 'rotate') return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
  return transform?.anchor || { x: bounds.x, y: bounds.y };
}

/** Where a group transform puts a point. */
export function groupTransformPoint(transform, bounds, point) {
  const anchor = groupTransformAnchor(transform, bounds);
  const dx = point.x - anchor.x, dy = point.y - anchor.y;
  if (transform.kind === 'resize') return { x: anchor.x + dx * transform.scaleX, y: anchor.y + dy * transform.scaleY };
  const turn = transform.degrees * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
  return { x: anchor.x + dx * cos - dy * sin, y: anchor.y + dx * sin + dy * cos };
}

/** The ends of a line or arrow, in display points. */
export function lineEnds(ann) {
  const x = Number(ann.x || 0), y = Number(ann.y || 0);
  return [{ x: x + Number(ann.x1 || 0), y: y + Number(ann.y1 || 0) },
    { x: x + Number(ann.x2 ?? ann.w ?? 0), y: y + Number(ann.y2 ?? ann.h ?? 0) }];
}

/** A box in a group that is scaled or turned: scaled with it, or turned about the group's centre with its own size. */
export function groupTransformRect(transform, bounds, rect) {
  if (!transform || !bounds) return rect;
  if (transform.kind === 'resize') {
    return { ...groupTransformPoint(transform, bounds, rect), w: rect.w * transform.scaleX, h: rect.h * transform.scaleY };
  }
  const radians = transform.degrees * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2;
  const dx = rect.x + rect.w / 2 - cx, dy = rect.y + rect.h / 2 - cy;
  return { ...rect, x: cx + dx * cos - dy * sin - rect.w / 2, y: cy + dx * sin + dy * cos - rect.h / 2 };
}
