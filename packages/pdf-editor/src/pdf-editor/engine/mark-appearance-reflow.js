// The picture another program gave a highlight, underline, strike or wavy line, with one of its lines longer, shorter or
// gone: only what is drawn for that line changes, everything else keeps its look (round ends, colour, blending, waves).
//
// Such pictures are small programs of plain paths, sometimes inside nested Forms. The points of the changed line are
// moved: both ends keep their shape, the middle stretches. An outline around several lines is written as one path of a
// strip per line (one path: no seams where strips meet). Anything not understood for certain gives null; the caller then
// has PDFium draw the mark anew.

import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream } from 'pdf-lib';

import { roundedPdfNumber } from '../model/pdf-number.js';

const MAX_CONTENT = 512 * 1024;
const MAX_DEPTH = 5;
const IDENTITY = [1, 0, 0, 1, 0, 0];

// b after a, as the operator `cm` puts b in front of the matrix a.
const concat = (b, a) => [
  b[0] * a[0] + b[1] * a[2], b[0] * a[1] + b[1] * a[3],
  b[2] * a[0] + b[3] * a[2], b[2] * a[1] + b[3] * a[3],
  b[4] * a[0] + b[5] * a[2] + a[4], b[4] * a[1] + b[5] * a[3] + a[5],
];
const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
// Upright, unturned pictures only.
const upright = m => Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && m[0] > 1e-6 && Math.abs(m[3]) > 1e-6;
const back = (m, [x, y]) => [(x - m[4]) / m[0], (y - m[5]) / m[3]];
const write = value => roundedPdfNumber(value, 5);

const giveUp = why => { throw new Error(`Mark picture: ${why}`); };

const boundsOf = points => {
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
};
const cornersOf = box => [[box.left, box.bottom], [box.right, box.bottom], [box.right, box.top], [box.left, box.top]];

function tokens(content) {
  if (content.length > MAX_CONTENT) giveUp('too long');
  const found = content.replace(/%[^\r\n]*/gu, ' ').match(/\[[^\][()<>]*\]|\/[^\s/[\]()<>{}%]*|[^\s/[\]()<>{}%]+|[[\]()<>{}]/gu) || [];
  if (found.some(token => /^[[\]()<>{}]$/u.test(token))) giveUp('strings or dictionaries');
  return found;
}

// ---- Lines of the mark ----------------------------------------------------------------------------------------------

function rowsOf(quads) {
  const rows = [];
  for (const quad of [...quads].sort((a, b) => b.before.top - a.before.top)) {
    const middle = (quad.before.top + quad.before.bottom) / 2;
    const row = rows.find(item => middle > item.bottom && middle < item.top);
    if (row) {
      row.quads.push(quad);
      row.bottom = Math.min(row.bottom, quad.before.bottom);
      row.top = Math.max(row.top, quad.before.top);
    } else rows.push({ bottom: quad.before.bottom, top: quad.before.top, quads: [quad] });
  }
  for (const row of rows) row.quads.sort((a, b) => a.before.left - b.before.left);
  return rows;
}

const rowHeight = row => row.top - row.bottom;

function rowAt(rows, y) {
  let best = null;
  for (const row of rows) {
    const distance = Math.max(0, row.bottom - y, y - row.top);
    const middle = Math.abs((row.bottom + row.top) / 2 - y);
    if (distance <= rowHeight(row) * 0.35 && (!best || distance < best.distance || (distance === best.distance && middle < best.middle))) {
      best = { row, distance, middle };
    }
  }
  return best?.row || null;
}

// Where a stretch of a row goes: { left, right }, or null when nothing of its text is left.
function movedStretch(row, left, right) {
  const slack = rowHeight(row) * 0.6;
  let under = row.quads.filter(quad => Math.min(quad.before.right, right) - Math.max(quad.before.left, left) > -1e-6);
  if (!under.length) under = row.quads.filter(quad => quad.before.left - slack <= right && quad.before.right + slack >= left);
  if (!under.length) {
    if (row.quads.every(quad => quad.after && quad.after.left === quad.before.left && quad.after.right === quad.before.right)) return { left, right };
    giveUp('drawn beside its lines');
  }
  const kept = under.filter(quad => quad.after);
  if (!kept.length) return null;
  const outerLeft = Math.min(...under.map(quad => quad.before.left));
  const outerRight = Math.max(...under.map(quad => quad.before.right));
  return {
    left: Math.min(...kept.map(quad => quad.after.left)) + left - outerLeft,
    right: Math.max(...kept.map(quad => quad.after.right)) + right - outerRight,
  };
}

