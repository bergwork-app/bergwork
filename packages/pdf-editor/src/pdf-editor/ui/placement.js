/**
 * Where an anchored popover goes. Pure geometry so Node tests can check it: the result always lies inside the window
 * (minus a margin) and, where there is any room, outside every obstacle (the editor's islands and other chrome marked
 * `data-ui-avoid`).
 *
 * Rects are `{ left, top, right, bottom }` in viewport pixels. A point anchor is a rect of zero size.
 */

export const POPOVER_MARGIN = 8;
export const POPOVER_GAP = 6;
/** The least height a popover is squeezed to before it slides beside its anchor instead. */
const MIN_LIMITED = 120;

const OPPOSITE = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' };
const CROSS = { bottom: ['right', 'left'], top: ['right', 'left'], left: ['bottom', 'top'], right: ['bottom', 'top'] };

export function rectOf({ left, top, right, bottom, width, height }) {
  const l = Number(left) || 0;
  const t = Number(top) || 0;
  return { left: l, top: t, right: right ?? l + (width || 0), bottom: bottom ?? t + (height || 0) };
}

export function overlapArea(a, b) {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

function aligned(anchor, side, align, width, height) {
  const vertical = side === 'bottom' || side === 'top';
  const start = vertical ? anchor.left : anchor.top;
  const end = vertical ? anchor.right : anchor.bottom;
  const size = vertical ? width : height;
  if (align === 'start') return start;
  if (align === 'end') return end - size;
  return (start + end) / 2 - size / 2;
}

function sidePosition(anchor, side, align, width, height, gap) {
  switch (side) {
    case 'top': return { left: aligned(anchor, side, align, width, height), top: anchor.top - gap - height };
    case 'left': return { left: anchor.left - gap - width, top: aligned(anchor, side, align, width, height) };
    case 'right': return { left: anchor.right + gap, top: aligned(anchor, side, align, width, height) };
    default: return { left: aligned(anchor, side, align, width, height), top: anchor.bottom + gap };
  }
}

/**
 * @param {object} options
 * @param {{left:number,top:number,right:number,bottom:number}} options.anchor element rect or point
 * @param {{width:number,height:number}} options.size the popover's natural size
 * @param {{width:number,height:number}} options.viewport the window
 * @param {Array<{left:number,top:number,right:number,bottom:number}>} [options.obstacles]
 * @param {'bottom'|'top'|'left'|'right'} [options.side] preferred side
 * @param {'start'|'center'|'end'} [options.align]
 * @returns {{left:number, top:number, side:string, maxWidth:number, maxHeight:number, overlap:number}}
 */
export function placePopover({ anchor, size, viewport, obstacles = [], side = 'bottom', align = 'center',
  gap = POPOVER_GAP, margin = POPOVER_MARGIN }) {
  const area = { left: margin, top: margin, right: viewport.width - margin, bottom: viewport.height - margin };
  const maxWidth = Math.max(0, area.right - area.left);
  const maxHeight = Math.max(0, area.bottom - area.top);
  const width = Math.min(size.width, maxWidth);
  const height = Math.min(size.height, maxHeight);
  const box = (left, top) => ({ left, top, right: left + width, bottom: top + height });
  const inside = (left, top) => ({ left: clamp(left, area.left, area.right - width), top: clamp(top, area.top, area.bottom - height) });
  const solid = obstacles.filter(rect => rect && rect.right > rect.left && rect.bottom > rect.top);
  const overlapOf = (left, top) => solid.reduce((sum, rect) => sum + overlapArea(box(left, top), rect), 0);
  const order = [side, OPPOSITE[side] || 'top', ...(CROSS[side] || CROSS.bottom)];
  const result = (position, chosenSide) => ({ ...position, side: chosenSide, maxWidth, maxHeight,
    overlap: overlapOf(position.left, position.top) });

  // 1. A side where the popover fits next to the anchor without clamping across it and without covering chrome.
  const candidates = order.map(name => {
    const raw = sidePosition(anchor, name, align, width, height, gap);
    const clamped = inside(raw.left, raw.top);
    const vertical = name === 'bottom' || name === 'top';
    const fits = vertical ? Math.abs(clamped.top - raw.top) < 0.5 : Math.abs(clamped.left - raw.left) < 0.5;
    return { side: name, raw, clamped, fits };
  });
  const clean = candidates.find(candidate => candidate.fits && overlapOf(candidate.clamped.left, candidate.clamped.top) === 0);
  if (clean) return result(clean.clamped, clean.side);

  // 1b. Taller than the free band above or below the anchor (a long list under a header): the side with more room, as
  // high as that room, the content scrolls (PDF-F37: a 570 px list ran under the header with its first entry covered).
  if (height > MIN_LIMITED && solid.length && anchor.bottom > area.top && anchor.top < area.bottom) {
    const left = candidates[0].clamped.left;
    const across = rect => rect.right > left && rect.left < left + width;
    const below = Math.min(area.bottom, ...solid.filter(rect => across(rect) && rect.top >= anchor.bottom - 0.5).map(rect => rect.top - gap)) - (anchor.bottom + gap);
    const above = (anchor.top - gap) - Math.max(area.top, ...solid.filter(rect => across(rect) && rect.bottom <= anchor.top + 0.5).map(rect => rect.bottom + gap));
    const room = Math.max(below, above);
    if (room < height && room >= MIN_LIMITED) {
      const useBelow = below >= above;
      const top = useBelow ? anchor.bottom + gap : anchor.top - gap - room;
      return { left, top, side: useBelow ? 'bottom' : 'top', maxWidth, maxHeight: room, overlap: 0 };
    }
  }

  // 2. Slide the preferred placements out of the obstacles they hit: above, below or beside each one.
  const slides = [];
  for (const candidate of candidates) {
    const start = candidate.clamped;
    for (const rect of solid) {
      if (!overlapArea(box(start.left, start.top), rect)) continue;
      for (const next of [
        { left: start.left, top: rect.bottom + gap }, { left: start.left, top: rect.top - gap - height },
        { left: rect.right + gap, top: start.top }, { left: rect.left - gap - width, top: start.top },
      ]) {
        const position = inside(next.left, next.top);
        if (overlapOf(position.left, position.top) === 0) {
          slides.push({ position, side: candidate.side,
            distance: Math.hypot(position.left - candidate.raw.left, position.top - candidate.raw.top) + (candidate.fits ? 0 : 10000) });
        }
      }
    }
  }
  if (slides.length) {
    slides.sort((a, b) => a.distance - b.distance);
    return result(slides[0].position, slides[0].side);
  }

  // 3. No free spot: the placement that covers the least chrome, still inside the window.
  const fallback = candidates
    .map(candidate => ({ ...candidate, overlap: overlapOf(candidate.clamped.left, candidate.clamped.top) }))
    .sort((a, b) => (a.overlap - b.overlap) || (Number(b.fits) - Number(a.fits)))[0];
  return result(fallback.clamped, fallback.side);
}
