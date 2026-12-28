// Judges a text edit by what a person sees, without asking the editor: Poppler gives the words of the original, MuPDF
// the glyphs of the saved file (position, advance, font, size, colour, glyph id), and pictures of the line before and
// after are compared. Used by test/e2e/pdf-real-text-edit.spec.ts. No dependencies besides poppler and mupdf-tools.
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { inflateSync } from 'node:zlib';

const execFile = promisify(execFileCallback);
const run = async (command, args, options = {}) =>
  (await execFile(command, args, { maxBuffer: 2 ** 28, timeout: 60_000, ...options })).stdout;

/** Fixed limits. Not loosened to make a run green. */
export const LIMITS = Object.freeze({
  restPixels: 20,        // pixels outside the line that may differ (device pixels, delta over 40 of 255)
  sameInk: 0.15,         // unchanged glyphs that must not move: share of their ink that differs
  redrawnInk: 0.35,      // the same in a line that became a frame: its letters come from the twin of the font, every edge a little different
  shiftedInk: 0.35,      // unchanged glyphs that moved along: the same after shifting (sub-pixel antialiasing)
  spacingEm: 0.05,       // unchanged glyphs keep their distances
  overlapEm: 0.06,       // glyphs may not come closer than the original's closest pair, less this
  gapMin: 0.5, gapMax: 2, // a word gap in relation to the line's median word gap
  strokeMin: 0.8, strokeMax: 1.25, // stroke thickness of new glyphs in relation to the line's
  restyled: 0.08,        // a word made bold (or no longer bold): its stroke against what it was
  pitch: 0.12,           // a new line stands as far below as the lines around it stand apart
  style: 0.5,            // new letters against the same letters of the original: share of the ink that differs
  width: 0.15,           // and their advance
  size: 0.03,            // font size of unchanged glyphs
  height: 0.08,          // visible height of new letters against the same (or equally high) letters of the line
  columnGap: 0.75,       // a gap this wide (em) holds a column: what follows may stay, positioned-run-layout.js
  gapInk: 0.06,          // ink in a word gap, share of the gap's area (an italic letter may lean into it)
  previewInk: 0.35,      // picture while typing against the committed line
  reopenInk: 0.1,        // reopened file against the committed line
});

// ---- Pictures: { w, h, g } with luma bytes ---------------------------------------------------------------------------
export function decodePng(bytes) {
  let offset = 8; let w = 0; let h = 0; let channels = 4; const parts = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset); const type = bytes.toString('latin1', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[data[9]];
      if (data[8] !== 8 || !channels || data[12]) throw new Error('unsupported PNG');
    } else if (type === 'IDAT') parts.push(data);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts)); const stride = w * channels;
  const row = new Uint8Array(stride); const above = new Uint8Array(stride); const g = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const start = y * (stride + 1); const filter = raw[start];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0; const up = row[x];
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const corner = x >= channels ? above[x - channels] : 0;
        const p = left + up - corner; const a = Math.abs(p - left); const b = Math.abs(p - up); const c = Math.abs(p - corner);
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      above[x] = up;
      row[x] = raw[start + 1 + x] + predicted;
    }
    for (let x = 0; x < w; x += 1) {
      const o = x * channels;
      g[y * w + x] = channels < 3 ? row[o] : (row[o] * 77 + row[o + 1] * 150 + row[o + 2] * 29) >> 8;
    }
  }
  return { w, h, g };
}

function decodePgm(bytes) {
  const header = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(bytes.toString('latin1', 0, 40));
  return { w: Number(header[1]), h: Number(header[2]), g: new Uint8Array(bytes.subarray(header[0].length)) };
}

/** A page of a PDF drawn by Poppler, `scale` pixels per point. */
export async function popplerPage(file, page, scale, { annotations = true } = {}) {
  const bytes = await run('pdftoppm', ['-gray', ...(annotations ? [] : ['-hide-annotations']), '-cropbox', '-r', String(72 * scale), '-f', String(page), '-l', String(page),
    '-singlefile', file], { encoding: 'buffer' });
  return { ...decodePgm(bytes), scale, ox: 0, oy: 0 };
}

/**
 * Number of pixels that differ outside a horizontal band (y0..y1 in points), and outside `box`, text that made room.
 * @param {any} a @param {any} b @param {number} y0 @param {number} y1 @param {{ x0: number, x1: number, y0: number, y1: number } | null} [box]
 */
export function differingOutside(a, b, y0, y1, box = null) {
  if (a.w !== b.w || a.h !== b.h) return a.w * a.h;
  const top = (y0 - a.oy) * a.scale; const bottom = (y1 - a.oy) * a.scale;
  const inBox = (x, y) => !!box && y >= (box.y0 - a.oy) * a.scale && y <= (box.y1 - a.oy) * a.scale && x >= (box.x0 - a.ox) * a.scale && x <= (box.x1 - a.ox) * a.scale;
  let count = 0;
  for (let y = 0; y < a.h; y += 1) {
    if (y >= top && y <= bottom) continue;
    for (let x = 0; x < a.w; x += 1) if (Math.abs(a.g[y * a.w + x] - b.g[y * a.w + x]) > 40 && !inBox(x, y)) count += 1;
  }
  return count;
}

/**
 * The same for two Poppler pictures: a rewritten page rounds its coordinates, which moves edges by a fraction of a
 * pixel. A pixel counts when nothing within one pixel of it in the other picture is as light or as dark.
 */
export function differingOutsideRounded(a, b, y0, y1) {
  if (a.w !== b.w || a.h !== b.h) return a.w * a.h;
  const top = (y0 - a.oy) * a.scale; const bottom = (y1 - a.oy) * a.scale;
  const matches = (one, two, x, y) => {
    let low = 255; let high = 0;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const value = two.g[Math.min(two.h - 1, Math.max(0, y + dy)) * two.w + Math.min(two.w - 1, Math.max(0, x + dx))];
      low = Math.min(low, value); high = Math.max(high, value);
    }
    return one.g[y * one.w + x] >= low - 40 && one.g[y * one.w + x] <= high + 40;
  };
  let count = 0;
  for (let y = 0; y < a.h; y += 1) {
    if (y >= top && y <= bottom) continue;
    for (let x = 0; x < a.w; x += 1) {
      const index = y * a.w + x;
      if (Math.abs(a.g[index] - b.g[index]) > 40 && !(matches(a, b, x, y) && matches(b, a, x, y))) count += 1;
    }
  }
  return count;
}

