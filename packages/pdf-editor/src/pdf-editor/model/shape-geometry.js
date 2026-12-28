// What PDFium draws for a drawn shape (its generated appearances, read from saved files on 2026-12-23), as SVG path data
// in the shape's own box: the browser's picture of a shape that is being drawn, moved, turned or resized is the page's.
// Strokes lie inside the box, corners are mitred, lines end flat, a freehand line is round.

import { strokeDashArray } from './stroke-dash.js';

const number = value => String(Math.round(Number(value) * 1000) / 1000);
const KAPPA = 0.5522847498;

/** A rectangle with rounded corners as path data (only M, L, C and Z), the radius at most half its shorter side. */
export function roundedRectPath(x, y, w, h, radius) {
  const r = Math.max(0, Math.min(Number(radius) || 0, w / 2, h / 2)), k = r * (1 - KAPPA);
  const at = (px, py) => `${number(px)} ${number(py)}`;
  if (!r) return `M${at(x, y)}L${at(x + w, y)}L${at(x + w, y + h)}L${at(x, y + h)}Z`;
  return [`M${at(x + r, y)}`, `L${at(x + w - r, y)}`, `C${at(x + w - k, y)} ${at(x + w, y + k)} ${at(x + w, y + r)}`,
    `L${at(x + w, y + h - r)}`, `C${at(x + w, y + h - k)} ${at(x + w - k, y + h)} ${at(x + w - r, y + h)}`,
    `L${at(x + r, y + h)}`, `C${at(x + k, y + h)} ${at(x, y + h - k)} ${at(x, y + h - r)}`,
    `L${at(x, y + r)}`, `C${at(x, y + k)} ${at(x + k, y)} ${at(x + r, y)}`, 'Z'].join('');
}

/** The corner radius of a drawn rectangle (points) and the entry it is written as; 0 takes away what `replaced` had. */
export const CORNER_RADIUS_KEY = 'FWCornerRadius';
export const cornerRadiusOf = ann => (ann?.type === 'rect' ? Math.max(0, Math.min(1000, Number(ann.cornerRadius) || 0)) : 0);
export function cornerRadiusEntry(ann, replaced = null) {
  const radius = cornerRadiusOf(ann);
  if (radius) return { [CORNER_RADIUS_KEY]: `(${number(radius)})` };
  return cornerRadiusOf(replaced) ? { [CORNER_RADIUS_KEY]: null } : null;
}

/** The stroke width the shape is written with. */
export function shapeStrokeWidth(ann) {
  if (ann.type === 'arrow' || ann.type === 'draw') return Math.max(0, Number(ann.strokeWidth || 1));
  return ann.strokeEnabled === false ? 0 : Math.max(0, Number(ann.strokeWidth || 0));
}

function boxPath(ann, width) {
  const inset = width / 2;
  const w = Math.max(0.01, Number(ann.w || 0) - width), h = Math.max(0.01, Number(ann.h || 0) - width);
  if (ann.type === 'rect' && cornerRadiusOf(ann)) return roundedRectPath(inset, inset, w, h, cornerRadiusOf(ann));
  if (ann.type === 'rect') return `M${[inset, inset].map(number).join(' ')}h${number(w)}v${number(h)}h${number(-w)}Z`;
  const rx = w / 2, ry = h / 2, cx = inset + rx, cy = inset + ry;
  const curve = (...values) => `C${values.map(number).join(' ')}`;
  return [`M${number(cx + rx)} ${number(cy)}`,
    curve(cx + rx, cy + ry * KAPPA, cx + rx * KAPPA, cy + ry, cx, cy + ry),
    curve(cx - rx * KAPPA, cy + ry, cx - rx, cy + ry * KAPPA, cx - rx, cy),
    curve(cx - rx, cy - ry * KAPPA, cx - rx * KAPPA, cy - ry, cx, cy - ry),
    curve(cx + rx * KAPPA, cy - ry, cx + rx, cy - ry * KAPPA, cx + rx, cy), 'Z'].join('');
}

// A line end: `filled` is PDF's ClosedArrow (a hollow triangle without an interior colour), 9 stroke widths long at 30°;
// `circle` has 2.5 stroke widths as its radius.
function tipPath(tip, end, angle, width) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const at = (x, y) => `${number(end.x + x * cos - y * sin)} ${number(end.y + x * sin + y * cos)}`;
  if (tip === 'circle') {
    const r = 2.5 * width, k = r * KAPPA;
    return `M${at(r, 0)}C${at(r, k)} ${at(k, r)} ${at(0, r)}C${at(-k, r)} ${at(-r, k)} ${at(-r, 0)}` +
      `C${at(-r, -k)} ${at(-k, -r)} ${at(0, -r)}C${at(k, -r)} ${at(r, -k)} ${at(r, 0)}Z`;
  }
  const length = 9 * width * Math.cos(Math.PI / 6), half = 4.5 * width;
  return tip === 'open' ? `M${at(-length, half)}L${at(0, 0)}L${at(-length, -half)}`
    : `M${at(0, 0)}L${at(-length, half)}L${at(-length, -half)}Z`;
}

/** The dashes of a shape's stroke (points), or null. PDFium draws an arrow's head dashed only as the line before it: not. */
export const shapeDash = ann => strokeDashArray(ann.strokeDash, shapeStrokeWidth(ann));

/**
 * The parts of a drawn shape in its box (page points): `{ width, parts: [{ key, tip?, line?, d }] }`, or null for a type
 * that is none. `line` is an arrow's shaft ({ x1, y1, x2, y2 }).
 */
export function shapeParts(ann) {
  const width = shapeStrokeWidth(ann);
  if (ann.type === 'rect' || ann.type === 'ellipse') return { width, parts: [{ key: 'shape', d: boxPath(ann, width) }] };
  if (ann.type === 'draw') {
    const d = (ann.points || []).map((point, index) => `${index ? 'L' : 'M'}${number(point.x - (ann.x || 0))} ${number(point.y - (ann.y || 0))}`).join('');
    return { width, parts: [{ key: 'shape', d }] };
  }
  if (ann.type !== 'arrow') return null;
  const start = { x: Number(ann.x1 ?? 0), y: Number(ann.y1 ?? 0) };
  const end = { x: Number(ann.x2 ?? ann.w ?? 100), y: Number(ann.y2 ?? ann.h ?? 100) };
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const startTip = ann.arrowTipStart || 'none', endTip = ann.arrowTipEnd || ann.arrowTip || 'filled';
  return { width, startTip, endTip, parts: [
    { key: 'line', line: { x1: start.x, y1: start.y, x2: end.x, y2: end.y } },
    ...(startTip === 'none' ? [] : [{ key: 'start', tip: startTip, d: tipPath(startTip, start, angle + Math.PI, width) }]),
    ...(endTip === 'none' ? [] : [{ key: 'end', tip: endTip, d: tipPath(endTip, end, angle, width) }]),
  ] };
}
