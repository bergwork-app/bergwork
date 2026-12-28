// A TrueType font made from the outlines a PDF font draws. PDFium gives the outlines of every font in the same form
// (cubic curves), whatever its program is: TrueType, Type 1 or CFF. A word can be made bold with them where no bold face
// of its font exists: the same letters with heavier strokes (thickenGlyph).
import { glyphLocations, viewOf, writeFont } from './truetype-subset.js';
import { readSimpleGlyph, thickenGlyph, writeSimpleGlyph } from './truetype-embolden.js';

const UNITS = 2048;
// How far a quadratic curve may leave the cubic one it stands for, in em.
const TOLERANCE = 0.0004;
const MAX_SPLIT = 4;

const between = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** The control and end points of the quadratic curves that stand for one cubic. */
export function quadraticsForCubic(from, one, two, to, depth = 0) {
  // A quadratic curve written as a cubic (PDFium does so with TrueType outlines) gives the same control point from both ends.
  const left = { x: (3 * one.x - from.x) / 2, y: (3 * one.y - from.y) / 2 };
  const right = { x: (3 * two.x - to.x) / 2, y: (3 * two.y - to.y) / 2 };
  // The largest distance between a cubic and the quadratic with the mean control point is √3/18 of the difference.
  if (depth >= MAX_SPLIT || Math.hypot(left.x - right.x, left.y - right.y) * Math.sqrt(3) / 18 <= TOLERANCE) {
    return [{ ...between(left, right, 0.5), on: 0 }, { ...to, on: 1 }];
  }
  const [a, b, c] = [between(from, one, 0.5), between(one, two, 0.5), between(two, to, 0.5)];
  const [ab, bc] = [between(a, b, 0.5), between(b, c, 0.5)];
  const middle = between(ab, bc, 0.5);
  return [...quadraticsForCubic(from, a, ab, middle, depth + 1), ...quadraticsForCubic(middle, bc, c, to, depth + 1)];
}

function glyphFromPath(contours) {
  const ends = [];
  const points = [];
  for (const contour of contours) {
    const grid = [];
    let last = null;
    for (const step of contour) {
      const added = step.type === 'curve' ? quadraticsForCubic(last, step.one, step.two, step.to) : [{ ...step.to, on: 1 }];
      last = step.to;
      for (const point of added) {
        const next = { x: Math.round(point.x * UNITS), y: Math.round(point.y * UNITS), on: point.on };
        const before = grid.at(-1);
        // A step shorter than the grid has no direction and would send its corner anywhere.
        if (before && before.x === next.x && before.y === next.y) { before.on ||= next.on; continue; }
        grid.push(next);
      }
    }
    while (grid.length > 1 && grid[0].x === grid.at(-1).x && grid[0].y === grid.at(-1).y) grid.pop();
    if (grid.length < 3) continue;
    points.push(...grid);
    ends.push(points.length - 1);
  }
  return points.length ? { ends, points } : null;
}

function nameTable(name) {
  const text = name.replace(/[^\x21-\x7e]/gu, '').slice(0, 63);
  const records = [1, 4, 6];
  const bytes = new Uint8Array(6 + records.length * 12 + text.length * 2);
  const view = viewOf(bytes);
  view.setUint16(2, records.length);
  view.setUint16(4, 6 + records.length * 12);
  records.forEach((id, index) => [3, 1, 0x409, id, text.length * 2, 0].forEach((value, field) => view.setUint16(6 + index * 12 + field * 2, value)));
  Array.from(text).forEach((character, index) => view.setUint16(6 + records.length * 12 + index * 2, character.charCodeAt(0)));
  return bytes;
}

/**
 * @param {string} name PostScript name the font gets
 * @param {{ advance: number, contours: object[][] }[]} glyphs in em; glyph 1 is the first (0 stays empty). A contour begins with
 *   { type: 'move', to }, then { type: 'line', to } or { type: 'curve', one, two, to }
 * @param {{ thicken?: number, plain?: object[] }} options `thicken`: added stroke width in em; `plain`: the letters before any style, one for each
 *   of `glyphs`, kept behind them (storedOutlines)
 * @returns {Uint8Array}
 */