// Ink of a rectangle (points), 0..1 against the most common luma of the band, slightly blurred sideways.
function ink(image, x0, x1, y0, y1) {
  const s = image.scale;
  const left = Math.round((x0 - image.ox) * s); const top = Math.round((y0 - image.oy) * s);
  const w = Math.max(1, Math.round((x1 - x0) * s)); const h = Math.max(1, Math.round((y1 - y0) * s));
  // The ground is that of the text (white on a black bar, a highlight), not of the whole page width.
  const bins = new Uint32Array(256); const reach = Math.round(h * 1.5);
  for (let y = Math.max(0, top); y < Math.min(image.h, top + h); y += 1) {
    for (let x = Math.max(0, left - reach); x < Math.min(image.w, left + w + reach); x += 1) bins[image.g[y * image.w + x]] += 1;
  }
  let ground = 255; for (let i = 0; i < 256; i += 1) if (bins[i] > bins[ground]) ground = i;
  const at = (x, y) => (x < 0 || y < 0 || x >= image.w || y >= image.h ? 0 : Math.abs(image.g[y * image.w + x] - ground) / 255);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    out[y * w + x] = (at(left + x - 1, top + y) + at(left + x, top + y) * 2 + at(left + x + 1, top + y)) / 4;
  }
  return { w, h, v: out };
}

/** Share of the ink of `a` in [x0,x1] that is not found in `b` moved by dx points (best of a few pixels around). */
export function inkDifference(a, b, { x0, x1, y0, y1, dx = 0, slack = 1 }) {
  const first = ink(a, x0, x1, y0, y1);
  let total = 0; for (const value of first.v) total += value;
  if (total < 3) return null;
  let best = Infinity;
  for (let step = -slack; step <= slack; step += 1) {
    const second = ink(b, x0 + dx + step / b.scale, x1 + dx + step / b.scale, y0, y1);
    let sum = 0;
    for (let y = 0; y < Math.min(first.h, second.h); y += 1) for (let x = 0; x < Math.min(first.w, second.w); x += 1) {
      sum += Math.abs(first.v[y * first.w + x] - second.v[y * second.w + x]);
    }
    best = Math.min(best, sum / total);
  }
  return best;
}

/** Mean stroke thickness in points: twice the ink area over the length of its outline. */
function stroke(image, x0, x1, y0, y1) {
  const { w, h, v } = ink(image, x0, x1, y0, y1);
  let peak = 0; for (const value of v) peak = Math.max(peak, value);
  if (peak < 0.1) return null;
  let area = 0; let edge = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const value = v[y * w + x] / peak; area += value;
    if (x + 1 < w) edge += Math.abs(value - v[y * w + x + 1] / peak);
    if (y + 1 < h) edge += Math.abs(value - v[(y + 1) * w + x] / peak);
  }
  return edge ? 2 * area / edge / image.scale : null;
}

// How far a glyph's ink reaches above the baseline, points.
function inkHeight(image, item, y0, baseline) {
  const { w, h, v } = ink(image, item.x, item.x + item.adv * item.em, y0, baseline);
  let peak = 0; for (const value of v) peak = Math.max(peak, value);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (v[y * w + x] > peak * 0.5) return (h - y) / image.scale;
  return null;
}

const inkShare = (image, x0, x1, y0, y1) => {
  const { v } = ink(image, x0, x1, y0, y1);
  let count = 0; for (const value of v) if (value > 0.25) count += 1;
  return count / v.length;
};

// ---- Words (Poppler) and glyphs (MuPDF) ------------------------------------------------------------------------------
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/giu, (all, name) => (name[0] === '#'
  ? String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))) : entities[name] ?? all));
/** Compatibility forms (ligatures), kinds of hyphen and runs of white space do not count as differences. */
export const normal = text => text.normalize('NFKC').replace(/[\u00ad\u2010\u2011]/gu, '-').replace(/\s+/gu, ' ').trim();
export const letters = text => normal(text).replace(/\s/gu, '');

export async function popplerWords(file, page) {
  const html = await run('pdftotext', ['-bbox', '-cropbox', '-f', String(page), '-l', String(page), file, '-']);
  const size = /<page width="([\d.]+)" height="([\d.]+)"/.exec(html);
  const words = [...html.matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([^<]*)</gu)]
    .map(match => ({ x0: Number(match[1]), y0: Number(match[2]), x1: Number(match[3]), y1: Number(match[4]), text: decode(match[5]) }));
  return { width: Number(size?.[1]), height: Number(size?.[2]), words };
}

/** The text of a page as a person copies it. The word boxes above end at every change of font. */
export const popplerText = async (file, page) => normal(await run('pdftotext', ['-cropbox', '-f', String(page), '-l', String(page), file, '-']));