// Both ends keep their shape, the middle takes the difference.
function stretch(box, target, height) {
  const width = box.right - box.left;
  const next = target.right - target.left;
  if (!(next > 0)) giveUp('nothing left of a line');
  const end = Math.max(0, Math.min(height * 0.5, width / 4, next / 4));
  return x => {
    if (x <= box.left + end) return x - box.left + target.left;
    if (x >= box.right - end) return x - box.right + target.right;
    return target.left + end + (x - box.left - end) * (next - 2 * end) / (width - 2 * end);
  };
}

// ---- Paths ----------------------------------------------------------------------------------------------------------

const OPERANDS = { m: 2, l: 2, c: 6, v: 4, y: 4, re: 4, h: 0 };

const straight = subpath => subpath.every(({ op, points }, index) => {
  if (op === 'h' || op === 'm') return true;
  if (op !== 'l') return false;
  const before = subpath[index - 1].points.at(-1) || null;
  return before && (Math.abs(before[0] - points[0][0]) < 0.01 || Math.abs(before[1] - points[0][1]) < 0.01);
});

// An outline of upright and level edges as strips: { left, right, bottom, top }.
function strips(subpath) {
  const points = subpath.flatMap(segment => segment.points);
  const edges = points.map((point, index) => [point, points[(index + 1) % points.length]])
    .filter(([a, b]) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) >= 0.01);
  const levels = [...new Set(points.map(point => Math.round(point[1] * 1e4) / 1e4))].sort((a, b) => a - b);
  const found = [];
  for (let index = 0; index + 1 < levels.length; index += 1) {
    const [bottom, top] = [levels[index], levels[index + 1]];
    if (top - bottom < 0.01) continue;
    const middle = (bottom + top) / 2;
    const crossings = edges.filter(([a, b]) => (a[1] < middle) !== (b[1] < middle)).map(([a]) => a[0]).sort((a, b) => a - b);
    if (crossings.length % 2) giveUp('open outline');
    for (let at = 0; at < crossings.length; at += 2) found.push({ left: crossings[at], right: crossings[at + 1], bottom, top });
  }
  return found;
}

function writeSubpath(subpath, matrix) {
  return subpath.map(({ op, points }) => [...points.flatMap(point => back(matrix, point).map(write)), op].join(' '));
}

const box2path = box => [{ op: 'm', points: [[box.left, box.bottom]] }, { op: 'l', points: [[box.right, box.bottom]] },
  { op: 'l', points: [[box.right, box.top]] }, { op: 'l', points: [[box.left, box.top]] }, { op: 'h', points: [] }];

function moveSubpath(subpath, rows, filled) {
  const points = subpath.flatMap(segment => segment.points);
  if (points.length < 2) return [subpath];
  const box = boundsOf(points);
  const row = rowAt(rows, (box.top + box.bottom) / 2);
  const others = rows.filter(item => item !== row && Math.min(item.top, box.top) - Math.max(item.bottom, box.bottom) > rowHeight(item) * 0.4);
  if (row && !others.length && box.top - box.bottom <= rowHeight(row) * 1.6) {
    const target = movedStretch(row, box.left, box.right);
    if (!target) return [];
    if (Math.abs(target.left - box.left) < 1e-6 && Math.abs(target.right - box.right) < 1e-6) return [subpath];
    const move = stretch(box, target, rowHeight(row));
    return [subpath.map(segment => ({ ...segment, points: segment.points.map(([x, y]) => [move(x), y]) }))];
  }
  if (!filled || !straight(subpath)) giveUp('a shape over several lines');
  return strips(subpath).flatMap(strip => {
    const at = rowAt(rows, (strip.top + strip.bottom) / 2);
    // Between two lines: goes with neither, stays.
    const target = at ? movedStretch(at, strip.left, strip.right) : strip;
    return target ? [box2path({ ...strip, left: target.left, right: target.right })] : [];
  });
}

// ---- Programs -------------------------------------------------------------------------------------------------------

const PASS = new Set(['gs', 'w', 'J', 'j', 'M', 'd', 'ri', 'i', 'rg', 'RG', 'k', 'K', 'g', 'G', 'cs', 'CS', 'sc', 'SC', 'scn', 'SCN']);
const FILLS = new Set(['f', 'F', 'f*']);
const PAINTS = new Set([...FILLS, 'S', 's', 'B', 'B*', 'b', 'b*', 'n']);

