// @ts-check
import { absoluteMarkupQuads, markupWithAbsoluteQuads } from './text-markup-binding.js';

// A text markup as a range of the page's text, for its two grips on a phone (phone-markup-grips-and-ios): which
// characters it covers, where its ends are, and the mark for other ends. Everything is in unzoomed page units, so the
// zoom and the page's rotation (which turns the lines' `angle`) need no case of their own.

const EPSILON = 1e-3;

/**
 * One line of text: `origin` is the corner where it starts (top left of upright text), `u` runs along it, `v` down to
 * the next line; `stops[i]` is how far character i starts from the origin.
 * `item` and `from` say which text it comes from: the item's index and the line's first character in it.
 * @typedef {{ text: string, origin: number[], u: number[], v: number[], height: number, stops: number[], item: number,
 *   from: number }} TextLine
 * @typedef {{ line: number, offset: number }} TextStop
 */

/** The page's text lines in reading order. `measure(text)` is any width proportional to the drawn one. */
export function markupTextLines(items, measure) {
  /** @type {TextLine[]} */
  const lines = [];
  for (const [itemIndex, item] of (items || []).entries()) {
    const rows = String(item.text || '').split('\n');
    const widest = Math.max(...rows.map(measure));
    if (!(widest > 0) || !(item.inlineSize > 0) || !(item.blockSize > 0)) continue;
    const angle = Number(item.angle) || 0;
    const u = [Math.cos(angle), Math.sin(angle)];
    const v = [-u[1], u[0]];
    const centre = [item.x + item.w / 2, item.y + item.h / 2];
    const height = item.blockSize / rows.length;
    let from = 0;
    rows.forEach((text, row) => {
      const start = from;
      from += text.length + 1;
      if (!text.trim()) return;
      const down = row * height - item.blockSize / 2;
      lines.push({
        text, u, v, height, item: itemIndex, from: start,
        origin: [0, 1].map(axis => centre[axis] - u[axis] * item.inlineSize / 2 + v[axis] * down),
        stops: Array.from({ length: text.length + 1 }, (_, index) => measure(text.slice(0, index)) / widest * item.inlineSize),
      });
    });
  }
  return lines;
}

const inLine = (line, [x, y]) => {
  const dx = x - line.origin[0];
  const dy = y - line.origin[1];
  return [dx * line.u[0] + dy * line.u[1], dx * line.v[0] + dy * line.v[1]];
};

const onPage = (line, along, down) => [0, 1].map(axis => line.origin[axis] + line.u[axis] * along + line.v[axis] * down);

const nearestStop = (line, along) => line.stops.reduce((best, stop, index) => (
  Math.abs(stop - along) < Math.abs(line.stops[best] - along) ? index : best), 0);

/** The text stop at a point; beside and between the lines the nearest line answers, so a finger may leave the text. */
export function textStopAt(lines, point) {
  let best = null;
  lines.forEach((line, index) => {
    const [along, down] = inLine(line, point);
    const beside = Math.max(0, -along, along - line.stops[line.stops.length - 1]);
    const above = Math.max(0, -down, down - line.height);
    const distance = above * 4 + beside;
    if (!best || distance < best.distance) best = { distance, line: index, offset: nearestStop(line, along) };
  });
  return best && { line: best.line, offset: best.offset };
}

/** The stop of a character position in an item's text; the end of a line for a position between lines. */
export function textStopOfItem(lines, item, position) {
  let best = null;
  lines.forEach((line, index) => {
    if (line.item !== item || line.from > position) return;
    best = { line: index, offset: Math.min(position - line.from, line.text.length) };
  });
  return best;
}

export const compareStops = (a, b) => a.line - b.line || a.offset - b.offset;

/** The characters a mark covers, from its first to its last; null when it lies on none of the lines. */
export function markupTextRange(lines, annotation) {
  const quads = absoluteMarkupQuads(annotation);
  let start = null;
  let end = null;
  lines.forEach((line, index) => {
    for (const quad of quads) {
      const corners = quad.points || [[quad.x, quad.y], [quad.x + quad.w, quad.y], [quad.x, quad.y + quad.h], [quad.x + quad.w, quad.y + quad.h]];
      const own = corners.map(corner => inLine(line, corner));
      const middle = own.reduce((sum, corner) => sum + corner[1], 0) / own.length;
      if (middle < 0 || middle > line.height) continue;
      const from = nearestStop(line, Math.min(...own.map(corner => corner[0])));
      const to = nearestStop(line, Math.max(...own.map(corner => corner[0])));
      if (to <= from) continue;
      if (!start || compareStops({ line: index, offset: from }, start) < 0) start = { line: index, offset: from };
      if (!end || compareStops({ line: index, offset: to }, end) > 0) end = { line: index, offset: to };
    }
  });
  return start && end ? { start, end } : null;
}

/** The mark with the range's lines instead of its own; null when they hold no visible character. */
export function markupForTextRange(lines, annotation, { start, end }) {
  const quads = [];
  const texts = [];
  for (let index = start.line; index <= end.line; index += 1) {
    const line = lines[index];
    let from = index === start.line ? start.offset : 0;
    let to = index === end.line ? end.offset : line.text.length;
    while (from < to && /\s/u.test(line.text[from])) from += 1;
    while (to > from && /\s/u.test(line.text[to - 1])) to -= 1;
    if (to <= from) continue;
    texts.push(line.text.slice(from, to));
    const points = [[from, 0], [to, 0], [from, line.height], [to, line.height]]
      .map(([offset, down]) => onPage(line, offset === from ? line.stops[from] : line.stops[to], down));
    const xs = points.map(point => point[0]);
    const ys = points.map(point => point[1]);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const straight = Math.abs(line.u[0]) < EPSILON || Math.abs(line.u[1]) < EPSILON;
    quads.push(straight ? box : { ...box, points });
  }
  const next = markupWithAbsoluteQuads(annotation, quads);
  return next && { ...next, text: texts.join(' ').replace(/\s+/gu, ' ').slice(0, 2000) };
}

/** The range after one end was dragged to `stop`. The ends never pass each other: at least one character stays. */
export function draggedTextRange(lines, range, side, stop) {
  const other = side === 'start' ? range.end : range.start;
  const order = compareStops(stop, other);
  if (side === 'start' ? order < 0 : order > 0) return { ...range, [side]: stop };
  if (side === 'start') {
    return { ...range, start: other.offset > 0 ? { line: other.line, offset: other.offset - 1 } : range.start };
  }
  return { ...range, end: other.offset < lines[other.line].text.length ? { line: other.line, offset: other.offset + 1 } : range.end };
}

/** Where the grip of an end sits: at the line's upper corner for the start, the lower one for the end, and which way out. */
export function gripPlace(lines, range, side) {
  const stop = range[side];
  const line = lines[stop.line];
  const down = side === 'start' ? 0 : line.height;
  const sign = side === 'start' ? -1 : 1;
  return {
    point: onPage(line, line.stops[stop.offset], down),
    middle: onPage(line, line.stops[stop.offset], line.height / 2),
    out: [line.v[0] * sign, line.v[1] * sign],
  };
}