export async function mupdfGlyphs(file, page) {
  const xml = await run('mutool', ['draw', '-b', 'CropBox', '-F', 'trace', file, String(page)]).catch(() =>
    run('mutool', ['draw', '-F', 'trace', file, String(page)]));
  const glyphs = [];
  let matrix = [1, 0, 0, 1, 0, 0]; let color = ''; let visible = true; let font = ''; let trm = [1, 0, 0, 1]; let stroked = false; const filled = new Set();
  for (const line of xml.split('\n')) {
    const tag = /^\s*<(\w+)/u.exec(line)?.[1];
    if (!tag) continue;
    const attribute = name => new RegExp(` ${name}="([^"]*)"`, 'u').exec(line)?.[1];
    if (/_text$/u.test(tag)) {
      matrix = (attribute('transform') || '1 0 0 1 0 0').split(' ').map(Number);
      color = attribute('color') || ''; visible = tag !== 'ignore_text'; stroked = tag === 'stroke_text';
    } else if (tag === 'span') {
      font = attribute('font') || ''; trm = attribute('trm').split(' ').map(Number);
    } else if (tag === 'g') {
      const x = Number(attribute('x')); const y = Number(attribute('y'));
      const [a, b, c, d, e, f] = matrix;
      const unit = { x: trm[0] * a + trm[1] * c, y: trm[0] * b + trm[1] * d };
      // Filled and outlined text is reported twice.
      const at = { x: x * a + y * c + e, y: x * b + y * d + f }; const gid = attribute('glyph') || '';
      if (tag === 'g' && stroked && filled.has(`${gid}|${at.x.toFixed(2)}|${at.y.toFixed(2)}`)) continue;
      if (!stroked) filled.add(`${gid}|${at.x.toFixed(2)}|${at.y.toFixed(2)}`);
      glyphs.push({ text: decode(attribute('unicode') || ''), gid: attribute('glyph') || '', font: font.replace(/^[A-Z]{6}\+/u, ''),
        x: x * a + y * c + e, y: x * b + y * d + f, em: Math.hypot(unit.x, unit.y), level: Math.abs(unit.y) < 0.01 * Math.abs(unit.x) && unit.x > 0,
        size: Math.hypot(trm[2] * a + trm[3] * c, trm[2] * b + trm[3] * d), adv: Number(attribute('adv')) || 0, color, visible });
    }
  }
  return glyphs;
}

/** The visible glyphs on one baseline, left to right, without spaces; ligatures count as one glyph of several letters. */
export function glyphLine(glyphs, { baseline, em, x0 = -Infinity, x1 = Infinity }) {
  return glyphs.filter(item => item.visible && item.level && Math.abs(item.y - baseline) < em * 0.12 && letters(item.text) &&
    item.x > x0 - em * 0.3 && item.x < x1).sort((a, b) => a.x - b.x);
}
// Gray, RGB and CMYK values of the same colour are the same colour.
function rgb(color) {
  const v = color.split(' ').map(Number);
  return v.length === 1 ? [v[0], v[0], v[0]] : v.length === 4 ? [0, 1, 2].map(i => (1 - v[i]) * (1 - v[3])) : v;
}
const sameColor = (a, b) => { const second = rgb(b); return rgb(a).every((value, index) => Math.abs(value - second[index]) < 0.02); };
/** The glyphs of a word. Tight lines overlap in height: those on the baseline nearest to the word's own count. */
export function wordGlyphs(glyphs, word) {
  const inside = glyphs.filter(item => item.visible && item.level && item.x > word.x0 - 1 && item.x < word.x1 &&
    item.y > word.y0 && item.y < word.y1 + 1 && letters(item.text));
  if (!inside.length) return [];
  const expected = word.y0 + (word.y1 - word.y0) * 0.78;
  const baseline = inside.reduce((best, item) => (Math.abs(item.y - expected) < Math.abs(best - expected) ? item.y : best), inside[0].y);
  return inside.filter(item => Math.abs(item.y - baseline) < item.em * 0.12);
}
const isNotdef = glyph => glyph.gid === '0' || glyph.gid === '.notdef';
const gapAfter = (line, index) => (line[index + 1].x - line[index].x - line[index].adv * line[index].em) / line[index].em;
const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
const round = value => (Number.isFinite(value) ? Math.round(value * 1000) / 1000 : value);

/** Letter index after which a space follows. */
function spacesOf(text) {
  const out = new Set(); let count = 0;
  for (const char of normal(text)) { if (char === ' ') out.add(count); else count += 1; }
  return out;
}
/** For every glyph the number of letters up to and including it. */
function lettersUpTo(line) { let count = 0; return line.map(item => (count += [...letters(item.text)].length)); }

/**
 * @param {object} input
 *   oldText, newText   the visible text of the line, before and expected after
 *   oldLine            glyphs of the original line (glyphLine)
 *   newGlyphs          all glyphs of the saved page
 *   edit               { from, oldTo, newTo } letter range that was replaced, in letters without spaces; several for more edits
 *   before, after      pictures of the page in the editor
 *   popplerBefore, popplerAfter
 *   box                { y0, y1 } vertical extent of the line, points
 *   redrawn            the line became a text frame (a style on a word, Enter)
 *   restyled           the letters of the edit stay and get another style: `wort_anders`, their stroke against what it was
 */
