// Selection frame that follows the object (PDF-A16). A path whose points are turned but whose matrix is upright (CAD
// plans write every line in page space) has an upright bounding box that can be many times the object: on a diagonal
// road the box covers half the plan. Its frame is the smallest turned rectangle around its points instead, and the
// handles sit on that frame. Pure geometry, shared by the shell and the unit tests.

const EPSILON = 1e-9;

/** All coordinate pairs of an SVG path string made of M/L/C/Z commands (control points included). */
export function pointsFromSvgPath(d = '') {
  const numbers = String(d).match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
  const points = [];
  for (let index = 0; index + 1 < numbers.length; index += 2) {
    const x = Number(numbers[index]);
    const y = Number(numbers[index + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y });
  }
  return points;
}

const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Convex hull (Andrew's monotone chain), counter-clockwise in a y-down plane read as y-up. */
export function convexHull(points = []) {
  const sorted = points
    .filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y))
    .map(point => ({ x: point.x, y: point.y }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const lower = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), point) <= EPSILON) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const point = sorted[index];
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), point) <= EPSILON) upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export function polygonArea(points = []) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/**
 * Smallest-area enclosing rectangle (rotating calipers over the hull's edges). Returns its four corners in screen
 * order [bottom-left, bottom-right, top-right, top-left] of the rectangle's own axes, where "top" is the long side
 * that faces up on the page; `angle` is the turn of that top edge in degrees (y down, clockwise positive).
 */
export function minimumAreaRectangle(points = []) {
  const hull = convexHull(points);
  if (hull.length < 3) return null;
  let best = null;
  for (let index = 0; index < hull.length; index += 1) {
    const a = hull[index];
    const b = hull[(index + 1) % hull.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < EPSILON) continue;
    const ux = (b.x - a.x) / length;
    const uy = (b.y - a.y) / length;
    let minU = Infinity; let maxU = -Infinity; let minV = Infinity; let maxV = -Infinity;
    for (const point of hull) {
      const u = point.x * ux + point.y * uy;
      const v = -point.x * uy + point.y * ux;
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area - EPSILON) best = { area, ux, uy, minU, maxU, minV, maxV };
  }
  if (!best) return null;
  const { ux, uy } = best;
  const at = (u, v) => ({ x: u * ux - v * uy, y: u * uy + v * ux });
  // Corners of the rectangle in its own (u, v) axes, then choose which side is "top": the frame reads like the
  // object, so the long side is horizontal-ish and the top is the side nearer the top of the page.
  let corners = [at(best.minU, best.minV), at(best.maxU, best.minV), at(best.maxU, best.maxV), at(best.minU, best.maxV)];
  const width = best.maxU - best.minU;
  const height = best.maxV - best.minV;
  if (height > width) corners = [corners[1], corners[2], corners[3], corners[0]];
  // corners[0] → corners[1] is now along the long side. Make it run left to right (the top edge reads left to right).
  const edge = { x: corners[1].x - corners[0].x, y: corners[1].y - corners[0].y };
  if (edge.x < -EPSILON || (Math.abs(edge.x) <= EPSILON && edge.y > 0)) corners = [corners[2], corners[3], corners[0], corners[1]];
  // Of the two long sides, the one with the smaller mean y is the top.
  const sideA = (corners[0].y + corners[1].y) / 2;
  const sideB = (corners[2].y + corners[3].y) / 2;
  const [tl, tr, br, bl] = sideA <= sideB
    ? [corners[0], corners[1], corners[2], corners[3]]
    : [corners[3], corners[2], corners[1], corners[0]];
  // Keep tl → tr running left to right after the flip.
  const ordered = tr.x >= tl.x ? { tl, tr, br, bl } : { tl: tr, tr: tl, br: bl, bl: br };
  const angle = Math.atan2(ordered.tr.y - ordered.tl.y, ordered.tr.x - ordered.tl.x) * 180 / Math.PI;
  return {
    corners: [ordered.bl, ordered.br, ordered.tr, ordered.tl],
    angle,
    area: best.area,
    width: Math.max(width, height),
    height: Math.min(width, height),
  };
}

