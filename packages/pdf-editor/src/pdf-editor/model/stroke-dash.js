// The line style of a drawn shape: solid, dashed, dotted, dash-dot (PowerPoint's Dashes). The file holds it as the standard
// border style (/BS /S /D /D [...], every program draws it) and by name (/FWStrokeDash), so that a new stroke width
// keeps the look: the dashes are as long as the stroke is wide times these factors.
export const STROKE_DASHES = Object.freeze({ solid: null, dash: [4, 3], dot: [1, 1.5], dashDot: [4, 2, 1, 2] });
export const STROKE_DASH_OPTIONS = Object.freeze([
  { value: 'solid', label: 'Solid', icon: 'stroke-solid' }, { value: 'dash', label: 'Dashed', icon: 'stroke-dashed' },
  { value: 'dot', label: 'Dotted', icon: 'stroke-dotted' }, { value: 'dashDot', label: 'Dash-dot', icon: 'stroke-dash-dot' },
]);
export const STROKE_DASH_KEY = 'FWStrokeDash';

export const strokeDashOf = value => (Object.hasOwn(STROKE_DASHES, value ?? '') ? value : 'solid');

/** The dash lengths (points) of a line style at a stroke width, or null for a solid line. */
export function strokeDashArray(style, width) {
  const factors = STROKE_DASHES[strokeDashOf(style)];
  const w = Math.max(0.5, Number(width) || 0);
  return factors ? factors.map(factor => Math.round(factor * w * 1000) / 1000) : null;
}

/** The line style another program's dash pattern looks most like. */
export function strokeDashFromPattern(pattern, width) {
  const values = (pattern || []).map(Number).filter(value => Number.isFinite(value) && value > 0);
  if (!values.length) return 'solid';
  if (values.length >= 4) return 'dashDot';
  return values[0] <= 1.5 * Math.max(0.5, Number(width) || 1) ? 'dot' : 'dash';
}

/** The annotation entries of a shape's line style; a solid line removes them where the shape had another. */
export function strokeDashEntries(style, width, previousStyle = 'solid') {
  const name = strokeDashOf(style);
  const dash = strokeDashArray(name, width);
  if (dash) return { BS: `<< /Type /Border /W ${Number(width) || 0} /S /D /D [${dash.join(' ')}] >>`, [STROKE_DASH_KEY]: `(${name})` };
  return strokeDashOf(previousStyle) === 'solid' ? null : { BS: null, [STROKE_DASH_KEY]: null };
}