export function judgeLine({ oldText, newText, oldLine, newGlyphs, edits, before, after, popplerBefore, popplerAfter, box, restyled = false, redrawn = restyled }) {
  const checks = {}; const add = (name, ok, value) => { checks[name] = { ok, wert: round(value) }; };
  const baseline = oldLine[0].y; const em = median(oldLine.map(item => item.em)); const size = median(oldLine.map(item => item.size));
  const oldEnd = oldLine.at(-1).x + oldLine.at(-1).adv * oldLine.at(-1).em;
  // Everything the edit may have pushed right, up to what was already there on the same baseline.
  const all = glyphLine(newGlyphs, { baseline, em, x0: oldLine[0].x });
  const wanted = letters(newText); let count = 0;
  const line = all.filter(item => { if (count >= wanted.length) return false; count += [...letters(item.text)].length; return true; });
  const got = line.map(item => letters(item.text)).join('');
  add('text_gespeichert', got === wanted, got === wanted ? undefined : got.length - wanted.length);
  add('kaestchen', !line.some(isNotdef) || oldLine.some(isNotdef), line.filter(isNotdef).length);
  if (got !== wanted) return { checks, line, info: {} };

  const newSpaces = spacesOf(newText); const oldSpaces = spacesOf(oldText);
  const upTo = lettersUpTo(line); const oldUpTo = lettersUpTo(oldLine);
  const oldGaps = oldLine.slice(0, -1).map((_, index) => ({ gap: gapAfter(oldLine, index), space: oldSpaces.has(oldUpTo[index]) }));
  const wordGap = median(oldGaps.filter(item => item.space).map(item => item.gap)) ?? 0.25;
  // One wide gap (a number and its heading, a tab) is no measure for a word space.
  const wordSpace = Math.min(wordGap, 0.35);
  const tightest = Math.min(0, ...oldGaps.map(item => item.gap));
  const touched = position => edits.some(edit => position >= edit.newFrom && position <= edit.newTo);
  // Deleting a word leaves the spaces on both sides.
  const deleted = edits.every(edit => edit.newTo === edit.newFrom && edit.oldTo > edit.oldFrom);
  let lost = 0; let odd = 0; let extra = 0; let overlap = 0; let inkInGap = 0;
  for (let index = 0; index < line.length - 1; index += 1) {
    const gap = gapAfter(line, index);
    if (gap < tightest - LIMITS.overlapEm) overlap = Math.min(overlap, gap - tightest);
    if (newSpaces.has(upTo[index])) {
      const relative = gap / wordSpace;
      // A line whose gaps vary (justified, tabs) is judged at the edit only; the rest is covered by abstaende.
      if (relative < LIMITS.gapMin) { if (touched(upTo[index]) || gap < 0.08) lost += 1; } else if (gap / wordGap > LIMITS.gapMax && relative > LIMITS.gapMax && touched(upTo[index]) && !deleted) odd += 1;
      const from = line[index].x + line[index].adv * line[index].em; const to = line[index + 1].x;
      const pad = (to - from) * 0.25;
      if (touched(upTo[index]) && to - from > 1) inkInGap = Math.max(inkInGap, inkShare(after, from + pad, to - pad, baseline - size * 0.65, baseline));
    } else if (touched(upTo[index]) && gap > Math.max(0.12, wordGap * 0.6)) extra += 1;
  }
  add('leerzeichen_fehlt', lost === 0, lost);
  add('luecke_zu_gross', odd + extra === 0, odd + extra);
  add('ueberlappung', overlap === 0, overlap);
  add('tinte_in_luecke', inkInGap <= LIMITS.gapInk, inkInGap);

  // Unchanged glyphs: letters before, between and behind the edits keep font and distances.
  const segments = []; let oldFrom = 0; let newFrom = 0;
  for (const edit of [...edits, null]) {
    const oldTo = edit ? edit.oldFrom : letters(oldText).length;
    const oldPart = oldLine.filter((_, index) => oldUpTo[index] > oldFrom && oldUpTo[index] <= oldTo);
    const newPart = line.filter((_, index) => upTo[index] > newFrom && upTo[index] <= newFrom + oldTo - oldFrom);
    if (oldPart.length && oldPart.length === newPart.length) segments.push({ oldPart, newPart });
    else if (oldPart.length) segments.push({ oldPart, newPart: null });
    if (edit) { oldFrom = edit.oldTo; newFrom = edit.newTo; }
  }
  // Behind an edit the line moves along, but a column behind the first wide gap (the dots and the page number of a table
  // of contents) may stay where it was, as a whole. When the text grows into it, it gives way by just that much.
  const parts = []; let columns = 0; let held = 0;
  for (const [position, { oldPart, newPart }] of segments.entries()) {
    const at = newPart && (position > 0 || edits[0].oldFrom === 0) ? oldPart.findIndex((_, index) => index > 0 && gapAfter(oldPart, index - 1) >= LIMITS.columnGap) : -1;
    const moved = index => newPart[index].x - oldPart[index].x;
    if (at > 0 && Math.abs(moved(at) - moved(0)) > 0.02) {
      const [first, second] = [moved(0), moved(at)]; const left = gapAfter(newPart, at - 1);
      const givesWay = first > held && second > held && second < first && left >= 0.15 && left <= 0.35;
      if (Math.abs(second - held) <= 0.02 || givesWay) {
        parts.push({ oldPart: oldPart.slice(0, at), newPart: newPart.slice(0, at) }, { oldPart: oldPart.slice(at), newPart: newPart.slice(at) });
        columns += 1; held = second;
        continue;
      }
    }
    parts.push({ oldPart, newPart });
  }
  const judged = keptGlyphs(parts);
  // How many verdicts hang on the column alone is counted (`nur_durch_spalte`).
  const whole = columns ? keptGlyphs(segments) : null;
  const { spacing, still, shifted, popplerWorst, otherFont, resized } = judged;
  function keptGlyphs(list) {
    let spacing = 0; let still = 0; let shifted = 0; let popplerWorst = 0; let otherFont = 0; let resized = 0;
    for (const { oldPart, newPart } of list) {
      if (!newPart) { otherFont += oldPart.length; continue; }
      const dx = newPart[0].x - oldPart[0].x;
      for (let index = 0; index < oldPart.length; index += 1) {
        spacing = Math.max(spacing, Math.abs(newPart[index].x - oldPart[index].x - dx) / em);
        if (newPart[index].font !== oldPart[index].font) otherFont += 1;
        resized = Math.max(resized, Math.abs(newPart[index].size / oldPart[index].size - 1));
      }
      const last = oldPart.at(-1);
      const range = { x0: oldPart[0].x, x1: Math.min(last.x + last.adv * last.em, oldEnd), y0: box.y0, y1: box.y1, dx, slack: 2 };
      // What runs past the page edge cannot be seen.
      if (range.x1 + dx > after.ox + after.w / after.scale) continue;
      const own = inkDifference(before, after, range);
      if (Math.abs(dx) > 0.02) shifted = Math.max(shifted, own ?? 0); else still = Math.max(still, own ?? 0);
      popplerWorst = Math.max(popplerWorst, inkDifference(popplerBefore, popplerAfter, range) ?? 0);
    }
    return { spacing, still, shifted, popplerWorst, otherFont, resized };
  }
  add('abstaende', spacing <= LIMITS.spacingEm, spacing);
  add('rest_der_zeile', still <= (redrawn ? LIMITS.redrawnInk : LIMITS.sameInk) && shifted <= LIMITS.shiftedInk, Math.max(still, shifted));
  add('poppler_zeile', popplerWorst <= LIMITS.shiftedInk, popplerWorst);
  // Font names are recorded, not judged: the full face of the same font looks the same. The pictures decide.
  const info = { zeichen_andere_schrift: otherFont };
  if (columns) {
    info.spalte_bleibt = columns;
    info.nur_durch_spalte = whole.spacing > LIMITS.spacingEm || whole.still > LIMITS.sameInk || whole.shifted > LIMITS.shiftedInk || whole.popplerWorst > LIMITS.shiftedInk;
  }

  // New glyphs: size, colour, font, thickness.
  const fresh = line.filter((_, index) => edits.some(edit => upTo[index] > edit.newFrom && upTo[index] <= edit.newTo));
  if (fresh.length) {
    const near = oldLine.filter((_, index) => edits.some(edit => oldUpTo[index] > edit.oldFrom - 2 && oldUpTo[index] <= edit.oldTo + 2));
    const reference = near.length ? near : oldLine;
    // A completing font is scaled on purpose so that its letters look as high as the line's: what is seen counts.
    const classOf = text => (/^[acemnorsuvwxz]$/u.test(text) ? 'x' : /^[A-ZÄÖÜ]$/u.test(text) ? 'H' : text);
    const height = (image, item) => inkHeight(image, item, baseline - item.size * (classOf(item.text) === 'x' ? 0.75 : 1.1), baseline);
    const pairs = fresh.flatMap(item => {
      if (/[ÄÖÜ]/u.test(item.text)) return [];
      const alike = oldLine.filter(other => Math.abs(other.size / reference[0].size - 1) < 0.03);
      const old = alike.find(other => other.text === item.text) || alike.find(other => classOf(other.text) === classOf(item.text) && !/[ÄÖÜ]/u.test(other.text));
      const was = old && height(before, old); const now = old && height(after, item);
      return was && now ? [now / was - 1] : [];
    });
    // The next letter may lean into the space of one (a b beside an e): it then looks higher, never lower. So the heights are
    // compared a second way, the lowest of each kind before and after. A letter of the wrong height is wrong both ways, a
    // neighbour deceives only one.
    const lowest = (image, items) => Math.min(...items.map(item => height(image, item)).filter(value => value > 0));
    const known = oldLine.filter(other => Math.abs(other.size / reference[0].size - 1) < 0.03 && !/[ÄÖÜ]/u.test(other.text));
    const kindOf = item => (known.some(other => other.text === item.text) ? item.text : classOf(item.text));
    const plain = fresh.filter(item => !/[ÄÖÜ]/u.test(item.text));
    const others = plain.flatMap(item => {
      const same = known.filter(other => other.text === kindOf(item));
      const was = lowest(before, same.length ? same : known.filter(other => classOf(other.text) === kindOf(item)));
      const now = lowest(after, plain.filter(other => kindOf(other) === kindOf(item)));
      return Number.isFinite(was) && Number.isFinite(now) ? [now / was - 1] : [];
    });
    if (pairs.length) { const off = Math.min(Math.abs(median(pairs)), others.length ? Math.abs(median(others)) : Infinity); add('hoehe_neue_zeichen', off <= LIMITS.height || off * size * 0.45 <= 1.05 / after.scale, off); }
    add('farbe', fresh.every(item => reference.some(old => sameColor(old.color, item.color))), undefined);
    const foreign = fresh.filter(item => !reference.some(old => old.font === item.font)).length;
    info.neue_zeichen_andere_schrift = foreign;
    const from = fresh[0].x; const to = fresh.at(-1).x + fresh.at(-1).adv * fresh.at(-1).em;
    if (fresh.length >= 3 && edits.length === 1 && to < after.ox + after.w / after.scale) {
      const old = oldLine.filter((_, index) => oldUpTo[index] > edits[0].oldFrom && oldUpTo[index] <= edits[0].oldTo);
      const was = restyled ? stroke(before, old[0].x, old.at(-1).x + old.at(-1).adv * old.at(-1).em, box.y0, box.y1) : stroke(before, oldLine[0].x, oldEnd, box.y0, box.y1);
      const now = stroke(after, from, to, box.y0, box.y1);
      if (was && now && restyled) add('wort_anders', Math.abs(now / was - 1) >= LIMITS.restyled, now / was);
      else if (was && now) add('strichstaerke', now / was >= LIMITS.strokeMin && now / was <= LIMITS.strokeMax, now / was);
    }
  }
  add('groesse', resized <= LIMITS.size, resized);
  return { checks, line, info };
}

