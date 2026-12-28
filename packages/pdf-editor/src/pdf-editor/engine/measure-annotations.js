// PDF measurement annotations and page scales: their appearance, and reading them with pdf-lib (at open).
//
// The worker writes them natively (native-annotation-writes.js, native-page-markup.js; PDF-C1): /Measure, /IT,
// /Vertices and a page's /VP are direct entries of the live document, one small transaction per change, its Undo
// the inverse command. The file stays standard:
//
//   distance  -> /Line     /IT /LineDimension     /L [x1 y1 x2 y2]
//   perimeter -> /PolyLine /IT /PolyLineDimension /Vertices [...]
//   area      -> /Polygon  /IT /PolygonDimension  /Vertices [...]
//
// each with a /Measure dictionary (Subtype /RL, ISO 32000-2 12.10) and an own appearance stream (line, end ticks,
// caption on a light box), so Acrobat, PDF-XChange, PDF.js and PDFium show and read them alike. A calibrated scale
// is stored on the page as a viewport (/VP, 12.10.1), which is also where CAD exports put theirs.

import {
  MEASURE_INTENTS, MEASURE_KINDS, MEASURE_SUBJECTS, MEASURE_SUBTYPES, measureContents, measureDictValues,
  formatMeasure, measureBeyond, measureCaptions, measureValue, polygonCentroid, scaleFromMeasureDict, scaleForPoint,
} from '../model/pdf-measure.js';
import { roundedPdfNumber } from '../model/pdf-number.js';
import { dimensionLayout, dimensionStyle } from '../model/dimension.js';
import { FOREIGN_LOOK_KEYS, foreignMeasurementParts } from './foreign-appearance.js';
import { annotationName, isOwnAnnotationName, isOwnScaleViewportName, scaleViewportName } from '../brand.js';

