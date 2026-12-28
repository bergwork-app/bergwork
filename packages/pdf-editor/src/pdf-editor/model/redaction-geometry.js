// Redaction geometry in PDF user space (left/bottom/right/top, y up).
//
// PDFium's redaction removes every glyph whose box intersects a redaction
// rectangle, however slightly. A hand-drawn rectangle that grazes the
// descenders of the line above or the ascenders of the line below therefore
// deletes letters there. These helpers snap a drawn rectangle to the text
// lines it actually covers, keep it clear of every other glyph, preview the
// exact removal set and turn search matches into redaction rectangles.

import { findQueryInParts, findQueryInText } from '../text/text-query.js';

const GENERATED = 1;
const ROTATED = 2;
const NO_BOX = 4;
const PICTURED = 8;

// Distance kept between a snapped rectangle and any glyph it must not remove.
export const REDACTION_CLEARANCE = 0.25;
// Visual margin added around snapped text where neighbours leave room.
export const REDACTION_PADDING = 0.75;

export function glyphsFromTextGlyphResult(result) {
  const count = Math.max(0, Number(result?.count) || 0);
  const glyphs = new Array(count);
  for (let index = 0; index < count; index += 1) {
    const flags = Number(result.flags?.[index]) || 0;
    const code = Number(result.codes?.[index]) || 0;
    const left = Number(result.boxes?.[index * 4]);
    const bottom = Number(result.boxes?.[index * 4 + 1]);
    const right = Number(result.boxes?.[index * 4 + 2]);
    const top = Number(result.boxes?.[index * 4 + 3]);
    let char = '';
    try { char = code ? String.fromCodePoint(code) : ''; } catch { char = ''; }
    const looseBottom = Number(result.looseBoxes?.[index * 4 + 1]);
    const looseTop = Number(result.looseBoxes?.[index * 4 + 3]);
    glyphs[index] = {
      index,
      char,
      left, bottom, right, top,
      ...(Number.isFinite(looseBottom) && Number.isFinite(looseTop) && looseTop > looseBottom
        ? { lineBottom: looseBottom, lineTop: looseTop } : {}),
      originX: Number(result.origins?.[index * 2]),
      originY: Number(result.origins?.[index * 2 + 1]),
      size: Number(result.sizes?.[index]) || 0,
      generated: Boolean(flags & GENERATED),
      wordBreak: Boolean(flags & 16),
      rotated: Boolean(flags & ROTATED),
      pictured: Boolean(flags & PICTURED),
      hasBox: !(flags & NO_BOX) && [left, bottom, right, top].every(Number.isFinite) && right > left && top > bottom,
    };
  }
  return glyphs;
}

function isInk(glyph) {
  return glyph.hasBox && !glyph.generated && !/^\s*$/u.test(glyph.char);
}

export function rectsOverlap(a, b, epsilon = 0) {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > epsilon &&
    Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom) > epsilon;
}

function union(boxes) {
  if (!boxes.length) return null;
  return {
    left: Math.min(...boxes.map(box => box.left)),
    bottom: Math.min(...boxes.map(box => box.bottom)),
    right: Math.max(...boxes.map(box => box.right)),
    top: Math.max(...boxes.map(box => box.top)),
  };
}

// The area a mark should cover for these glyphs: their ink horizontally and
// the full line height (font ascent to descent) vertically, so a line without
// ascenders or descenders is not covered by a thin sliver.
function coverBox(glyphs) {
  const ink = union(glyphs);
  if (!ink) return null;
  return {
    ...ink,
    bottom: Math.min(ink.bottom, ...glyphs.map(glyph => glyph.lineBottom ?? glyph.bottom)),
    top: Math.max(ink.top, ...glyphs.map(glyph => glyph.lineTop ?? glyph.top)),
  };
}

/** Glyphs PDFium removes for this rectangle (preview of the export). */
export function redactionRemovedGlyphs(glyphs, rect) {
  return glyphs.filter(glyph => isInk(glyph) && rectsOverlap(glyph, rect));
}

function baselineOf(glyph) {
  return Number.isFinite(glyph.originY) && glyph.originY !== 0 ? glyph.originY : glyph.bottom;
}