/** How far the lines around `line` stand apart: to the nearest baseline below it, else above, in the same column. Null: it stands alone. */
export function linePitch(glyphs, line) {
  const [baseline, em, x0] = [line[0].y, line[0].em, line[0].x]; const x1 = line.at(-1).x + line.at(-1).adv * line.at(-1).em;
  const others = glyphs.filter(item => item.visible && item.level && letters(item.text) && item.x < x1 && item.x + item.adv * item.em > x0 && Math.abs(item.size / line[0].size - 1) < 0.1);
  const away = others.map(item => item.y - baseline).filter(value => Math.abs(value) > em * 0.8 && Math.abs(value) < em * 2.2);
  const below = away.filter(value => value > 0); const above = away.filter(value => value < 0);
  return below.length ? Math.min(...below) : above.length ? -Math.max(...above) : null;
}

/** Glyphs of the page that are no longer where they were, `line` (its whole baseline) left out. */
export const lostGlyphs = (before, after, line) => {
  const stands = standing(after);
  return before.filter(item => otherLine(item, line) && !stands(item)).length;
};
const otherLine = (item, line) => item.visible && letters(item.text) && Math.abs(item.y - line[0].y) > line[0].em * 0.12;
/** Whether a glyph stands in `glyphs` where it was, or `down` points lower. */
function standing(glyphs) {
  const at = new Map();
  for (const item of glyphs) if (item.visible) { const key = `${letters(item.text)}|${Math.round(item.y)}`; at.set(key, [...(at.get(key) || []), item]); }
  return (item, down = 0) => [-1, 0, 1].some(step => (at.get(`${letters(item.text)}|${Math.round(item.y + down) + step}`) || [])
    .some(other => Math.abs(other.x - item.x) < 0.1 && Math.abs(other.y - item.y - down) < 0.1));
}

