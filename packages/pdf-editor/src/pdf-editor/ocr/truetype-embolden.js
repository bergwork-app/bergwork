// The letters of a TrueType font made to fit beside those of another one: heavier or lighter (emboldenTrueType), narrower
// or wider (stretchTrueType).
//
// Heavier letters: every contour moves outwards by half the added stroke width. A face between two
// weights (a semibold heading completed from Regular and Bold) gets letters of the right weight this way. Drawing an
// outline around the text instead is no way out: viewers draw a line thinner than a pixel as a whole one, so small text
// turns bold on the screen.
import { glyphLocations, readTables, viewOf, writeFont } from './truetype-subset.js';

const ON_CURVE = 0x01;
const REPEAT = 0x08;

export function readSimpleGlyph(data) {
  const view = viewOf(data);
  const contourCount = view.getInt16(0);
  const ends = Array.from({ length: contourCount }, (_, index) => view.getUint16(10 + index * 2));
  const count = contourCount ? ends.at(-1) + 1 : 0;
  let offset = 10 + contourCount * 2;
  offset += 2 + view.getUint16(offset);
  const flags = [];
  while (flags.length < count) {
    const flag = data[offset];
    offset += 1;
    flags.push(flag);
    if (flag & REPEAT) {
      for (let repeat = data[offset]; repeat > 0; repeat -= 1) flags.push(flag);
      offset += 1;
    }
  }
  const axis = (short, same) => {
    let value = 0;
    return flags.map(flag => {
      if (flag & short) {
        value += (flag & same ? 1 : -1) * data[offset];
        offset += 1;
      } else if (!(flag & same)) {
        value += view.getInt16(offset);
        offset += 2;
      }
      return value;
    });
  };
  const x = axis(0x02, 0x10);
  const y = axis(0x04, 0x20);
  return { ends, points: flags.map((flag, index) => ({ x: x[index], y: y[index], on: flag & ON_CURVE })) };
}

export function writeSimpleGlyph({ ends, points }) {
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const bytes = new Uint8Array(10 + ends.length * 2 + 2 + points.length * 5);
  const view = viewOf(bytes);
  view.setInt16(0, ends.length);
  [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((value, index) => view.setInt16(2 + index * 2, value));
  let offset = 10;
  for (const end of ends) { view.setUint16(offset, end); offset += 2; }
  offset += 2; // no instructions: they were made for the lighter outline
  for (const point of points) { bytes[offset] = point.on; offset += 1; }
  for (const axis of [xs, ys]) {
    let last = 0;
    for (const value of axis) { view.setInt16(offset, value - last); offset += 2; last = value; }
  }
  return bytes;
}

export function thickenGlyph({ ends, points }, half) {
  const contours = ends.map((end, index) => points.slice(index ? ends[index - 1] + 1 : 0, end + 1));
  const area = contours.reduce((sum, contour) => sum + contour.reduce((part, point, index) => {
    const next = contour[(index + 1) % contour.length];
    return part + point.x * next.y - next.x * point.y;
  }, 0), 0);
  // Outer contours run clockwise in TrueType: outside is to the left. A font drawn the other way round is mirrored.
  const side = area <= 0 ? half : -half;
  const unit = (from, to) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return length ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : null;
  };
  return { ends, points: contours.flatMap(contour => contour.map((point, index) => {
    let before = null;
    let after = null;
    for (let step = 1; step < contour.length && !before; step += 1) before = unit(contour[(index - step + contour.length) % contour.length], point);
    for (let step = 1; step < contour.length && !after; step += 1) after = unit(point, contour[(index + step) % contour.length]);
    if (!before || !after) return point;
    // The corner of the two moved edges; a sharp tip is cut at twice the distance.
    const stretch = Math.min(2, 1 / Math.max(0.01, 1 + before.x * after.x + before.y * after.y));
    return { on: point.on, x: Math.round(point.x - side * (before.y + after.y) * stretch), y: Math.round(point.y + side * (before.x + after.x) * stretch) };
  })) };
}

// Thinner strokes make a letter lower as well; it gets the height it had, so it still stands on the baseline and reaches its line.
// A dot is all stroke: it stays smaller.
function thinGlyph(glyph, half) {
  const thin = thickenGlyph(glyph, half);
  const span = points => [Math.min(...points.map(point => point.y)), Math.max(...points.map(point => point.y))];
  const [low, high] = span(glyph.points);
  const [from, to] = span(thin.points);
  if (high - low < -half * 12 || to <= from) return thin;
  return { ends: thin.ends, points: thin.points.map(point => ({ ...point, y: Math.round(low + (point.y - from) * (high - low) / (to - from)) })) };
}