// Glyphs on one baseline form a line. Tolerance follows the font size so
// sub- and superscripts join their line while the next line does not.
export function groupGlyphLines(glyphs) {
  const sorted = [...glyphs].sort((a, b) => baselineOf(b) - baselineOf(a));
  const lines = [];
  for (const glyph of sorted) {
    const size = glyph.size || (glyph.top - glyph.bottom) || 1;
    const line = lines.find(item => Math.abs(item.baseline - baselineOf(glyph)) <= Math.max(0.75, Math.min(size, item.size) * 0.35));
    if (line) {
      line.glyphs.push(glyph);
      line.size = Math.max(line.size, size);
    } else {
      lines.push({ baseline: baselineOf(glyph), size, glyphs: [glyph] });
    }
  }
  return lines.map(line => ({ ...line, box: union(line.glyphs) }));
}

// Pads `rect` by up to REDACTION_PADDING and then shrinks it until it keeps
// REDACTION_CLEARANCE from every glyph outside `selected`. Where lines lie over
// each other, what is left may miss the selected glyphs or be a thin line over
// them: then `rect` itself is the mark. Rather a letter of the neighbour too
// much than the word still there; the preview shows what goes along.
// Drawn text goes as a whole where a mark touches it, so half its height is
// enough (a line set solid keeps its g over an Ä). On or under a picture (a
// scan), and where it is not drawn, the picture is what is read, and only what lies under the mark goes: nearly all of it.
export function clearRedactionRect(glyphs, rect, selected, { padding = REDACTION_PADDING } = {}) {
  const selectedSet = new Set(selected);
  let result = {
    left: rect.left - padding, bottom: rect.bottom - padding,
    right: rect.right + padding, top: rect.top + padding,
  };
  const others = glyphs.filter(glyph => isInk(glyph) && !selectedSet.has(glyph));
  for (let pass = 0; pass < 32; pass += 1) {
    const blocker = others.find(glyph => rectsOverlap(glyph, {
      left: result.left - REDACTION_CLEARANCE, bottom: result.bottom - REDACTION_CLEARANCE,
      right: result.right + REDACTION_CLEARANCE, top: result.top + REDACTION_CLEARANCE,
    }));
    if (!blocker) break;
    const centerX = (result.left + result.right) / 2;
    const centerY = (result.bottom + result.top) / 2;
    const glyphX = (blocker.left + blocker.right) / 2;
    const glyphY = (blocker.bottom + blocker.top) / 2;
    // Resolve along the axis where the blocker sits outside the core text.
    const verticalGap = glyphY > centerY ? blocker.bottom - rect.top : rect.bottom - blocker.top;
    const horizontalGap = glyphX > centerX ? blocker.left - rect.right : rect.left - blocker.right;
    if (verticalGap >= horizontalGap) {
      if (glyphY > centerY) result.top = Math.min(result.top, blocker.bottom - REDACTION_CLEARANCE * 2);
      else result.bottom = Math.max(result.bottom, blocker.top + REDACTION_CLEARANCE * 2);
    } else if (glyphX > centerX) {
      result.right = Math.min(result.right, blocker.left - REDACTION_CLEARANCE * 2);
    } else {
      result.left = Math.max(result.left, blocker.right + REDACTION_CLEARANCE * 2);
    }
    if (result.right <= result.left || result.top <= result.bottom) return { ...rect };
  }
  const ink = union(selected);
  const share = (box, low, high) => (Math.min(result[high], box[high]) - Math.max(result[low], box[low])) / (box[high] - box[low]);
  const enough = selected.some(glyph => glyph.pictured)
    ? share(ink, 'bottom', 'top') >= 0.9 && selected.every(glyph => share(glyph, 'left', 'right') >= 0.9)
    : share(ink, 'bottom', 'top') >= 0.5;
  return enough && selected.every(glyph => rectsOverlap(glyph, result, 0.1)) ? result : { ...rect };
}

/**
 * Snap a drawn redaction rectangle to the text it covers. A line counts when
 * the drawn rectangle covers at least `minLineOverlap` of its height; its
 * glyphs count when their centre lies inside the drawn horizontal range.
 * Returns null when the rectangle covers no text line (keep it as drawn).
 */