/**
 * The text right below `line` made room for a line typed with Enter, `added`. Allowed is exactly this: whole rows below it go down, all by
 * the same way, the height of the new line, as they are, up to the first gap that takes it. `lost`: glyphs that did anything else.
 * `box`: where the page may have changed for it, null when nothing moved.
 */
export function judgeRoomBelow({ oldLine, added, originalGlyphs, newGlyphs }) {
  const others = originalGlyphs.filter(item => otherLine(item, oldLine)); const stands = standing(newGlyphs);
  const gone = others.filter(item => !stands(item)); const { y: baseline, em } = oldLine[0];
  const none = { lost: gone.length, moved: 0, box: null };
  if (!gone.length || !added) return none;
  const first = gone.reduce((a, b) => b.y < a.y ? b : a);
  // How far: as the first moved glyph shows it, and that has to be the new line's own height.
  const pitch = added[0].y - baseline;
  const downs = newGlyphs.filter(item => item.visible && letters(item.text) === letters(first.text) && Math.abs(item.x - first.x) < 0.1).map(item => item.y - first.y);
  // Whole rows: a letter whose like has moved into its place seems to stand still, its row tells.
  const rows = [...new Set(gone.map(item => Math.round(item.y * 10) / 10))].sort((a, b) => a - b);
  // Turned text (the stamp in the margin of an arXiv paper) belongs to no row and stays.
  const inMoved = item => item.level && rows.some(row => Math.abs(row - item.y) < 0.15); const going = others.filter(inMoved);
  const down = downs.filter(value => value > 0 && Math.abs(value / pitch - 1) <= LIMITS.pitch).sort((a, b) => Math.abs(a - pitch) - Math.abs(b - pitch))
    .find(value => gone.every(item => item.level) && going.every(item => item.y > baseline && stands(item, value)));
  if (!down) return none;
  // Nothing beyond a gap that takes the line, and nothing onto text that stayed.
  let before = baseline; let wrong = 0;
  for (const row of rows) { if (row - before > down + em * 1.3) wrong += gone.filter(item => item.y >= row - 0.1).length; before = row; }
  const width = item => item.adv * item.em; const kept = others.filter(item => !inMoved(item));
  wrong += going.filter(item => kept.some(other => Math.abs(other.y - item.y - down) < em * 0.6 && other.x < item.x + width(item) - 0.5 && other.x + width(other) > item.x + 0.5)).length;
  if (wrong) return { ...none, lost: wrong };
  return { lost: 0, moved: going.length, rows: rows.length, down, box: { x0: Math.min(...going.map(item => item.x)) - em, x1: Math.max(...going.map(item => item.x + width(item))) + em,
    y0: baseline, y1: rows.at(-1) + down + em * 0.5 } };
}

/**
 * The whole line after two changes to it: smaller and moved, or recoloured and smaller. It is there once, on one baseline, every letter
 * smaller by the same share, the distances with them, where it was put and in the colour it was given. `moved`: in points, y down.
 */
export function judgeWholeLine({ oldText, oldLine, originalGlyphs, newGlyphs, moved = { x: 0, y: 0 }, color = '' }) {
  const checks = {}; const add = (name, ok, value) => { checks[name] = { ok, wert: round(value) }; };
  const seen = item => item.visible && letters(item.text);
  const near = (a, b, by) => Math.abs(a.x - b.x) < by && Math.abs(a.y - b.y) < by;
  // What is not another letter of the page, where it always was, belongs to the line.
  const rest = originalGlyphs.filter(item => seen(item) && !oldLine.some(own => own.text === item.text && near(own, item, 0.01)));
  const line = newGlyphs.filter(seen).filter(item => {
    const at = rest.findIndex(other => letters(other.text) === letters(item.text) && near(other, item, 0.1));
    if (at >= 0) rest.splice(at, 1);
    return at < 0;
  }).sort((a, b) => a.x - b.x);
  const got = line.map(item => letters(item.text)).join(''); const wanted = letters(oldText);
  add('text_gespeichert', got === wanted, got === wanted ? undefined : got.length - wanted.length);
  add('kaestchen', !line.some(isNotdef) || oldLine.some(isNotdef), line.filter(isNotdef).length);
  if (got !== wanted || line.length !== oldLine.length) return { checks, line: null };
  const em = oldLine[0].em; const shares = line.map((item, index) => item.size / oldLine[index].size); const share = median(shares);
  add('kleiner', share < 0.995 && share > 0.5, share);
  add('groesse', shares.every(value => Math.abs(value / share - 1) <= LIMITS.size), Math.max(...shares.map(value => Math.abs(value / share - 1))));
  add('grundlinie', line.every(item => Math.abs(item.y - line[0].y) < em * 0.12), Math.max(...line.map(item => Math.abs(item.y - line[0].y))) / em);
  const spacing = Math.max(...line.map((item, index) => Math.abs((item.x - line[0].x) / share - (oldLine[index].x - oldLine[0].x)) / em));
  add('abstaende', spacing <= LIMITS.spacingEm, spacing);
  // The page may hold the line to a guide close by.
  const off = Math.max(Math.abs(line[0].x - oldLine[0].x - moved.x), Math.abs(line[0].y - oldLine[0].y - moved.y));
  add('ort', off <= em * 0.35 + (moved.x || moved.y ? 5 : 0), off / em);
  add('farbe', line.every((item, index) => sameColor(color || oldLine[index].color, item.color)), undefined);
  return { checks, line };
}