export function fontFromOutlines(name, letters, { thicken = 0, plain = [] } = {}) {
  const glyphs = [...letters, ...plain];
  const drawn = [null, ...glyphs.map(({ contours }, index) => {
    const glyph = glyphFromPath(contours);
    return glyph && thicken > 0 && index < letters.length ? thickenGlyph(glyph, thicken * UNITS / 2) : glyph;
  })];
  const advances = [0.5, ...glyphs.map(glyph => glyph.advance)].map(value => Math.max(0, Math.min(65535, Math.round(value * UNITS))));
  const table = (length, write) => { const bytes = new Uint8Array(length); write(viewOf(bytes)); return bytes; };
  const all = drawn.flatMap(glyph => glyph?.points ?? []);
  const reach = (axis, pick) => (all.length ? all.reduce((value, point) => pick(value, point[axis]), all[0][axis]) : 0);
  const box = [reach('x', Math.min), reach('y', Math.min), reach('x', Math.max), reach('y', Math.max)];
  const data = drawn.map(glyph => (glyph ? writeSimpleGlyph(glyph) : new Uint8Array(0)));
  const padded = length => (length + 3) & ~3;
  const glyf = new Uint8Array(Math.max(4, data.reduce((sum, bytes) => sum + padded(bytes.byteLength), 0)));
  let cursor = 0;
  const loca = table((data.length + 1) * 4, view => {
    data.forEach((bytes, id) => { view.setUint32(id * 4, cursor); glyf.set(bytes, cursor); cursor += padded(bytes.byteLength); });
    view.setUint32(data.length * 4, cursor);
  });
  return writeFont(new Map([
    ['head', table(54, view => {
      view.setUint32(0, 0x00010000); view.setUint32(12, 0x5f0f3cf5); view.setUint16(16, 0x000b); view.setUint16(18, UNITS);
      box.forEach((value, index) => view.setInt16(36 + index * 2, value));
      view.setUint16(46, 3); view.setInt16(48, 2); view.setInt16(50, 1);
    })],
    ['hhea', table(36, view => {
      view.setUint32(0, 0x00010000); view.setInt16(4, Math.max(box[3], 0)); view.setInt16(6, Math.min(box[1], 0));
      view.setUint16(10, Math.max(...advances)); view.setInt16(18, 1); view.setUint16(34, drawn.length);
    })],
    ['maxp', table(32, view => {
      view.setUint32(0, 0x00010000); view.setUint16(4, drawn.length);
      view.setUint16(6, Math.max(1, ...drawn.map(glyph => glyph?.points.length ?? 0))); view.setUint16(8, Math.max(1, ...drawn.map(glyph => glyph?.ends.length ?? 0)));
      view.setUint16(14, 1);
    })],
    ['hmtx', table(drawn.length * 4, view => drawn.forEach((glyph, id) => {
      view.setUint16(id * 4, advances[id]);
      view.setInt16(id * 4 + 2, glyph ? Math.min(...glyph.points.map(point => point.x)) : 0);
    }))],
    // How many letters have their plain form behind them (storedOutlines), in a field for printers nobody reads.
    ['post', table(32, view => { view.setUint32(0, 0x00030000); if (plain.length) view.setUint32(12, plain.length); })],
    ['name', nameTable(name)],
    ['glyf', glyf], ['loca', loca],
  ]));
}

/**
 * The plain letters behind the styled ones, by the place of their letter: [{ advance, contours }] in em, null when the font carries
 * none. A font made here has twice as many glyphs as letters then.
 * @param {Uint8Array | null} fontBytes
 */
export function storedOutlines(fontBytes) {
  if (!fontBytes || fontBytes.byteLength < 12) return null;
  const view = viewOf(fontBytes);
  const tables = new Map();
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16;
    const at = view.getUint32(record + 8);
    tables.set(String.fromCharCode(...fontBytes.subarray(record, record + 4)), fontBytes.subarray(at, at + view.getUint32(record + 12)));
  }
  if (!['head', 'loca', 'glyf', 'hmtx', 'maxp', 'post'].every(tag => tables.has(tag))) return null;
  const count = viewOf(tables.get('maxp')).getUint16(4) - 1;
  if (count < 2 || count !== viewOf(tables.get('post')).getUint32(12) * 2) return null;
  const locations = glyphLocations(tables, count + 1);
  const em = value => value / UNITS;
  const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  return Array.from({ length: count / 2 }, (_, index) => {
    const id = 1 + count / 2 + index;
    const advance = em(viewOf(tables.get('hmtx')).getUint16(id * 4));
    if (locations[id + 1] <= locations[id]) return { advance, contours: [] };
    const { ends, points } = readSimpleGlyph(tables.get('glyf').subarray(locations[id], locations[id + 1]));
    return { advance, contours: ends.map((end, at) => {
      const contour = points.slice(at ? ends[at - 1] + 1 : 0, end + 1).map(point => ({ x: em(point.x), y: em(point.y), on: Boolean(point.on) }));
      const begin = Math.max(0, contour.findIndex(point => point.on));
      const ring = [...contour.slice(begin), ...contour.slice(0, begin)];
      const steps = [{ type: 'move', to: { x: ring[0].x, y: ring[0].y } }];
      let last = steps[0].to;
      for (let place = 1; place <= ring.length; place += 1) {
        const point = ring[place % ring.length];
        if (point.on) { if (place < ring.length) steps.push({ type: 'line', to: { x: point.x, y: point.y } }); last = point; continue; }
        const next = ring[(place + 1) % ring.length];
        const to = next.on ? { x: next.x, y: next.y } : middle(point, next);
        // The quadratic curve as the cubic PDFium would give.
        steps.push({ type: 'curve', one: { x: last.x + (point.x - last.x) * 2 / 3, y: last.y + (point.y - last.y) * 2 / 3 },
          two: { x: to.x + (point.x - to.x) * 2 / 3, y: to.y + (point.y - to.y) * 2 / 3 }, to });
        last = to;
        if (next.on) place += 1;
      }
      return steps;
    }) };
  });
}
