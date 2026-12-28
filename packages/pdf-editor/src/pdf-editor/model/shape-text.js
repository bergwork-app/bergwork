// Text inside a drawn rectangle or ellipse, as in PowerPoint (Rückmeldung 2026-12-22). It is part of the shape, not a second
// object: the shape's own appearance holds it, so it moves, turns, copies, groups and goes with it, and every program
// shows it. Beside it lie /Contents (the plain text) and /FWShapeText (text and look, to write in it again).

import { shapeStrokeWidth } from './shape-geometry.js';

export const SHAPE_TEXT_KEY = 'FWShapeText';
const VERSION = 1;
const MAX_LENGTH = 100_000;
const COLOUR = /^#[0-9a-f]{6}$/iu;
export const SHAPE_TEXT_LINE_HEIGHT = 1.2;
// PowerPoint's margins inside a shape: 0.1 inch at the sides, 0.05 above and below.
const SIDE = 7.2, EDGE = 3.6;

export const canHoldText = ann => ann?.type === 'rect' || ann?.type === 'ellipse';
export const hasShapeText = ann => canHoldText(ann) && Boolean(String(ann.shapeText?.text || '').trim());

const luminance = colour => {
  const value = Number.parseInt(COLOUR.test(colour) ? colour.slice(1) : 'ffffff', 16);
  return (0.299 * ((value >> 16) & 255) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
};

/** The look a shape's first text gets: centred, dark on a light or empty shape, white on a dark one. */
export function shapeTextDefaults(ann) {
  const dark = ann.fillEnabled === true && luminance(ann.fill) < 0.5 && (ann.opacity ?? 1) > 0.4;
  return { fontSize: 14, color: dark ? '#ffffff' : '#111111', fontKey: 'helvetica', fontWeight: '400', fontStyle: 'normal', align: 'center' };
}

/** A shape's text with everything it needs, or null; anything unreadable is replaced by the default. */
export function normalizedShapeText(value, ann = {}) {
  const text = String(value?.text ?? '').replace(/\r\n?/gu, '\n').slice(0, MAX_LENGTH);
  if (!text.trim()) return null;
  const base = shapeTextDefaults(ann), size = Number(value.fontSize);
  return {
    text,
    fontSize: Number.isFinite(size) && size >= 1 && size <= 400 ? size : base.fontSize,
    color: COLOUR.test(value.color) ? value.color : base.color,
    fontKey: ['helvetica', 'times', 'courier'].includes(value.fontKey) ? value.fontKey : base.fontKey,
    fontWeight: String(value.fontWeight) === '700' ? '700' : '400',
    fontStyle: value.fontStyle === 'italic' ? 'italic' : 'normal',
    align: ['left', 'center', 'right'].includes(value.align) ? value.align : base.align,
  };
}

/** The place for the text in the shape's own box (points): inside a rectangle, or the rectangle inside an ellipse. */
export function shapeTextFrame(ann) {
  const w = Math.max(0, Number(ann.w) || 0), h = Math.max(0, Number(ann.h) || 0), stroke = shapeStrokeWidth(ann);
  const round = ann.type === 'ellipse' ? (1 - Math.SQRT1_2) / 2 : 0;
  // A small shape gives its margins up before the text loses all room.
  const left = Math.min(w * 0.4, w * round + stroke + SIDE), top = Math.min(h * 0.4, h * round + stroke + EDGE);
  return { x: left, y: top, w: Math.max(1, w - 2 * left), h: Math.max(1, h - 2 * top) };
}

/** Lines of `text` in `width`: broken at spaces, a word that is too long inside itself (as the text writer does). */
export function wrapShapeText(text, width, measure) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let line = '';
    for (const part of paragraph.match(/\s+|\S+/gu) || []) {
      if (measure(line + part) <= width || (!line && /^\s+$/u.test(part))) { line += part; continue; }
      if (/^\s+$/u.test(part)) { lines.push(line); line = ''; continue; }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      for (const char of part) {
        if (line && measure(line + char) > width) { lines.push(line); line = ''; }
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** The text item the normal text writer draws for a shape: its frame at `x`, `y` (page points as shown). */
export function shapeTextItem(ann, text, x, y) {
  const frame = shapeTextFrame(ann);
  return { type: 'text', text: text.text, x: x + frame.x, y: y + frame.y, w: frame.w, h: frame.h, fontSize: text.fontSize, color: text.color,
    opacity: ann.opacity ?? 1, fontKey: text.fontKey, fontWeight: text.fontWeight, fontStyle: text.fontStyle,
    textAlign: text.align, verticalAlign: 'middle', lineHeight: SHAPE_TEXT_LINE_HEIGHT, textOverflow: 'visible' };
}

export const shapeTextRecord = text => JSON.stringify({ v: VERSION, ...text });

/** The text of a shape read back from its entry; null when it is not ours or unreadable. */
export function parseShapeTextRecord(json, ann = {}) {
  if (typeof json !== 'string' || !json || json.length > 4 * MAX_LENGTH) return null;
  try {
    const value = JSON.parse(json);
    return value?.v === VERSION ? normalizedShapeText(value, ann) : null;
  } catch {
    return null;
  }
}