/** A line typed with Enter below `oldLine`: there, on one baseline, as far below as its neighbours, at the same left edge, its letters and words apart. */
export function judgeNewLine({ text, oldText, oldLine, originalGlyphs, newGlyphs }) {
  const checks = {}; const add = (name, ok, value) => { checks[name] = { ok, wert: round(value) }; };
  const { y: baseline, em, x: left, size } = oldLine[0]; const wanted = letters(text);
  // A new letter can lie on the same letter of the next line: each original one accounts for one of the two.
  const old = originalGlyphs.filter(item => item.visible && letters(item.text) && item.y > baseline && item.y < baseline + em * 4);
  const fresh = newGlyphs.filter(item => item.visible && item.level && letters(item.text) && item.y > baseline + em * 0.4 && item.y < baseline + em * 3.5).filter(item => {
    const at = old.findIndex(other => letters(other.text) === letters(item.text) && Math.abs(other.x - item.x) < 0.1 && Math.abs(other.y - item.y) < 0.1);
    if (at >= 0) old.splice(at, 1);
    return at < 0;
  });
  const rows = [];
  for (const item of [...fresh].sort((a, b) => a.y - b.y)) { const row = rows.find(other => Math.abs(other[0].y - item.y) < em * 0.12); if (row) row.push(item); else rows.push([item]); }
  const line = rows.map(row => row.sort((a, b) => a.x - b.x)).find(row => row.map(item => letters(item.text)).join('') === wanted);
  add('neue_zeile_da', !!line, rows.length);
  if (!line) return { checks, line: null };
  const pitch = linePitch(originalGlyphs, oldLine); const down = line[0].y - baseline;
  add('neue_zeile_abstand', pitch ? Math.abs(down / pitch - 1) <= LIMITS.pitch : down >= em * 0.95 && down <= em * 1.6, down / (pitch || em));
  add('neue_zeile_anfang', Math.abs(line[0].x - left) <= em * 0.15, (line[0].x - left) / em);
  add('neue_zeile_groesse', line.every(item => Math.abs(item.size / size - 1) <= LIMITS.size), line[0].size / size);
  const spaces = spacesOf(text); const upTo = lettersUpTo(line); const oldSpaces = spacesOf(oldText); const oldUpTo = lettersUpTo(oldLine);
  const usual = median(oldLine.slice(0, -1).map((_, index) => index).filter(index => oldSpaces.has(oldUpTo[index])).map(index => gapAfter(oldLine, index))) ?? 0.25;
  const tightest = Math.min(0, ...oldLine.slice(0, -1).map((_, index) => gapAfter(oldLine, index)));
  let wrong = 0;
  for (let index = 0; index < line.length - 1; index += 1) {
    const gap = gapAfter(line, index);
    // A word gap: that of the line, or a usual one (the gaps of a justified line are stretched).
    if (spaces.has(upTo[index]) ? gap < 0.12 || gap > Math.max(0.45, usual * 1.2) : gap < tightest - LIMITS.overlapEm || gap > 0.12) wrong += 1;
  }
  add('neue_zeile_luecken', wrong === 0, wrong);
  return { checks, line };
}

// One letter drawn large by Poppler, cut to its box: { w, h, v } with ink 0..1.
async function letterPicture(file, page, glyph) {
  const scale = Math.max(6, 72 / glyph.size); const left = glyph.x - glyph.size * 0.05; const top = glyph.y - glyph.size * 0.85;
  const w = Math.ceil((glyph.adv * glyph.em + glyph.size * 0.1) * scale); const h = Math.ceil(glyph.size * 1.15 * scale);
  const bytes = await run('pdftoppm', ['-gray', '-cropbox', '-hide-annotations', '-r', String(72 * scale), '-f', String(page), '-l', String(page), '-singlefile',
    '-x', String(Math.max(0, Math.round(left * scale))), '-y', String(Math.max(0, Math.round(top * scale))), '-W', String(w), '-H', String(h), file], { encoding: 'buffer' });
  const image = decodePgm(bytes); const bins = new Uint32Array(256);
  for (const value of image.g) bins[value] += 1;
  const ground = bins.indexOf(Math.max(...bins)); let peak = 1;
  for (const value of image.g) peak = Math.max(peak, Math.abs(value - ground));
  return { w: image.w, h: image.h, v: Float32Array.from(image.g, value => Math.abs(value - ground) / peak) };
}

/**
 * Whether typed letters look like the font of the line: each is laid over the same letter of the original (of the line,
 * else of the page in the same font), both drawn large. Serifs, slant, weight and width all show in the ink that differs;
 * the next cut of a typeface stays under a third, another kind of face does not.
 */