export function snapRedactionRect(glyphs, drawn, { minLineOverlap = 0.5 } = {}) {
  const ink = glyphs.filter(glyph => isInk(glyph) && !glyph.rotated);
  const inRange = ink.filter(glyph => {
    const center = (glyph.left + glyph.right) / 2;
    return center >= drawn.left && center <= drawn.right;
  });
  const covered = [];
  let lineCount = 0;
  for (const line of groupGlyphLines(inRange)) {
    const height = line.box.top - line.box.bottom;
    const overlap = Math.min(line.box.top, drawn.top) - Math.max(line.box.bottom, drawn.bottom);
    if (height > 0 && overlap / height >= minLineOverlap) {
      covered.push(...line.glyphs);
      lineCount += 1;
    }
  }
  if (!covered.length) return null;
  return { rect: clearRedactionRect(glyphs, coverBox(covered), covered), lineCount, glyphCount: covered.length };
}

// Old LaTeX files draw an umlaut as a letter and a dot sign of its own over it, in either order.
const SPACING_ACCENTS = new Map([['\u00a8', '\u0308'], ['\u00b4', '\u0301'], ['`', '\u0300'], ['\u02c6', '\u0302'], ['\u02dc', '\u0303'], ['\u02da', '\u030a'], ['\u00b8', '\u0327'], ['\u02c7', '\u030c']]);

/** The page text for findQueryInParts, `at`: the glyph. */
function glyphParts(glyphs) {
  const parts = glyphs.map((glyph, at) => ({ char: glyph.wordBreak ? '' : glyph.char || ' ', at }));
  const over = (accent, letter) => letter && isInk(letter) && /\p{L}/u.test(letter.char) &&
    Math.min(accent.right, letter.right) - Math.max(accent.left, letter.left) > (accent.right - accent.left) / 2;
  for (let index = 0; index < glyphs.length; index += 1) {
    const mark = SPACING_ACCENTS.get(glyphs[index].char);
    if (!mark || !isInk(glyphs[index])) continue;
    if (over(glyphs[index], glyphs[index + 1])) { parts[index] = { char: glyphs[index + 1].char, at: index }; parts[index + 1] = { char: mark, at: index + 1 }; index += 1; }
    else if (over(glyphs[index], glyphs[index - 1])) parts[index] = { char: mark, at: index };
  }
  return parts;
}

/**
 * Find `query` in the page text and return one redaction rectangle per line
 * of every match. What counts as the same word: text/text-query.js.
 */
export function findGlyphTextMatches(glyphs, query, { caseSensitive = false, wholeWord = false, contextChars = 32 } = {}) {
  const matches = [];
  const textOf = (start, end) => glyphs.slice(Math.max(0, start), end).map(glyph => (/[\u0002\ufffe]/u.test(glyph.char) ? '-' : glyph.char || ' ')).join('').replace(/\s+/gu, ' ');
  let units = 0;
  const offsets = glyphs.map(glyph => { const at = units; units += (glyph.char || ' ').length; return at; });
  for (const { first, last } of findQueryInParts(glyphParts(glyphs), query, { caseSensitive, wholeWord })) {
    const matched = glyphs.slice(first, last + 1).filter(isInk);
    if (!matched.length) continue;
    const rects = groupGlyphLines(matched).map(line => clearRedactionRect(glyphs, coverBox(line.glyphs), line.glyphs));
    matches.push({ text: textOf(first, last + 1), start: offsets[first], end: offsets[last] + (glyphs[last].char || ' ').length, rects,
      before: textOf(first - contextChars, first), after: textOf(last + 1, last + 1 + contextChars) });
  }
  return matches;
}

/** Case/whole-word aware occurrence test for bookmark, metadata and comment text. */
export function textContainsQuery(value, query, options = {}) {
  return findQueryInText(value, query, options).length > 0;
}

export function replaceQueryInText(value, query, replacement, options = {}) {
  const source = String(value ?? ''), found = findQueryInText(source, query, options);
  let text = '', at = 0;
  for (const { start, end } of found) { text += source.slice(at, start) + replacement; at = end; }
  return { text: text + source.slice(at), count: found.length };
}
