// What measuring snaps to: ends and corners, crossings, midpoints and, last, the nearest place on a line. Built once per
// page from its line segments (PDF user space); a pointer move looks at the few cells around it.

import { nearestPoint } from './pdf-measure.js';

const CELL = 24;
/** Long lines of a plan cross hundreds of cells: more segments than this per page keep their ends and midpoints only. */
const MAX_LINE_SEGMENTS = 60000;

const cellsOf = (segment, visit) => {
  const steps = Math.max(1, Math.ceil(Math.hypot(segment.b.x - segment.a.x, segment.b.y - segment.a.y) / (CELL / 2)));
  let last = '';
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const key = `${Math.floor((segment.a.x + (segment.b.x - segment.a.x) * t) / CELL)}:${Math.floor((segment.a.y + (segment.b.y - segment.a.y) * t) / CELL)}`;
    if (key !== last) visit(key);
    last = key;
  }
};

export function segmentCrossing(s, t) {
  const rx = s.b.x - s.a.x, ry = s.b.y - s.a.y, qx = t.b.x - t.a.x, qy = t.b.y - t.a.y;
  const cross = rx * qy - ry * qx;
  if (Math.abs(cross) < 1e-9) return null;
  const u = ((t.a.x - s.a.x) * qy - (t.a.y - s.a.y) * qx) / cross;
  const v = ((t.a.x - s.a.x) * ry - (t.a.y - s.a.y) * rx) / cross;
  return u >= -1e-6 && u <= 1 + 1e-6 && v >= -1e-6 && v <= 1 + 1e-6 ? { x: s.a.x + rx * u, y: s.a.y + ry * u } : null;
}

export function nearestOnSegment(segment, point) {
  const dx = segment.b.x - segment.a.x, dy = segment.b.y - segment.a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point.x - segment.a.x) * dx + (point.y - segment.a.y) * dy) / length)) : 0;
  return { x: segment.a.x + dx * t, y: segment.a.y + dy * t };
}

export function createMeasureSnap({ points = [], segments = [] } = {}) {
  const ends = new Map(), middles = new Map(), lines = new Map();
  const put = (map, key, value) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  const putPoint = (map, point) => put(map, `${Math.floor(point.x / CELL)}:${Math.floor(point.y / CELL)}`, point);
  for (const point of points) putPoint(ends, point);
  segments.forEach((segment, index) => {
    putPoint(ends, segment.a);
    putPoint(ends, segment.b);
    putPoint(middles, { x: (segment.a.x + segment.b.x) / 2, y: (segment.a.y + segment.b.y) / 2 });
    if (index < MAX_LINE_SEGMENTS) cellsOf(segment, key => put(lines, key, segment));
  });
  const around = (map, point, threshold) => {
    const reach = Math.ceil(threshold / CELL), cx = Math.floor(point.x / CELL), cy = Math.floor(point.y / CELL);
    const found = new Set();
    for (let x = cx - reach; x <= cx + reach; x += 1) for (let y = cy - reach; y <= cy + reach; y += 1) {
      for (const value of map.get(`${x}:${y}`) || []) found.add(value);
    }
    return [...found];
  };
  return {
    /** { x, y, type: 'end' | 'crossing' | 'middle' | 'line' } within `threshold`, or null. A point wins over a line. */
    nearest(point, threshold) {
      const end = nearestPoint(point, around(ends, point, threshold), threshold);
      if (end) return { x: end.x, y: end.y, type: 'end' };
      const close = around(lines, point, threshold).map(segment => ({ segment, foot: nearestOnSegment(segment, point) }))
        .map(entry => ({ ...entry, distance: Math.hypot(entry.foot.x - point.x, entry.foot.y - point.y) }))
        .filter(entry => entry.distance <= threshold).sort((a, b) => a.distance - b.distance).slice(0, 24);
      const crossings = [];
      close.forEach((entry, index) => close.slice(index + 1).forEach(other => {
        const crossing = segmentCrossing(entry.segment, other.segment);
        if (crossing) crossings.push(crossing);
      }));
      const crossing = nearestPoint(point, crossings, threshold);
      if (crossing) return { ...crossing, type: 'crossing' };
      const middle = nearestPoint(point, around(middles, point, threshold), threshold);
      if (middle) return { x: middle.x, y: middle.y, type: 'middle' };
      return close.length ? { ...close[0].foot, type: 'line' } : null;
    },
  };
}

/** Line segments of the page's PDF paths (user space). Curves count by their end points only. */
export function pathSegmentsFromObjects(objects = [], limit = 120000) {
  const out = [];
  for (const object of objects) {
    if (String(object?.typeName || '').toLowerCase() !== 'path' || !Array.isArray(object?.path?.sampledSegments)) continue;
    const m = object.pageMatrix || object.matrix || { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const at = point => ({ x: Number(m.a ?? 1) * point.x + Number(m.c ?? 0) * point.y + Number(m.e ?? 0),
      y: Number(m.b ?? 0) * point.x + Number(m.d ?? 1) * point.y + Number(m.f ?? 0) });
    let start = null, last = null;
    for (const segment of object.path.sampledSegments) {
      const raw = segment?.point;
      if (!raw || !Number.isFinite(Number(raw.x)) || !Number.isFinite(Number(raw.y))) continue;
      const point = at(raw);
      // FPDF_SEGMENT_LINETO 0, BEZIERTO 1, MOVETO 2.
      if (Number(segment.type) === 2 || !last) start = point;
      else if (Number(segment.type) === 0) out.push({ a: last, b: point });
      if (segment.close && start && Math.hypot(point.x - start.x, point.y - start.y) > 1e-6) out.push({ a: point, b: start });
      last = segment.close ? start : point;
      if (out.length >= limit) return out;
    }
  }
  return out;
}
