// Umbau U5b3: styles of an object's handles on the page (rotate zones and handle, resize handles of a text frame, the
// room a page leaves) and of a rotated text's content. Moved verbatim out of pdf-tools-shell.jsx.
import { pageDimensions, textAxisMetrics } from '../model/source-edit-commands.js';
import { quadIsAxisAligned, textQuadForDisplayRect } from '../model/text-frame-geometry.js';

export function orientedTextContentStyle(textLike = {}, zoom = 1) {
  const axis = textAxisMetrics(textLike);
  const width = Math.max(1, axis.inlineSize * zoom);
  const height = Math.max(1, axis.blockSize * zoom);
  if (Math.abs(axis.angle) < 0.01) {
    return { width, height };
  }
  const cos = Math.cos(axis.angle);
  const sin = Math.sin(axis.angle);
  const corners = [
    { x: 0, y: 0 },
    { x: cos * width, y: sin * width },
    { x: cos * width - sin * height, y: sin * width + cos * height },
    { x: -sin * height, y: cos * height },
  ];
  const minX = Math.min(...corners.map(point => point.x));
  const minY = Math.min(...corners.map(point => point.y));
  return {
    width,
    height,
    transformOrigin: 'top left',
    transform: `matrix(${cos}, ${sin}, ${-sin}, ${cos}, ${-minX}, ${-minY})`,
  };
}

// The mouse's rotate zones sit just outside the frame's own corners (PDF-A16): on a turned frame, not on the upright
// box around it. Corner order of the quad: [bl, br, tr, tl].
export function quadRotateZoneStyles(points = [], width = 1, height = 1) {
  if (points.length !== 4) return null;
  const centroid = points.reduce((sum, point) => ({ x: sum.x + Number(point.x) / 4, y: sum.y + Number(point.y) / 4 }), { x: 0, y: 0 });
  const zone = point => {
    // Outward along the corner's diagonal, in CSS pixels (the zone does not scale with the page).
    let nx = Number(point.x) - centroid.x;
    let ny = Number(point.y) - centroid.y;
    const length = Math.hypot(nx, ny) || 1;
    nx /= length;
    ny /= length;
    return {
      left: `${(Number(point.x) / Math.max(0.000001, Number(width || 1))) * 100}%`,
      top: `${(Number(point.y) / Math.max(0.000001, Number(height || 1))) * 100}%`,
      right: 'auto',
      bottom: 'auto',
      transform: `translate(-50%, -50%) translate(${(nx * 15).toFixed(2)}px, ${(ny * 15).toFixed(2)}px)`,
    };
  };
  return { nw: zone(points[3]), ne: zone(points[2]), se: zone(points[1]), sw: zone(points[0]) };
}

// Rotate zones of turned text sit at the corners of its turned frame (textQuadForDisplayRect: [nw, ne, se, sw]).
export function textRotateZoneStyles(textLike = {}) {
  const quad = textQuadForDisplayRect(textLike);
  if (!quad || quadIsAxisAligned(quad)) return null;
  const x = Number(textLike.x || 0);
  const y = Number(textLike.y || 0);
  const local = quad.map(point => ({ x: Number(point.x) - x, y: Number(point.y) - y }));
  return quadRotateZoneStyles([local[3], local[2], local[1], local[0]], Number(textLike.w || 1), Number(textLike.h || 1));
}

// Distance from a frame edge to the rotate handle centre (matches the upright
// default: top -54px with a 44px handle).
export const ROTATE_HANDLE_EDGE_DISTANCE = 32;

// Places the rotate handle above the midpoint of a frame's (possibly rotated)
// top edge, pushed outwards along the edge normal and turned with the frame.
export function rotateHandleStyleForTopEdge(start, end, centroid, extra = 0) {
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  let nx = mid.x - centroid.x;
  let ny = mid.y - centroid.y;
  const length = Math.hypot(nx, ny);
  if (!(length > 0.0001)) return undefined;
  nx /= length;
  ny /= length;
  const angle = Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
  return {
    left: mid.x,
    top: mid.y,
    right: 'auto',
    bottom: 'auto',
    transform: `translate(-50%, -50%) translate(${(nx * (ROTATE_HANDLE_EDGE_DISTANCE + extra)).toFixed(2)}px, ${(ny * (ROTATE_HANDLE_EDGE_DISTANCE + extra)).toFixed(2)}px) rotate(${angle.toFixed(2)}deg)`,
  };
}

