// Dimension lines as in CAD (Rückmeldung 2026-12-22): the measured points stay where they are, the dimension line runs
// parallel to them at an offset, and extension lines join the two. Pure geometry in PDF user space (pt, y up).

/** How a dimension looks unless its annotation says otherwise; the user's own choice is remembered as the default. */
export const DIMENSION_STYLE = Object.freeze({
  font: 'helvetica', fontSize: 11, ends: 'bar', textPosition: 'above', gap: 2, overshoot: 4,
});
export const DIMENSION_ENDS = Object.freeze(['bar', 'slash', 'arrow', 'dot', 'none']);
export const DIMENSION_TEXT_POSITIONS = Object.freeze(['above', 'inline', 'below']);
export const DIMENSION_FONTS = Object.freeze(['helvetica', 'times', 'courier']);
/** An offset smaller than this is a line on its measured points: no extension lines. */
const ON_POINTS = 0.01;

/** Unit vector from the first to the last measured point, and its left normal. */
export function dimensionAxis(points) {
  const a = points[0], b = points[points.length - 1];
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const direction = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  return { direction, normal: { x: -direction.y, y: direction.x } };
}

/**
 * The drawn parts of a dimension: `line` has one point per measured point (its foot on the dimension line), and
 * `extensions` the lines from the measured points: they start `gap` away and end `overshoot` past the dimension line.
 */
export function dimensionLayout(points, { offset = 0, gap = DIMENSION_STYLE.gap, overshoot = DIMENSION_STYLE.overshoot } = {}) {
  const { direction, normal } = dimensionAxis(points);
  const base = points[0];
  const line = points.map(point => {
    const along = (point.x - base.x) * direction.x + (point.y - base.y) * direction.y;
    return { x: base.x + direction.x * along + normal.x * offset, y: base.y + direction.y * along + normal.y * offset };
  });
  const extensions = Math.abs(offset) < ON_POINTS && points.length === 2 ? [] : points.flatMap((point, index) => {
    const foot = line[index];
    const reach = (foot.x - point.x) * normal.x + (foot.y - point.y) * normal.y;
    if (Math.abs(reach) <= gap) return [];
    const side = Math.sign(reach);
    return [[{ x: point.x + normal.x * side * gap, y: point.y + normal.y * side * gap },
      { x: foot.x + normal.x * side * overshoot, y: foot.y + normal.y * side * overshoot }]];
  });
  return { direction, normal, line, extensions };
}

/** The offset that puts the dimension line through `pointer`: only the part across the measuring direction counts. */
export function dimensionOffset(points, pointer) {
  const { normal } = dimensionAxis(points);
  return (pointer.x - points[0].x) * normal.x + (pointer.y - points[0].y) * normal.y;
}

/** A dimension's style with every field valid; unknown values fall back to `defaults`. */
export function dimensionStyle(value = {}, defaults = DIMENSION_STYLE) {
  const number = (key, min, max) => {
    const wanted = value?.[key] == null || value[key] === '' ? NaN : Number(value[key]);
    return Number.isFinite(wanted) ? Math.min(max, Math.max(min, wanted)) : defaults[key];
  };
  const choice = (key, options) => (options.includes(value?.[key]) ? value[key] : defaults[key]);
  return {
    font: choice('font', DIMENSION_FONTS), fontSize: number('fontSize', 4, 144), ends: choice('ends', DIMENSION_ENDS),
    textPosition: choice('textPosition', DIMENSION_TEXT_POSITIONS), gap: number('gap', 0, 200), overshoot: number('overshoot', 0, 200),
    // Unit and decimals of its own; without them the measurement follows the page's scale.
    ...(typeof value?.unit === 'string' && value.unit ? { unit: value.unit } : {}),
    ...(Number.isInteger(value?.precision) && value.precision >= 0 && value.precision <= 6 ? { precision: value.precision } : {}),
  };
}

/** What a measurement is with so many points: a distance with a third one is a chain, a chain of two a distance. */
export function kindWithPoints(kind, count) {
  if (kind === 'distance' && count > 2) return 'chain';
  return kind === 'chain' && count === 2 ? 'distance' : kind;
}