/**
 * The turned frame for a path drawn in the box (0, 0, w, h), or null when the upright box is good enough: the turned
 * rectangle must save at least `minGain` of the box's area and be turned by more than `minAngle` degrees. The quad is
 * in the box's local units in the editor's quad order [bl, br, tr, tl] (QUAD_CORNER_INDICES: tl 3, tr 2, bl 0).
 */
export function orientedPathFrame(points = [], box = {}, { minGain = 0.2, minAngle = 3, pad = 0 } = {}) {
  const w = Number(box.w);
  const h = Number(box.h);
  if (!(w > 0) || !(h > 0) || points.length < 3) return null;
  const rect = minimumAreaRectangle(points);
  if (!rect || !(rect.height > 0)) return null;
  const turn = Math.abs(((rect.angle % 90) + 90) % 90);
  if (Math.min(turn, 90 - turn) < minAngle) return null;
  if (rect.area > w * h * (1 - minGain)) return null;
  // `pad` (half the stroke width) keeps the line's own thickness and caps inside the frame.
  const [bl, br, tr, tl] = rect.corners;
  const unit = (a, b) => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
  const u = unit(tl, tr);
  const v = unit(tl, bl);
  const move = (point, su, sv) => ({ x: point.x + (u.x * su + v.x * sv) * pad, y: point.y + (u.y * su + v.y * sv) * pad });
  const quad = pad > 0 ? [move(bl, -1, 1), move(br, 1, 1), move(tr, 1, -1), move(tl, -1, -1)] : rect.corners;
  return { quad, angle: rect.angle };
}

/** Angle of a quad's top edge (tl → tr, quad order [bl, br, tr, tl]) in degrees, y down. */
export function quadTopEdgeAngle(quad = []) {
  const tl = quad[3];
  const tr = quad[2];
  if (!tl || !tr) return 0;
  return Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180 / Math.PI;
}

/** A turn in degrees as the chip shows it: -180 < a ≤ 180, one decimal. */
export function formatTurn(degrees) {
  let value = ((Number(degrees) % 360) + 540) % 360 - 180;
  if (value === -180) value = 180;
  const rounded = Math.round(value * 10) / 10;
  return `${(Object.is(rounded, -0) ? 0 : rounded).toFixed(1)}°`;
}

/**
 * The turned frame of an object from its matrix and its upright page box, for objects the engine reports without a
 * turned quad (a Form XObject drawn turned). The local rectangle u × v is solved from W = |a|u + |c|v, H = |b|u + |d|v
 * (W, H: the upright box in page units). Returns the quad in the box's local display units (y down) in the order
 * [bl, br, tr, tl] of the object's own corners, or null for an upright, skewed or ambiguous (near 45° square) case.
 */
export function matrixFrameQuad(matrix, box = {}) {
  const m = Array.isArray(matrix) ? { a: matrix[0], b: matrix[1], c: matrix[2], d: matrix[3] } : matrix;
  const a = Number(m?.a); const b = Number(m?.b); const c = Number(m?.c); const d = Number(m?.d);
  const w = Number(box.w); const h = Number(box.h);
  if (![a, b, c, d, w, h].every(Number.isFinite) || !(w > 0) || !(h > 0)) return null;
  const sx = Math.hypot(a, b);
  const sy = Math.hypot(c, d);
  if (sx < EPSILON || sy < EPSILON) return null;
  // Upright (or a quarter turn): the upright box is the frame.
  if (Math.abs(b) / sx < 0.02 || Math.abs(a) / sx < 0.02) return null;
  // Skewed: the axes are not perpendicular.
  if (Math.abs(a * c + b * d) / (sx * sy) > 0.02) return null;
  const det = Math.abs(a) * Math.abs(d) - Math.abs(c) * Math.abs(b);
  if (Math.abs(det) < 0.05 * sx * sy) return null;
  const u = (w * Math.abs(d) - h * Math.abs(c)) / det;
  const v = (h * Math.abs(a) - w * Math.abs(b)) / det;
  if (!(u > 0) || !(v > 0)) return null;
  const corner = (su, sv) => {
    const dx = a * su * u / 2 + c * sv * v / 2;
    const dy = b * su * u / 2 + d * sv * v / 2;
    return { x: w / 2 + dx, y: h / 2 - dy };
  };
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}