/**
 * @param {Uint8Array} fontBytes a TrueType (glyf) font, best a subset: every glyph is rewritten
 * @param {number} em added stroke width in em, negative for thinner strokes; accented letters follow through their components
 * @returns {Uint8Array}
 */
export function emboldenTrueType(fontBytes, em) {
  const tables = readTables(fontBytes);
  const half = em * viewOf(tables.get('head')).getUint16(18) / 2;
  if (!(Math.abs(half) >= 0.5)) return fontBytes;
  const numGlyphs = viewOf(tables.get('maxp')).getUint16(4);
  const locations = glyphLocations(tables, numGlyphs);
  const glyphs = Array.from({ length: numGlyphs }, (_, id) => {
    const data = tables.get('glyf').subarray(locations[id], Math.max(locations[id], locations[id + 1]));
    return data.byteLength >= 10 && viewOf(data).getInt16(0) > 0 ? writeSimpleGlyph(half > 0 ? thickenGlyph(readSimpleGlyph(data), half) : thinGlyph(readSimpleGlyph(data), half)) : data;
  });
  return withGlyphs(tables, glyphs);
}

// The font with other outlines, one entry per glyph.
function withGlyphs(tables, glyphs) {
  const numGlyphs = glyphs.length;
  const padded = length => (length + 3) & ~3;
  const glyf = new Uint8Array(glyphs.reduce((sum, data) => sum + padded(data.byteLength), 0));
  const loca = new Uint8Array((numGlyphs + 1) * 4);
  let cursor = 0;
  glyphs.forEach((data, id) => {
    viewOf(loca).setUint32(id * 4, cursor);
    glyf.set(data, cursor);
    cursor += padded(data.byteLength);
  });
  viewOf(loca).setUint32(numGlyphs * 4, cursor);
  const head = new Uint8Array(tables.get('head'));
  viewOf(head).setUint32(8, 0);
  viewOf(head).setInt16(50, 1);
  return writeFont(new Map([...tables, ['glyf', glyf], ['loca', loca], ['head', head]]));
}

// An accented letter is made of others: only the places of its parts change, the parts are stretched themselves.
function stretchComposite(data, factor) {
  const bytes = new Uint8Array(data);
  const view = viewOf(bytes);
  for (const at of [2, 6]) view.setInt16(at, Math.round(view.getInt16(at) * factor));
  for (let offset = 10; ;) {
    const flags = view.getUint16(offset);
    offset += 4;
    const words = flags & 0x01;
    if (flags & 0x02) {
      if (words) view.setInt16(offset, Math.round(view.getInt16(offset) * factor));
      else view.setInt8(offset, Math.max(-128, Math.min(127, Math.round(view.getInt8(offset) * factor))));
    }
    offset += words ? 4 : 2;
    offset += flags & 0x08 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0;
    if (!(flags & 0x20)) return bytes;
  }
}

/**
 * @param {Uint8Array} fontBytes a TrueType (glyf) font, best a subset: every glyph is rewritten
 * @param {number} factor width of the letters and of the room they take, 1 for no change; the height stays
 * @returns {Uint8Array}
 */
export function stretchTrueType(fontBytes, factor) {
  if (!(factor > 0) || Math.abs(factor - 1) < 0.005) return fontBytes;
  const tables = readTables(fontBytes);
  const numGlyphs = viewOf(tables.get('maxp')).getUint16(4);
  const locations = glyphLocations(tables, numGlyphs);
  const glyphs = Array.from({ length: numGlyphs }, (_, id) => {
    const data = tables.get('glyf').subarray(locations[id], Math.max(locations[id], locations[id + 1]));
    if (data.byteLength < 10) return data;
    if (viewOf(data).getInt16(0) < 0) return stretchComposite(data, factor);
    const { ends, points } = readSimpleGlyph(data);
    return points.length ? writeSimpleGlyph({ ends, points: points.map(point => ({ ...point, x: Math.round(point.x * factor) })) }) : data;
  });
  const hmtx = new Uint8Array(tables.get('hmtx'));
  const metrics = viewOf(tables.get('hhea')).getUint16(34);
  for (let id = 0; id < metrics; id += 1) {
    viewOf(hmtx).setUint16(id * 4, Math.round(viewOf(hmtx).getUint16(id * 4) * factor));
    viewOf(hmtx).setInt16(id * 4 + 2, Math.round(viewOf(hmtx).getInt16(id * 4 + 2) * factor));
  }
  for (let offset = metrics * 4; offset + 2 <= hmtx.byteLength; offset += 2) viewOf(hmtx).setInt16(offset, Math.round(viewOf(hmtx).getInt16(offset) * factor));
  return withGlyphs(new Map([...tables, ['hmtx', hmtx]]), glyphs);
}