function program(context, content, resources, base, rows, room, depth) {
  if (depth > MAX_DEPTH) giveUp('nested too deep');
  const out = [];
  const stack = [];
  let matrix = base;
  let operands = [];
  let path = [];
  let clip = '';
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  for (const token of tokens(content)) {
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(token) || token.startsWith('/') || token.startsWith('[')) { operands.push(token); continue; }
    const numbers = operands.map(Number);
    if (token in OPERANDS) {
      if (numbers.length !== OPERANDS[token] || !numbers.every(Number.isFinite)) giveUp('operands');
      if (token === 're') {
        const [x, y, w, h] = numbers;
        path.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map((point, index) =>
          ({ op: index ? 'l' : 'm', points: [apply(matrix, point)] })).concat({ op: 'h', points: [] }));
      } else {
        const points = [];
        for (let index = 0; index < numbers.length; index += 2) points.push(apply(matrix, [numbers[index], numbers[index + 1]]));
        if (token === 'm') path.push([]);
        if (!path.length) giveUp('a path without a start');
        path.at(-1).push({ op: token, points });
      }
    } else if (PAINTS.has(token)) {
      if (clip) {
        const box = boundsOf(path.flatMap(subpath => subpath.flatMap(segment => segment.points)));
        const holds = rows.every(row => box.bottom <= row.bottom + 1 && box.top >= row.top - 1 &&
          row.quads.every(quad => box.left <= quad.before.left + 1 && box.right >= quad.before.right - 1));
        // Only the clip around the whole mark: it gets room for the longer line.
        if (token !== 'n' || path.length !== 1 || !straight(path[0]) || !holds) giveUp('a clip');
        out.push(...writeSubpath(box2path({ left: Math.min(box.left, room.left), right: Math.max(box.right, room.right),
          bottom: Math.min(box.bottom, room.bottom), top: Math.max(box.top, room.top) }), matrix), `${clip} n`);
      } else if (path.length) {
        const moved = path.flatMap(subpath => moveSubpath(subpath, rows, FILLS.has(token)));
        if (moved.length) out.push(...moved.flatMap(subpath => writeSubpath(subpath, matrix)), token);
      }
      path = [];
      clip = '';
    } else if (token === 'W' || token === 'W*') clip = token;
    else if (token === 'q') { stack.push(matrix); out.push('q'); }
    else if (token === 'Q') { if (!stack.length) giveUp('unbalanced'); matrix = stack.pop(); out.push('Q'); }
    else if (token === 'cm') {
      if (numbers.length !== 6 || !numbers.every(Number.isFinite)) giveUp('operands');
      matrix = concat(numbers, matrix);
      if (!upright(matrix)) giveUp('turned');
      out.push(`${operands.join(' ')} cm`);
    } else if (token === 'Do') {
      const key = PDFName.of(String(operands[0] || '').slice(1));
      const form = xobjects?.lookup(key);
      if (!(form instanceof PDFStream)) giveUp('unknown object');
      const name = PDFName.of(`FWLine${context.count += 1}`);
      // Its own copy: another line may be drawn with the same Form.
      xobjects.set(name, context.document.context.register(movedForm(context, form, matrix, rows, room, depth + 1, resources).stream));
      out.push(`${name.toString()} Do`);
    } else if (PASS.has(token)) out.push([...operands, token].join(' '));
    else giveUp(`operator ${token}`);
    operands = [];
  }
  if (stack.length || operands.length || path.length) giveUp('unbalanced');
  return out.join('\n');
}

const numbersOf = array => array?.asArray().map(value => (value instanceof PDFNumber ? value.asNumber() : NaN));

function decoded(stream) {
  const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getUnencodedContents?.();
  if (!bytes || bytes.length > MAX_CONTENT) giveUp('content');
  return Array.from(bytes, byte => String.fromCharCode(byte)).join('');
}

