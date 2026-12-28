// Where the value field of a chosen measurement stands: beside its drawing, never on it. On the line it took the press
// that should move the dimension line (user tour 2026-12-25).

const GAP = 8;

const inside = (area, box) => box.left >= area.left - 0.5 && box.top >= area.top - 0.5 &&
  box.left + box.width <= area.right + 0.5 && box.top + box.height <= area.bottom + 0.5;

/** Whether the segment a–b comes closer than `gap` to the box. */
export function segmentTouches(box, a, b, gap = 0) {
  const [left, top, right, bottom] = [box.left - gap, box.top - gap, box.left + box.width + gap, box.top + box.height + gap];
  let from = 0, to = 1;
  for (const [start, delta, low, high] of [[a.x, b.x - a.x, left, right], [a.y, b.y - a.y, top, bottom]]) {
    if (Math.abs(delta) < 1e-9) { if (start <= low || start >= high) return false; continue; }
    const [one, two] = [(low - start) / delta, (high - start) / delta];
    from = Math.max(from, Math.min(one, two));
    to = Math.min(to, Math.max(one, two));
  }
  return from < to;
}

/**
 * `drawn`: the box of the whole drawing with its caption; `segments`: its lines ([a, b]); `size`: the field's; `area`: the room
 * free of the editor's bars, `view`: the whole page view, bars or not (all in window pixels). Returns { left, top }, or null while
 * the drawing is scrolled out of the view.
 */
export function placeMeasureChip({ drawn, segments, size, area, view = area }) {
  if (drawn.right < view.left || drawn.left > view.right || drawn.bottom < view.top || drawn.top > view.bottom) return null;
  const clampX = left => Math.max(area.left, Math.min(left, area.right - size.width));
  const clampY = top => Math.max(area.top, Math.min(top, area.bottom - size.height));
  const places = [
    { left: clampX(drawn.left), top: drawn.top - GAP - size.height },
    { left: clampX(drawn.left), top: drawn.bottom + GAP },
    { left: drawn.right + GAP, top: clampY(drawn.top) },
    { left: drawn.left - GAP - size.width, top: clampY(drawn.top) },
    // Longer than the room on every side: a corner of the room its lines do not go through.
    ...[area.top, area.bottom - size.height].flatMap(top => [area.left, area.right - size.width].map(left => ({ left, top }))),
  ];
  const free = places.find(place => {
    const box = { ...place, width: size.width, height: size.height };
    return inside(area, box) && !segments.some(([a, b]) => segmentTouches(box, a, b, GAP / 2));
  });
  return free || { left: clampX(drawn.left), top: clampY(drawn.top - GAP - size.height) };
}

const ADD_BESIDE = 17; // px from the line to the plus; the line itself takes the mouse 6 px to each side
/**
 * Where the plus of a section (`line`, page points as shown) sits, in px: beside its middle, on the other side than its value
 * (measurementAppearance: above, for a line drawn downwards on its right), outside of a closed shape, never off the page.
 * `straight`: a dimension, its value follows the whole line; `text`: where the value stands, `textHeight` its height in px.
 * Null: the section is too short.
 */
export function addPointGrip(line, index, { zoom, closed = false, straight = false, text = 'above', textHeight = 0, width, height }) {
  const [a, b, first, last] = [line[index], line[(index + 1) % line.length], line[0], line[line.length - 1]].map(point => ({ x: point.x * zoom, y: point.y * zoom }));
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(length >= 36)) return null;
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const [from, to] = straight ? [first, last] : [a, b], along = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const turn = ((to.x - from.x) / along < -1e-6 ? -1 : 1) * (text === 'below' ? -1 : 1);
  let side = { x: -(to.y - from.y) / along * turn, y: (to.x - from.x) / along * turn };
  if (closed) {
    const centre = line.reduce((sum, point) => ({ x: sum.x + point.x * zoom / line.length, y: sum.y + point.y * zoom / line.length }), { x: 0, y: 0 });
    if ((centre.x - middle.x) * side.x + (centre.y - middle.y) * side.y > 0) side = { x: -side.x, y: -side.y };
  }
  const beside = text === 'inline' ? Math.max(ADD_BESIDE, textHeight / 2 + 12) : ADD_BESIDE;
  const place = sign => ({ x: middle.x + side.x * beside * sign, y: middle.y + side.y * beside * sign });
  const fits = ({ x, y }) => x >= 6 && y >= 6 && x <= width - 6 && y <= height - 6;
  if (fits(place(1))) return place(1);
  // The other side is the value's: there only without one in the way.
  return closed && fits(place(-1)) ? place(-1) : null;
}
