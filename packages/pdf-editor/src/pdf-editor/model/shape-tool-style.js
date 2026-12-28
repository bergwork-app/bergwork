// The look the drawing tools (rectangle, ellipse, line, arrow, freehand, markup) start with: the last one used, kept in the
// browser as the measure and comment tools keep theirs. Text and font choices stay with the session: an uploaded font of
// another document would not be there.
import { product } from '../brand.js';
import { STROKE_DASHES } from './stroke-dash.js';

const COLOUR = /^#[0-9a-f]{6}$/iu;
const FIELDS = {
  stroke: value => COLOUR.test(value), fill: value => COLOUR.test(value),
  strokeEnabled: value => typeof value === 'boolean', fillEnabled: value => typeof value === 'boolean',
  strokeDash: value => typeof value === 'string' && Object.hasOwn(STROKE_DASHES, value),
  strokeWidth: value => Number.isFinite(value) && value >= 0 && value <= 200,
  cornerRadius: value => Number.isFinite(value) && value >= 0 && value <= 1000,
  opacity: value => Number.isFinite(value) && value >= 0.05 && value <= 1,
};
const MARKUPS = ['highlight', 'underline', 'strikeout'];

/** The remembered part of a tool style; anything unreadable is left out, so the defaults stand. */
export function rememberedShapeStyle(value) {
  const out = {};
  for (const [key, valid] of Object.entries(FIELDS)) if (valid(value?.[key])) out[key] = value[key];
  const colours = Object.fromEntries(MARKUPS.filter(key => COLOUR.test(value?.markupColors?.[key])).map(key => [key, value.markupColors[key]]));
  return Object.keys(colours).length ? { ...out, markupColors: colours } : out;
}

export function loadShapeStyle(defaults, storage = globalThis.localStorage) {
  let stored = null;
  try { stored = JSON.parse(storage?.getItem(product().settings.shapeTools) || 'null'); } catch { /* private mode, or not ours */ }
  const style = rememberedShapeStyle(stored);
  return { ...defaults, ...style, markupColors: { ...defaults.markupColors, ...style.markupColors } };
}

export function saveShapeStyle(style, storage = globalThis.localStorage) {
  try { storage?.setItem(product().settings.shapeTools, JSON.stringify(rememberedShapeStyle(style))); } catch { /* private mode */ }
}