export async function judgeStyle({ file, saved, page, glyphs, oldLine, newLine, edits }) {
  let count = 0;
  const fresh = newLine.filter(glyph => { count += [...letters(glyph.text)].length; return edits.some(edit => count > edit.newFrom && count <= edit.newTo); });
  const near = oldLine[Math.min(oldLine.length - 1, edits[0].oldFrom)];
  // A new line can lie on the next one: a letter with another one's ink in its place cannot be compared.
  const covered = glyph => glyphs.some(other => other.visible && letters(other.text) && Math.abs(other.y - glyph.y) < glyph.size * 0.9 &&
    other.x < glyph.x + glyph.adv * glyph.em && other.x + other.adv * other.em > glyph.x && !oldLine.includes(other));
  const alike = glyphs.filter(glyph => glyph.visible && glyph.level && glyph.font === near.font && Math.abs(glyph.size / near.size - 1) < 0.02);
  const pairs = [];
  for (const glyph of fresh) {
    if (pairs.length >= 4 || !/^[A-Za-z0-9]$/u.test(glyph.text) || covered(glyph) || pairs.some(pair => pair.glyph.text === glyph.text)) continue;
    const same = [...oldLine, ...alike].find(other => other.text === glyph.text && other.font === near.font);
    if (same) pairs.push({ glyph, same });
  }
  if (!pairs.length) return {};
  const results = await Promise.all(pairs.map(async ({ glyph, same }) => {
    const [a, b] = await Promise.all([letterPicture(file, page, same), letterPicture(saved, page, glyph)]);
    let total = 0; for (const value of a.v) total += value;
    let best = Infinity;
    for (let dx = -4; dx <= 4; dx += 1) for (let dy = -2; dy <= 2; dy += 1) {
      let sum = 0;
      for (let y = 0; y < Math.max(a.h, b.h); y += 1) for (let x = 0; x < Math.max(a.w, b.w); x += 1) {
        const one = x < a.w && y < a.h ? a.v[y * a.w + x] : 0; const bx = x + dx; const by = y + dy;
        sum += Math.abs(one - (bx >= 0 && by >= 0 && bx < b.w && by < b.h ? b.v[by * b.w + bx] : 0));
      }
      best = Math.min(best, sum / total);
    }
    return { ink: best, width: Math.abs(glyph.adv * glyph.em / (same.adv * same.em) - 1) };
  }));
  const ink = median(results.map(item => item.ink)); const width = median(results.map(item => item.width));
  return { stil: { ok: ink <= LIMITS.style, wert: round(ink) }, breite: { ok: width <= LIMITS.width, wert: round(width) } };
}

// ---- What is edited, the same for the page and for the worker alone ------------------------------------------------
/** Index of the word a person would change: a unique one inside the line, the longest; -1 when there is none. */
export function wordToEdit(words) {
  const usable = words.map((word, index) => ({ index, length: /^[A-Za-zÀ-ÿ]{3,}$/u.test(word.text) &&
    words.filter(other => other.text === word.text).length === 1 ? word.text.length : 0 })).filter(word => word.length);
  const inner = usable.filter(word => word.index > 0 && word.index < words.length - 1);
  const flat = words.length > 0 && Math.max(...words.map(word => word.y0)) - Math.min(...words.map(word => word.y0)) < (words[0].y1 - words[0].y0) * 0.5;
  return flat ? (inner.length ? inner : usable).sort((a, b) => b.length - a.length)[0]?.index ?? -1 : -1;
}

/** The highest line and one of the usual height, of lines { words, word }. */
export function linesToEdit(lines) {
  const tall = line => line.words[line.word].y1 - line.words[line.word].y0;
  const heights = lines.map(line => Math.round(tall(line)));
  const count = value => heights.filter(other => other === value).length;
  const usual = [...new Set(heights)].sort((a, b) => count(b) - count(a))[0];
  const heading = [...lines].sort((a, b) => (b.words.length > 1) - (a.words.length > 1) || tall(b) - tall(a) || a.words[0].y0 - b.words[0].y0)[0];
  const running = lines.filter(line => line !== heading && Math.round(tall(line)) === usual).sort((a, b) => b.words.length - a.words.length);
  return { heading, body: running[Math.floor(Math.min(running.length - 1, 6) / 2)] };
}

/** The operations on a line: `put` replaces the word, `around` is typed at both ends, `text` is what has to be seen. */
export function textOperations({ words, word }) {
  const target = normal(words[word].text); const middle = Math.floor(target.length / 2); const letter = target[middle];
  const before = words.slice(0, word).map(item => normal(item.text)); const behind = words.slice(word + 1).map(item => normal(item.text));
  const lead = letters(before.join('')).length; const total = letters([...before, target, ...behind].join('')).length;
  const join = text => normal([...before, text, ...behind].join(' '));
  const twinAt = words.findIndex((item, index) => index !== word && /^[A-Za-zÀ-ÿ]{3,}$/u.test(normal(item.text)) && normal(item.text) !== target);
  const other = twinAt < 0 ? [...target.toLowerCase()].reverse().join('') : normal(words[twinAt].text);
  const swap = text => ({ put: text, around: '', text: join(text), edits: [{ oldFrom: lead, oldTo: lead + target.length, newFrom: lead, newTo: lead + letters(text).length }] });
  const inside = { oldFrom: lead + middle, oldTo: lead + middle };
  // A column behind a wide gap (page numbers): the word grows until it reaches it.
  const tall = words[word].y1 - words[word].y0; const wide = words.findIndex((item, index) => index > word && item.x0 - words[index - 1].x1 >= tall * 0.9);
  const room = wide > 0 ? words[wide].x0 - words[wide - 1].x1 : 0;
  const more = Math.ceil(room / ((words[word].x1 - words[word].x0) / target.length) * 1.3) + 2;
  const long = room && more <= 60 ? (target + target.toLowerCase().repeat(Math.ceil(more / target.length))).slice(0, target.length + more) : '';
  return [
    { name: 'wort_gleiche_buchstaben', ...swap(other) },
    { name: 'wort_fremde_zeichen', ...swap('Übergröße 5 €') },
    { name: 'leerzeichen', put: `${target.slice(0, middle)} ${target.slice(middle)}`, around: '', middle,
      text: join(`${target.slice(0, middle)} ${target.slice(middle)}`), edits: [{ ...inside, newFrom: lead + middle, newTo: lead + middle }] },
    { name: 'anfang_mitte_ende', put: `${target.slice(0, middle)}${letter}${target.slice(middle)}`, around: letter, middle, letter,
      text: normal(`${letter}${join(`${target.slice(0, middle)}${letter}${target.slice(middle)}`)}${letter}`),
      edits: [{ oldFrom: 0, oldTo: 0, newFrom: 0, newTo: 1 }, { ...inside, newFrom: lead + middle + 1, newTo: lead + middle + 2 },
        { oldFrom: total, oldTo: total, newFrom: total + 2, newTo: total + 3 }] },
    ...(long ? [{ name: 'in_die_spalte', ...swap(long) }] : []),
    { name: 'loeschen', put: '', around: '', text: join(''), edits: [{ oldFrom: lead, oldTo: lead + target.length, newFrom: lead, newTo: lead }] },
  ];
}
