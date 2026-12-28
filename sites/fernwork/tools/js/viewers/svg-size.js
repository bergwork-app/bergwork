// The SVG viewer scales the drawing to its stage, so it drops the root's width/height. Without a viewBox the browser
// then falls back to 300 × 150 and crops the drawing (w13). These helpers turn width/height into a viewBox first.

const CSS_PX = { px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, q: 96 / 101.6 };

/** An absolute SVG length ("320", "320px", "210mm", "8.5in") in CSS pixels; null for %, em, auto or junk. */
export function svgLengthToPx(value) {
  const match = String(value ?? '').trim().match(/^([+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|mm|cm|in|q)?$/i);
  if (!match) return null;
  const px = Number(match[1]) * CSS_PX[(match[2] || 'px').toLowerCase()];
  return Number.isFinite(px) && px > 0 ? Math.round(px * 1000) / 1000 : null;
}

/** "0 0 w h" from the root's width/height when it has no viewBox of its own, else null. */
export function viewBoxFromSize(width, height) {
  const w = svgLengthToPx(width);
  const h = svgLengthToPx(height);
  return w && h ? `0 0 ${w} ${h}` : null;
}