export function textRotateHandleStyle(textLike = {}, zoom = 1) {
  const quad = textQuadForDisplayRect(textLike);
  if (!quad || quad.length !== 4) return undefined;
  const local = quad.map(point => ({
    x: (Number(point.x) - Number(textLike.x || 0)) * zoom,
    y: (Number(point.y) - Number(textLike.y || 0)) * zoom,
  }));
  if (local.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return undefined;
  // Upright frames keep the stylesheet default.
  if (Math.abs(local[1].y - local[0].y) < 0.5 && local[1].x > local[0].x) return undefined;
  const centroid = local.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
  return rotateHandleStyleForTopEdge(local[0], local[1], centroid);
}

// The text frame is drawn TEXT_FRAME_GAP_PX outside the glyph box (PDF-A16 review: the line must not cut through the
// glyphs); its corner handles sit exactly on the corners of that drawn frame.
const TEXT_FRAME_GAP_PX = 4.75;

// The page surface clips its overlays (overflow: clip), so a resize handle drawn outside an object vanished at the
// page edge and the pointer hit the page instead: a text frame, shape, image or new text box at the right edge could
// not be pulled by its right corners. The object tells its handles how much room is left to each page edge (CSS px,
// may be negative); a handle then moves inward just enough to stay whole on the page and keeps its gap everywhere else
// (pdf-tools-theme.css, --oo-pdf-room-*).
export function pageRoomStyle(box, page, zoom = 1) {
  if (!page) return {};
  const size = pageDimensions(page);
  const pageWidth = Number(size.width) * zoom;
  const pageHeight = Number(size.height) * zoom;
  const [left, top, width, height] = [box?.left, box?.top, box?.width, box?.height].map(Number);
  if (![pageWidth, pageHeight, left, top, width, height].every(Number.isFinite)) return {};
  return pageRoomVars({ left, top, right: pageWidth - left - width, bottom: pageHeight - top - height });
}

export const PAGE_ROOM_SIDES = Object.freeze(['left', 'top', 'right', 'bottom']);

// The CSS variables for an object's room to each page edge (CSS px). The draft runtime writes the same values while a
// gesture moves or resizes the object, so its handles follow the edge before React publishes the result.
export function pageRoomVars(room) {
  const px = value => `${Math.round(value * 100) / 100}px`;
  return Object.fromEntries(PAGE_ROOM_SIDES.map(side => [`--oo-pdf-room-${side}`, px(Number(room?.[side]) || 0)]));
}

// Which resize handles an upright object shows. A one-line text box is shorter than its corner handles need: its side
// handles sat on or right next to the corners (NE over E with a mouse once it is shorter than ~22 px), and an object
// hanging over the page edge has its far corners pulled onto the page (pageRoomStyle), onto its near corners when only a
// sliver is left on the page. Like Acrobat and PDF-XChange for small annotations, a handle that would touch another one
// is left out: a corner on the page first, then a corner pulled in from beyond the edge, then the side handles; a
// handle whose middle lies beyond the page edge goes too. Positions follow pdf-tools-theme.css (the handle sits
// `--oo-pdf-handle-out` outside the box, pulled in at a page edge; side handles at the middle of their side).
const RESIZE_HANDLE_SIZE = { fine: 10, coarse: 12 };
const RESIZE_HANDLE_OUT = { fine: 6, coarse: 9 };
const RESIZE_HANDLE_GAP = 2;

export function visibleResizeHandles(handles, box, page, zoom = 1, { coarse = false } = {}) {
  const list = Array.isArray(handles) ? handles : [];
  const width = Number(box?.width);
  const height = Number(box?.height);
  if (!(width > 0) || !(height > 0)) return list;
  const size = pageDimensions(page || {});
  const pageWidth = Number(size?.width) * zoom;
  const pageHeight = Number(size?.height) * zoom;
  const left = Number(box?.left);
  const top = Number(box?.top);
  const known = [pageWidth, pageHeight, left, top].every(Number.isFinite) && pageWidth > 0 && pageHeight > 0;
  const room = known
    ? { left, top, right: pageWidth - left - width, bottom: pageHeight - top - height }
    : { left: Infinity, top: Infinity, right: Infinity, bottom: Infinity };
  return visibleResizeHandlesInRoom(list, width, height, room, { coarse });
}

// The same choice from the object's size and its room to each page edge (CSS px, as pageRoomStyle writes it): the draft
// runtime makes it again on every frame of a gesture.
export function visibleResizeHandlesInRoom(handles, width, height, room, { coarse = false } = {}) {
  const list = Array.isArray(handles) ? handles : [];
  if (!(width > 0) || !(height > 0)) return list;
  // Wholly beside the page (only from a file, the inspector or the keyboard: a move keeps a grab area on the page) no
  // handle is near its corner; any shown would sit on the page edge across from it, swapped.
  if (Math.max(0, -room.left) >= Math.min(width, width + room.right) ||
    Math.max(0, -room.top) >= Math.min(height, height + room.bottom)) return [];
  const grip = coarse ? RESIZE_HANDLE_SIZE.coarse : RESIZE_HANDLE_SIZE.fine;
  const out = coarse ? RESIZE_HANDLE_OUT.coarse : RESIZE_HANDLE_OUT.fine;
  const xOf = handle => handle.includes('w') ? -Math.min(out, room.left) + grip / 2
    : handle.includes('e') ? width + Math.min(out, room.right) - grip / 2 : width / 2;
  const yOf = handle => handle.startsWith('n') ? -Math.min(out, room.top) + grip / 2
    : handle.startsWith('s') ? height + Math.min(out, room.bottom) - grip / 2 : height / 2;
  // The corner itself (or a side's middle) on the page, in box px.
  const pointOnPage = (x, y) => x >= -room.left && x <= width + room.right && y >= -room.top && y <= height + room.bottom;
  const at = handle => ({
    x: handle.includes('w') ? 0 : handle.includes('e') ? width : width / 2,
    y: handle.startsWith('n') ? 0 : handle.startsWith('s') ? height : height / 2,
  });
  const rank = handle => handle.length !== 2 ? 2 : pointOnPage(at(handle).x, at(handle).y) ? 0 : 1;
  const placed = list.map((handle, index) => ({ handle, index, x: xOf(handle), y: yOf(handle), rank: rank(handle) }));
  const kept = [];
  for (const item of [...placed].sort((a, b) => a.rank - b.rank || a.index - b.index)) {
    // A handle is pulled onto the page only across its own edge: one whose middle stays beyond the page (a side
    // handle's along its side, any handle of an object wholly beside the page) is clipped away.
    if (!pointOnPage(item.x, item.y)) continue;
    const touches = kept.some(other => Math.abs(other.x - item.x) < grip + RESIZE_HANDLE_GAP &&
      Math.abs(other.y - item.y) < grip + RESIZE_HANDLE_GAP);
    if (!touches) kept.push(item);
  }
  return kept.sort((a, b) => a.index - b.index).map(item => item.handle);
}

/**
 * The handles of a drawn shape: its corners, and the middle of every side long enough that the shape can still be grabbed
 * between them (a finger takes 44 px around a handle, so on a small shape the side handles covered all of it and a drag
 * resized instead of moving).
 */
export function shapeResizeHandles(width, height, { coarse = false } = {}) {
  const room = coarse ? 132 : 36;
  return ['nw', ...(width >= room ? ['n'] : []), 'ne', ...(height >= room ? ['e'] : []), 'se', ...(width >= room ? ['s'] : []), 'sw',
    ...(height >= room ? ['w'] : [])];
}

// The resize handles an upright object renders: all of them, those visibleResizeHandles leaves out marked hidden
// (data-page-edge, pdf-tools-theme.css). The draft runtime shows and hides them while a gesture moves the object past
// or back from the edge, so every handle has to be there from the start.
export function pageEdgeResizeHandles(handles, box, page, zoom = 1, options = {}) {
  const list = Array.isArray(handles) ? handles : [];
  const shown = new Set(visibleResizeHandles(list, box, page, zoom, options));
  return list.map(handle => ({ handle, pageEdge: shown.has(handle) ? 'shown' : 'hidden' }));
}

export function textResizeHandleStyle(textLike = {}, handle = '', zoom = 1) {
  const quad = textQuadForDisplayRect(textLike);
  if (!quad) return undefined;
  const index = { nw: 0, ne: 1, se: 2, sw: 3 }[handle];
  const point = quad[index];
  if (!point) return undefined;
  let padX = 0;
  let padY = 0;
  const inline = { x: quad[1].x - quad[0].x, y: quad[1].y - quad[0].y };
  const block = { x: quad[3].x - quad[0].x, y: quad[3].y - quad[0].y };
  const inlineLength = Math.hypot(inline.x, inline.y);
  const blockLength = Math.hypot(block.x, block.y);
  if (inlineLength > 0 && blockLength > 0) {
    const inlineSign = handle === 'ne' || handle === 'se' ? 1 : -1;
    const blockSign = handle === 'se' || handle === 'sw' ? 1 : -1;
    padX = TEXT_FRAME_GAP_PX * (inlineSign * inline.x / inlineLength + blockSign * block.x / blockLength);
    padY = TEXT_FRAME_GAP_PX * (inlineSign * inline.y / inlineLength + blockSign * block.y / blockLength);
  }
  const angle = Math.atan2(inline.y, inline.x) * 180 / Math.PI;
  // Stay on the page (pageRoomStyle): between the half handle past the page's left/top edge and before its
  // right/bottom edge, measured from this frame's box.
  const half = 'var(--oo-pdf-text-handle-half, 5px)';
  const onPage = (value, near, far) =>
    `clamp(calc(${half} - var(${near}, 999px)), ${value}px, calc(100% + var(${far}, 999px) - ${half}))`;
  return {
    left: onPage((point.x - Number(textLike.x || 0)) * zoom + padX, '--oo-pdf-room-left', '--oo-pdf-room-right'),
    top: onPage((point.y - Number(textLike.y || 0)) * zoom + padY, '--oo-pdf-room-top', '--oo-pdf-room-bottom'),
    right: 'auto',
    bottom: 'auto',
    transform: `translate(-50%, -50%) rotate(${angle.toFixed(2)}deg)`,
  };
}