function movedForm(context, form, outer, rows, room, depth, inherited) {
  const { dict } = form;
  if (dict.lookup(PDFName.of('Subtype'))?.toString() !== '/Form') giveUp('an image');
  const own = numbersOf(dict.lookup(PDFName.of('Matrix'))) || IDENTITY;
  const box = numbersOf(dict.lookup(PDFName.of('BBox')));
  if (box?.length !== 4 || own.length !== 6 || ![...box, ...own].every(Number.isFinite)) giveUp('a form without a box');
  const matrix = concat(own, outer);
  if (!upright(matrix)) giveUp('turned');
  // Resources are changed (names of the copies): the copy needs its own.
  const copy = dict.clone(context.document.context);
  const source = dict.lookup(PDFName.of('Resources')) || inherited;
  const resources = source instanceof PDFDict ? source.clone(context.document.context) : context.document.context.obj({});
  const xobjects = resources.lookup(PDFName.of('XObject'));
  if (xobjects instanceof PDFDict) resources.set(PDFName.of('XObject'), xobjects.clone(context.document.context));
  copy.set(PDFName.of('Resources'), resources);
  const content = program(context, decoded(form), resources, matrix, rows, room, depth);
  const page = boundsOf(cornersOf({ left: box[0], bottom: box[1], right: box[2], top: box[3] }).map(point => apply(matrix, point)));
  const next = boundsOf([[Math.min(page.left, room.left), Math.min(page.bottom, room.bottom)],
    [Math.max(page.right, room.right), Math.max(page.top, room.top)]].map(point => back(matrix, point)));
  copy.set(PDFName.of('BBox'), context.document.context.obj([next.left, next.bottom, next.right, next.top]));
  for (const key of ['Filter', 'DecodeParms', 'Length']) copy.delete(PDFName.of(key));
  return { stream: PDFRawStream.of(copy, Uint8Array.from(content, char => char.charCodeAt(0))), content, resources };
}

/**
 * @param {Uint8Array} fragment one-page PDF whose page draws the picture as one Form (EPDFAnnot_ExportAppearanceAsDocument)
 * @param {object} change
 * @param {number[]} change.rectBefore the annotation's /Rect, which the picture's box is fitted to
 * @param {number[]} change.rect its new /Rect
 * @param {{ before: { left: number, right: number, bottom: number, top: number }, after: { left: number, right: number } | null }[]} change.quads
 * @returns {Promise<Uint8Array | null>} a one-page PDF whose page is the new picture, its box the new /Rect
 */
export async function reflowMarkAppearance(fragment, { rectBefore, rect, quads }) {
  try {
    const document = await PDFDocument.load(fragment);
    const page = document.getPage(0);
    const wrapped = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (wrapped?.keys().length !== 1) return null;
    const form = wrapped.lookup(wrapped.keys()[0]);
    if (!(form instanceof PDFStream) || form.dict.has(PDFName.of('Group'))) return null;
    const own = numbersOf(form.dict.lookup(PDFName.of('Matrix'))) || IDENTITY;
    const box = numbersOf(form.dict.lookup(PDFName.of('BBox')));
    if (box?.length !== 4 || own.length !== 6 || ![...box, ...own].every(Number.isFinite) || !upright(own)) return null;
    // PDF 12.5.5: the box, through /Matrix, is fitted to /Rect.
    const drawn = boundsOf(cornersOf({ left: box[0], bottom: box[1], right: box[2], top: box[3] }).map(point => apply(own, point)));
    if (!(drawn.right > drawn.left) || !(drawn.top > drawn.bottom)) return null;
    const [sx, sy] = [(rectBefore[2] - rectBefore[0]) / (drawn.right - drawn.left), (rectBefore[3] - rectBefore[1]) / (drawn.top - drawn.bottom)];
    const fit = [sx, 0, 0, sy, rectBefore[0] - drawn.left * sx, rectBefore[1] - drawn.bottom * sy];
    const matrix = concat(own, fit);
    if (!upright(matrix)) return null;
    const room = { left: Math.min(rect[0], rectBefore[0]), right: Math.max(rect[2], rectBefore[2]),
      bottom: Math.min(rect[1], rectBefore[1]), top: Math.max(rect[3], rectBefore[3]) };
    const { content, resources } = movedForm({ document, count: 0 }, form, fit, rowsOf(quads), room, 0, null);
    page.node.set(PDFName.of('Resources'), resources);
    page.node.set(PDFName.of('MediaBox'), document.context.obj(rect));
    page.node.delete(PDFName.of('CropBox'));
    page.node.set(PDFName.of('Contents'), document.context.register(document.context.stream(
      `q\n${matrix.map(write).join(' ')} cm\n${content}\nQ`)));
    return await document.save({ useObjectStreams: false });
  } catch {
    // Not understood (giveUp) or not readable at all: both are drawn anew.
    return null;
  }
}