// Helvetica advance widths (AFM, 1/1000 em) for the characters a caption uses; others count as 556.
const HELVETICA_WIDTHS = (() => {
  const widths = new Map();
  const ascii = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667,
    944, 667, 667, 611, 278, 278, 278, 469, 556, 333,
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500,
    722, 500, 500, 500, 334, 260, 334, 584];
  ascii.forEach((width, index) => widths.set(32 + index, width));
  for (const [char, width] of Object.entries({ '²': 333, '³': 333, '°': 400, '·': 278, 'µ': 556, '×': 584,
    'ä': 556, 'ö': 556, 'ü': 556, 'Ä': 667, 'Ö': 778, 'Ü': 722, 'ß': 611, '€': 556, '–': 556, '—': 1000,
    '‘': 222, '’': 222, '‚': 222, '“': 333, '”': 333, '„': 333, '‹': 333, '›': 333, 'ˆ': 333, '˜': 333, '•': 350, '…': 1000, '™': 1000, '‰': 1000,
    'Š': 667, 'š': 500, 'Ž': 611, 'ž': 500, 'Œ': 1000, 'œ': 944, 'Ÿ': 667 })) {
    widths.set(char.charCodeAt(0), width);
  }
  return widths;
})();
// Windows code page 1252 beyond Latin-1. A name on a stamp can have any of them (Š came out as a question mark).
const WIN_ANSI_EXTRA = new Map(Object.entries({ '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88,
  '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f }).map(([char, code]) => [char.charCodeAt(0), code]));

export function winAnsiCodes(text) {
  return [...String(text)].map(char => {
    const code = char.charCodeAt(0);
    if (WIN_ANSI_EXTRA.has(code)) return WIN_ANSI_EXTRA.get(code);
    if (code >= 32 && code <= 126) return code;
    if (code >= 0xa0 && code <= 0xff) return code;
    return 0x3f;
  });
}

// Times-Roman widths of what a caption holds (AFM); other characters count as 500. Courier: 600 for all.
const TIMES_WIDTHS = { ' ': 250, '.': 250, ',': 250, "'": 180, '-': 333, '(': 333, ')': 333, ':': 278, m: 778, c: 444, k: 500, f: 333, t: 278,
  i: 278, n: 500, '²': 300, '³': 300, '°': 400 };
/** The standard fonts a caption can use: resource name and /BaseFont. */
export const CAPTION_FONTS = Object.freeze({
  helvetica: { key: 'Helv', baseFont: 'Helvetica' }, times: { key: 'TiRo', baseFont: 'Times-Roman' }, courier: { key: 'Cour', baseFont: 'Courier' },
});

/** About the width of a letter Helvetica lacks: its base letter's (ř as r), else a wide guess (Ж, Ω), so a frame holds it. */
function otherWidth(char) {
  const base = HELVETICA_WIDTHS.get(char.normalize('NFD').charCodeAt(0));
  return base ?? (/\p{Script=Greek}|\p{Script=Cyrillic}|\p{Lu}/u.test(char) ? (/\p{Lu}/u.test(char) ? 760 : 620) : /\p{Script=Han}|\p{Emoji_Presentation}/u.test(char) ? 1000 : 556);
}

export function captionWidth(text, fontSize, font = 'helvetica') {
  if (font === 'courier') return [...String(text)].length * 0.6 * fontSize;
  if (font === 'times') return [...String(text)].reduce((sum, char) => sum + (TIMES_WIDTHS[char] ?? 500), 0) * fontSize / 1000;
  return [...String(text)].reduce((sum, char) => sum + (HELVETICA_WIDTHS.get(char.charCodeAt(0)) ?? otherWidth(char)), 0) *
    fontSize / 1000;
}

export const hex = text => `<${winAnsiCodes(text).map(code => code.toString(16).padStart(2, '0')).join('')}>`;
export const n = value => roundedPdfNumber(value, 3);

export function colorComponents(color = '#e03131') {
  const match = /^#?([0-9a-f]{6})/iu.exec(String(color));
  const value = match ? parseInt(match[1], 16) : 0xe03131;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(channel => Math.round(channel / 255 * 1000) / 1000);
}

export function pdfDate(date = new Date()) {
  const pad = (value, length = 2) => String(Math.abs(Math.trunc(value))).padStart(length, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `D:${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}` +
    `${pad(date.getMinutes())}${pad(date.getSeconds())}${sign}${pad(offset / 60)}'${pad(offset % 60)}'`;
}

export function parsePdfDate(text = '') {
  const match = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?/u.exec(String(text));
  if (!match) return '';
  const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', zone, zh = '00', zm = '00'] = match;
  const offset = !zone || zone === 'Z' ? 'Z' : `${zone}${zh}:${zm}`;
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset}`);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/** A white band under a coloured stroke, so the measurement reads on a ground of its own colour (PDF-F45). */
const casing = (strokes, width) => ['q', '1 1 1 RG', `${n(width + 2)} w`, '1 J 1 j', ...strokes, 'Q'];

/**
 * Radians of a page's /Rotate (degrees, clockwise as displayed). A direction at `angle` in user space shows at
 * `angle - pageTurn(rotation)` on screen (both counter-clockwise, y up), so a caption written in user space is
 * turned back by it to read on screen (BW-MEAS-5).
 */
export const pageTurn = rotation => ((((Math.round(Number(rotation) / 90) || 0) % 4) + 4) % 4) * Math.PI / 2;

/** `angle` (radians, user space) as the screen shows it on a page turned by `rotation` degrees, in (-π, π]. */
export function screenAngle(angle, rotation = 0) {
  let turn = (angle - pageTurn(rotation)) % (2 * Math.PI);
  if (turn > Math.PI) turn -= 2 * Math.PI;
  if (turn <= -Math.PI) turn += 2 * Math.PI;
  return turn;
}

/** Whether a line at `angle` (user space) runs right to left on screen, so its caption turns half round to stay upright. */
const readsBackwards = (angle, rotation) => Math.abs(screenAngle(angle, rotation)) > Math.PI / 2 + 1e-6;

/**
 * A caption on a light box, centred at (cx, cy), along `angle` (radians, user space), kept upright on screen: on a
 * page with /Rotate the text is counter-turned in user space, so every viewer (they all draw the appearance in user
 * space and then turn the page) shows it reading left to right, never sideways or upside down (BW-MEAS-5).
 */
export function captionOps(text, cx, cy, angle, fontSize, rgb, rotation = 0, font = 'helvetica') {
  let turn = screenAngle(angle, rotation);
  if (turn > Math.PI / 2 + 1e-6) turn -= Math.PI;
  if (turn < -Math.PI / 2 - 1e-6) turn += Math.PI;
  turn += pageTurn(rotation);
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const width = captionWidth(text, fontSize, font);
  const pad = fontSize * 0.25;
  // Text origin: left end of the baseline, so that the text box is centred at (cx, cy).
  const ox = -width / 2, oy = -fontSize * 0.36;
  return [
    'q', `${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(cx)} ${n(cy)} cm`,
    '/GSbox gs 1 1 1 rg', `${n(ox - pad)} ${n(oy - fontSize * 0.25 - pad / 2)} ${n(width + 2 * pad)} ${n(fontSize * 1.2 + pad)} re f`,
    'Q', 'q', `${rgb.join(' ')} rg`, 'BT', `/${CAPTION_FONTS[font]?.key || 'Helv'} ${n(fontSize)} Tf`,
    `${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(cx + ox * cos - oy * sin)} ${n(cy + ox * sin + oy * cos)} Tm`,
    `${hex(text)} Tj`, 'ET', 'Q',
  ].join('\n');
}

function captionExtent(text, cx, cy, fontSize) {
  // A generous circle around the caption box, whatever its angle.
  const radius = Math.hypot(captionWidth(text, fontSize) / 2 + fontSize * 0.3, fontSize * 0.8);
  return [{ x: cx - radius, y: cy - radius }, { x: cx + radius, y: cy + radius }];
}

/**
 * Appearance of a measurement: { content, rect }, in user space (the form's BBox is the annotation /Rect and its
 * matrix the identity). Points are PDF user space. `rotation` is the page's /Rotate (degrees): lines stay where
 * they are, the caption turns to read on screen (BW-MEAS-5).
 */
export function measurementAppearance(kind, points, caption, style = {}, { rotation = 0 } = {}) {
  const width = Math.max(0.25, Number(style.width) || 1);
  const fontSize = Math.max(4, Number(style.fontSize) || 11);
  const rgb = colorComponents(style.color);
  const ops = [`${rgb.join(' ')} RG`, `${n(width)} w`, '1 J 1 j'];
  const extents = [...points];
  if (kind === 'distance' || kind === 'chain') {
    // The measured points stay, the dimension line runs at its offset with extension lines (model/dimension.js).
    const dimension = dimensionStyle(style);
    const { line, extensions } = dimensionLayout(points, { offset: Number(style.offset) || 0, gap: dimension.gap, overshoot: dimension.overshoot });
    const captions = Array.isArray(caption) ? caption : [caption];
    const [a, b] = [line[0], line[line.length - 1]];
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const ux = Math.cos(angle), uy = Math.sin(angle), nx = -uy, ny = ux;
    const tick = Math.max(4, fontSize * 0.55);
    const strokes = [`${n(a.x)} ${n(a.y)} m ${n(b.x)} ${n(b.y)} l S`];
    const fills = [];
    for (const [from, to] of extensions) {
      strokes.push(`${n(from.x)} ${n(from.y)} m ${n(to.x)} ${n(to.y)} l S`);
      extents.push(from, to);
    }
    line.forEach((end, index) => {
      extents.push(end);
      const bar = (dx, dy) => {
        strokes.push(`${n(end.x - dx)} ${n(end.y - dy)} m ${n(end.x + dx)} ${n(end.y + dy)} l S`);
        extents.push({ x: end.x - dx, y: end.y - dy }, { x: end.x + dx, y: end.y + dy });
      };
      if (dimension.ends === 'bar') bar(nx * tick, ny * tick);
      else if (dimension.ends === 'slash') bar((ux + nx) * tick * 0.7, (uy + ny) * tick * 0.7);
      else if (dimension.ends === 'dot') {
        // A round cap on a zero-length line is a filled circle.
        fills.push(`q 1 J ${n(Math.max(3, width * 3))} w ${n(end.x)} ${n(end.y)} m ${n(end.x)} ${n(end.y)} l S Q`);
        extents.push({ x: end.x - width * 1.5 - 2, y: end.y - width * 1.5 - 2 }, { x: end.x + width * 1.5 + 2, y: end.y + width * 1.5 + 2 });
      } else if (dimension.ends === 'arrow') {
        const size = tick * 1.5 + width;
        for (const side of [index > 0 ? -1 : 0, index < line.length - 1 ? 1 : 0].filter(Boolean)) {
          const bx = end.x + ux * side * size, by = end.y + uy * side * size, half = size * 0.3;
          fills.push(`${n(end.x)} ${n(end.y)} m ${n(bx + nx * half)} ${n(by + ny * half)} l ${n(bx - nx * half)} ${n(by - ny * half)} l h f`);
          extents.push({ x: bx + nx * half, y: by + ny * half }, { x: bx - nx * half, y: by - ny * half });
        }
      }
    });
    ops.push(...casing(strokes, width), ...strokes);
    if (fills.length) ops.push('q', `${rgb.join(' ')} rg`, ...fills, 'Q');
    // Caption above the line as seen on screen (on the side the normal points to after keeping the text upright).
    const upright = readsBackwards(angle, rotation) ? -1 : 1;
    const side = dimension.textPosition === 'inline' ? 0 : dimension.textPosition === 'below' ? -1 : 1;
    const offset = (fontSize * 0.9 + width) * side;
    captions.forEach((text, index) => {
      const [from, to] = captions.length > 1 ? [line[index], line[index + 1]] : [a, b];
      const cx = (from.x + to.x) / 2 + nx * offset * upright;
      const cy = (from.y + to.y) / 2 + ny * offset * upright;
      ops.push(captionOps(text, cx, cy, angle, fontSize, rgb, rotation, dimension.font));
      extents.push(...captionExtent(text, cx, cy, fontSize));
    });
  } else {
    const path = points.map((point, index) => `${n(point.x)} ${n(point.y)} ${index ? 'l' : 'm'}`).join(' ');
    if (kind === 'area') {
      ops.push('q', `/GSfill gs ${rgb.join(' ')} rg`, `${path} h f`, 'Q', ...casing([`${path} h S`], width), `${path} h S`);
      const centre = polygonCentroid(points);
      // Horizontal on screen: along the page's turn in user space.
      ops.push(captionOps(caption, centre.x, centre.y, pageTurn(rotation), fontSize, rgb, rotation, dimensionStyle(style).font));
      extents.push(...captionExtent(caption, centre.x, centre.y, fontSize));
    } else {
      ops.push(...casing([`${path} S`], width), `${path} S`);
      // Caption along the longest segment.
      let best = 0, bestLength = -1;
      for (let index = 1; index < points.length; index += 1) {
        const length = Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
        if (length > bestLength) { best = index; bestLength = length; }
      }
      const a = points[Math.max(0, best - 1)], b = points[best] || a;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const upright = readsBackwards(angle, rotation) ? -1 : 1;
      const offset = fontSize * 0.9 + width;
      const cx = (a.x + b.x) / 2 - Math.sin(angle) * offset * upright;
      const cy = (a.y + b.y) / 2 + Math.cos(angle) * offset * upright;
      ops.push(captionOps(caption, cx, cy, angle, fontSize, rgb, rotation, dimensionStyle(style).font));
      extents.push(...captionExtent(caption, cx, cy, fontSize));
    }
  }
  const margin = width + 1;
  const xs = extents.map(point => point.x), ys = extents.map(point => point.y);
  const rect = [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin]
    .map(value => Math.round(value * 1000) / 1000);
  return { content: ops.join('\n'), rect };
}

// ---------------------------------------------------------------------------------------------------------------
// Reading

/** PDF object -> plain JSON values (names and strings become strings), depth-limited. */
export function plainPdfValue(PDFLib, context, value, depth = 0) {
  if (depth > 6 || value == null) return undefined;
  const object = value instanceof PDFLib.PDFRef ? context.lookup(value) : value;
  if (object instanceof PDFLib.PDFNumber) return object.asNumber();
  if (object instanceof PDFLib.PDFName) return object.decodeText();
  if (object instanceof PDFLib.PDFString || object instanceof PDFLib.PDFHexString) return object.decodeText();
  if (object instanceof PDFLib.PDFBool) return object.asBoolean();
  if (object instanceof PDFLib.PDFArray) return object.asArray().map(item => plainPdfValue(PDFLib, context, item, depth + 1));
  if (object instanceof PDFLib.PDFDict && !(object instanceof PDFLib.PDFStream)) {
    const out = {};
    for (const [key, item] of object.entries()) {
      if (key.decodeText() === 'Parent' || key.decodeText() === 'P') continue;
      out[key.decodeText()] = plainPdfValue(PDFLib, context, item, depth + 1);
    }
    return out;
  }
  return undefined;
}

export function text(PDFLib, dict, key) {
  const value = dict.lookup(PDFLib.PDFName.of(key));
  return value instanceof PDFLib.PDFString || value instanceof PDFLib.PDFHexString ? value.decodeText() : '';
}

export function name(PDFLib, dict, key) {
  const value = dict.lookup(PDFLib.PDFName.of(key));
  return value instanceof PDFLib.PDFName ? value.decodeText() : '';
}

export function numbers(PDFLib, dict, key) {
  const value = dict.lookup(PDFLib.PDFName.of(key));
  if (!(value instanceof PDFLib.PDFArray)) return null;
  const out = value.asArray().map(item => {
    const resolved = dict.context.lookup(item);
    return resolved instanceof PDFLib.PDFNumber ? resolved.asNumber() : Number.NaN;
  });
  return out.every(Number.isFinite) ? out : null;
}

export function pageAnnots(PDFLib, page) {
  const annots = page.node.lookup(PDFLib.PDFName.of('Annots'));
  return annots instanceof PDFLib.PDFArray ? annots : null;
}

export function readPageViewports(PDFLib, page) {
  const vp = page.node.lookup(PDFLib.PDFName.of('VP'));
  if (!(vp instanceof PDFLib.PDFArray)) return [];
  const context = page.node.context;
  return vp.asArray().map((item, index) => {
    const dict = context.lookup(item);
    if (!(dict instanceof PDFLib.PDFDict)) return null;
    const bbox = numbers(PDFLib, dict, 'BBox');
    const measureValues = plainPdfValue(PDFLib, context, dict.get(PDFLib.PDFName.of('Measure')));
    const subtype = measureValues?.Subtype || '';
    let scale = null;
    try { scale = scaleFromMeasureDict(measureValues); } catch { scale = null; }
    return bbox ? {
      index, bbox, name: text(PDFLib, dict, 'Name'), scale,
      ...(subtype && subtype !== 'RL' ? { unsupported: subtype } : {}),
      ...(measureBeyond(measureValues) ? { beyond: measureBeyond(measureValues) } : {}),
      ...(isOwnScaleViewportName(text(PDFLib, dict, 'Name')) ? { own: true } : {}),
    } : null;
  }).filter(Boolean);
}

/** The private entry with what the standard entries of a dimension cannot say (font, line ends, chain): JSON. */
export const DIMENSION_RECORD_KEY = 'FWDimension';

/** { chain, dimension } of a measurement from its private record (JSON text), or from /LL of another program's. */
export function readDimensionRecord(json, { leader = 0, extension = null, gap = null } = {}) {
  let record = null;
  try { record = json ? JSON.parse(json) : null; } catch { record = null; }
  if (!record || typeof record !== 'object') record = null;
  const offset = Number(record?.offset ?? -leader) || 0;
  return { chain: record?.chain === true,
    dimension: { ...dimensionStyle({ gap: gap ?? undefined, overshoot: extension ?? undefined, ...record }), offset } };
}

function measurementKind(subtype, intent, hasMeasure) {
  if (subtype === 'Line' && (intent === 'LineDimension' || hasMeasure)) return 'distance';
  if (subtype === 'PolyLine' && (intent === 'PolyLineDimension' || hasMeasure)) return 'perimeter';
  if (subtype === 'Polygon' && (intent === 'PolygonDimension' || hasMeasure)) return 'area';
  return '';
}

/** The entries of another program's shape that say how it looks and measures, as plain values (foreign-appearance.js). */
export const foreignEntries = (PDFLib, dict) => ({ ...Object.fromEntries(FOREIGN_LOOK_KEYS.map(key =>
  [key, plainPdfValue(PDFLib, dict.context, dict.get(PDFLib.PDFName.of(key)))])), recorded: Boolean(text(PDFLib, dict, DIMENSION_RECORD_KEY)) });

/** One measurement annotation as plain data, or null when `dict` is no measurement. */
export function readMeasurementAnnotation(PDFLib, context, dict, { pageIndex, annotationIndex, ref, viewports = [] }) {
  if (!(dict instanceof PDFLib.PDFDict)) return null;
  const subtype = name(PDFLib, dict, 'Subtype');
  const intent = name(PDFLib, dict, 'IT');
  const measureRaw = dict.get(PDFLib.PDFName.of('Measure'));
  let kind = measurementKind(subtype, intent, Boolean(measureRaw));
  if (!kind) return null;
  const number = key => { const value = dict.lookup(PDFLib.PDFName.of(key)); return value instanceof PDFLib.PDFNumber ? value.asNumber() : null; };
  const { chain, dimension } = readDimensionRecord(text(PDFLib, dict, DIMENSION_RECORD_KEY), { leader: number('LL') || 0, extension: number('LLE'), gap: number('LLO') });
  if (kind === 'perimeter' && chain) kind = 'chain';
  if (isOwnAnnotationName(text(PDFLib, dict, 'NM'), 'measure') && !text(PDFLib, dict, DIMENSION_RECORD_KEY)) {
    dimension.fontSize = drawnCaption(PDFLib, dict)?.fontSize || dimension.fontSize;
  }
  let points = [];
  if (kind === 'distance') {
    const line = numbers(PDFLib, dict, 'L');
    if (line?.length === 4) points = [{ x: line[0], y: line[1] }, { x: line[2], y: line[3] }];
  } else {
    const vertices = numbers(PDFLib, dict, 'Vertices') || [];
    for (let index = 0; index + 1 < vertices.length; index += 2) points.push({ x: vertices[index], y: vertices[index + 1] });
  }
  if (points.length < 2) return null;
  let scale = null;
  try { scale = scaleFromMeasureDict(plainPdfValue(PDFLib, context, measureRaw)); } catch { scale = null; }
  if (!scale) scale = scaleForPoint(viewports, points[0]);
  const measured = measureValue(kind, points, scale);
  const color = numbers(PDFLib, dict, 'C');
  const border = dict.lookup(PDFLib.PDFName.of('BS'));
  const borderWidth = border instanceof PDFLib.PDFDict ? context.lookup(border.get(PDFLib.PDFName.of('W'))) : null;
  const nm = text(PDFLib, dict, 'NM');
  return {
    kind,
    pageIndex,
    annotationIndex,
    objectNumber: ref ? ref.objectNumber : null,
    generation: ref ? ref.generationNumber : null,
    name: nm,
    own: isOwnAnnotationName(nm, 'measure'),
    points,
    ...(isOwnAnnotationName(nm, 'measure') ? { dimension } : foreignMeasurementParts({ entries: foreignEntries(PDFLib, dict),
      dimension, viewports, point: points[0], rect: numbers(PDFLib, dict, 'Rect') })),
    scale,
    value: measured.value,
    unitLabel: measured.unitLabel,
    ...(kind === 'area' ? { perimeter: measured.perimeter } : {}),
    contents: text(PDFLib, dict, 'Contents'),
    author: text(PDFLib, dict, 'T'),
    modified: parsePdfDate(text(PDFLib, dict, 'M') || text(PDFLib, dict, 'CreationDate')),
    color: color?.length === 3 ? `#${color.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255)
      .toString(16).padStart(2, '0')).join('')}` : '#e03131',
    width: borderWidth instanceof PDFLib.PDFNumber ? borderWidth.asNumber() : 1,
  };
}

/** Viewports and measurements of every page: { pages: [{ pageIndex, viewports, items }] }. */
export function readMeasureDataFromDocument(PDFLib, document) {
  const pages = document.getPages().map((page, pageIndex) => {
    const viewports = readPageViewports(PDFLib, page);
    const annots = pageAnnots(PDFLib, page);
    const items = [];
    if (annots) {
      annots.asArray().forEach((item, annotationIndex) => {
        const ref = item instanceof PDFLib.PDFRef ? item : null;
        const dict = document.context.lookup(item);
        const measurement = readMeasurementAnnotation(PDFLib, document.context, dict,
          { pageIndex, annotationIndex, ref, viewports });
        if (measurement) items.push(measurement);
      });
    }
    return { pageIndex, viewports, items };
  });
  return { pages };
}

export async function readMeasureData(PDFLib, bytes) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  return readMeasureDataFromDocument(PDFLib, document);
}

const WIN_ANSI_CHARS = new Map([...WIN_ANSI_EXTRA].map(([char, code]) => [code, String.fromCharCode(char)]));

/** The content of an appearance stream as Latin-1 text, null when it cannot be decoded. */
function contentText(PDFLib, stream) {
  let bytes;
  try {
    bytes = stream instanceof PDFLib.PDFRawStream ? PDFLib.decodePDFRawStream(stream).decode() : stream.getUnencodedContents();
  } catch {
    return null;
  }
  let content = '';
  for (const byte of bytes) content += String.fromCharCode(byte);
  return content;
}

/** Caption text, font size and resources of an own appearance (captionOps), or null when it cannot be read. */
function drawnCaption(PDFLib, dict) {
  const entry = (from, key) => (from instanceof PDFLib.PDFDict ? from.lookup(PDFLib.PDFName.of(key)) : undefined);
  let normal = entry(entry(dict, 'AP'), 'N');
  if (!(normal instanceof PDFLib.PDFStream)) return null;
  let content = contentText(PDFLib, normal);
  // PDFium saves the appearance one level down: the outer one only draws it ("q /EPDFWRAP Do Q").
  const inner = /^\s*q\s+\/(\w+)\s+Do\s+Q\s*$/u.exec(content || '');
  if (inner) {
    normal = entry(entry(entry(normal.dict, 'Resources'), 'XObject'), inner[1]);
    if (!(normal instanceof PDFLib.PDFStream)) return null;
    content = contentText(PDFLib, normal);
  }
  if (content == null) return null;
  const size = /\/(?:Helv|TiRo|Cour) (\d+(?:\.\d+)?) Tf/u.exec(content);
  const shown = /<((?:[0-9a-fA-F]{2})*)> Tj/u.exec(content);
  if (!size || !shown) return null;
  const caption = (shown[1].match(/../gu) || []).map(pair => {
    const code = parseInt(pair, 16);
    return WIN_ANSI_CHARS.get(code) ?? String.fromCharCode(code);
  }).join('');
  return { caption, fontSize: Number(size[1]), resources: normal.dict.get(PDFLib.PDFName.of('Resources')) };
}

/**
 * BW-MEAS-5 without a native session: redraws, in a pdf-lib document, the appearance of the own measurements of
 * `page` for the page turn `rotation` (degrees, the /Rotate the page will be shown with), so their captions read on
 * screen. The caption text and size are the ones drawn before; lines, /Measure, the value and every other entry
 * stay. Foreign measurements keep the appearance their program wrote. Returns how many were redrawn.
 */
export function turnOwnMeasurementCaptions(PDFLib, document, page, rotation, { locale } = {}) {
  const annots = pageAnnots(PDFLib, page);
  if (!annots) return 0;
  const { context } = document;
  const viewports = readPageViewports(PDFLib, page);
  let redrawn = 0;
  annots.asArray().forEach((entry, annotationIndex) => {
    const dict = context.lookup(entry);
    const item = readMeasurementAnnotation(PDFLib, context, dict, { pageIndex: 0, annotationIndex, ref: null, viewports });
    if (!item?.own || !item.scale) return;
    const drawn = drawnCaption(PDFLib, dict);
    const caption = item.kind === 'chain' ? measureCaptions('chain', item.points, item.scale, locale)
      : drawn?.caption ?? formatMeasure(item.kind, item.points, item.scale, locale);
    const appearance = measurementAppearance(item.kind, item.points, caption,
      { ...item.dimension, color: item.color, width: item.width, fontSize: drawn?.fontSize ?? item.dimension.fontSize }, { rotation });
    const resources = drawn?.resources ?? context.obj({
      Font: { Helv: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } },
      ExtGState: { GSbox: { Type: 'ExtGState', ca: 0.92 }, GSfill: { Type: 'ExtGState', ca: 0.14 } },
    });
    const stream = context.flateStream(appearance.content, {
      Type: 'XObject', Subtype: 'Form', BBox: appearance.rect, Resources: resources,
    });
    dict.set(PDFLib.PDFName.of('AP'), context.obj({ N: context.register(stream) }));
    dict.set(PDFLib.PDFName.of('Rect'), context.obj(appearance.rect));
    redrawn += 1;
  });
  return redrawn;
}

/**
 * Cheap test before a full parse: does the raw file name /Measure, /VP, a polygon or a stamp? Compressed object streams hide names, so
 * with `objectStreams` a file that has any (/ObjStm) counts as a maybe too.
 */
export function bytesMayHaveMeasurements(bytes, { objectStreams = false } = {}) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  // /Poly and /Stamp: polygons, polylines and stamps (engine/markup-annotations.js) are read at the same time.
  const needles = ['/Measure', '/VP', '/Poly', '/Stamp', ...(objectStreams ? ['/ObjStm'] : [])].map(word => [...word].map(char => char.charCodeAt(0)));
  for (let index = 0; index < view.length; index += 1) {
    if (view[index] !== 0x2f) continue;
    for (const needle of needles) {
      let match = true;
      for (let offset = 1; offset < needle.length; offset += 1) {
        if (view[index + offset] !== needle[offset]) { match = false; break; }
      }
      if (match) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Writing: native annotation.set payloads (native-annotation-writes.js, PDF-C1). These helpers are shared.

export function cleanPoints(points) {
  const clean = (points || []).map(point => ({ x: Number(point.x), y: Number(point.y) }))
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))
    .map(point => ({ x: Math.round(point.x * 1000) / 1000, y: Math.round(point.y * 1000) / 1000 }));
  return clean;
}

export function randomId() {
  const values = new Uint8Array(8);
  (globalThis.crypto || { getRandomValues: array => array.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(values);
  return Array.from(values, value => value.toString(16).padStart(2, '0')).join('');
}
