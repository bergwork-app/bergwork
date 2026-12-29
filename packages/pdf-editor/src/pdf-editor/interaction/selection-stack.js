// Objects stacked at one point (PDF-A17). The editor's page objects are DOM nodes with `data-selection-key`; the stack
// at a point is every such node under it, topmost first, plus a page-sized plan image or scan at the bottom (it takes
// no clicks with a mouse, so it is not hit-tested: it is added by geometry). The chip, the phone card, Alt+click and the
// Alt preview all read the stack from here.

import { t as tr } from '../i18n.js';
import { hasShapeText, shapeTextFrame } from '../model/shape-text.js';

/** Page-sized background (a scanned plan, a plan image) that a click never selects with a mouse. */
export const PAGE_BACKGROUND_SELECTOR = '.oo-pdf-imagebox.is-full-page-object, .oo-pdf-native-object.is-full-page-object:not(.type-path)';

const OWNER_SELECTOR = '[data-selection-key]';

function isHandle(node) {
  return Boolean(node.closest?.('.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-zone, .oo-pdf-arrow-endpoint, .oo-pdf-path-edit-trigger'));
}

function contains(rect, x, y) {
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * Selection nodes under a viewport point inside `root`, topmost first. A selected node is raised above the others
 * while selected; `order` (keys from an earlier read at the same point) keeps the paint order stable.
 */
export function stackNodesAt(x, y, { root = null, doc = globalThis.document } = {}) {
  if (!doc || !Number.isFinite(x) || !Number.isFinite(y)) return [];
  const seen = new Set();
  const nodes = [];
  for (const hit of doc.elementsFromPoint(x, y)) {
    if (isHandle(hit) && !hit.closest(OWNER_SELECTOR)) continue;
    const owner = hit.closest?.(OWNER_SELECTOR);
    if (!owner || seen.has(owner) || (root && !root.contains(owner))) continue;
    if (owner.classList.contains('oo-pdf-multi-selection')) continue;
    seen.add(owner);
    nodes.push(owner);
  }
  // Backgrounds take no pointer events with a mouse; they are found by their box, under everything else.
  const scope = root || doc;
  const sheet = nodes[0]?.closest?.('.oo-pdf-sheet') ||
    [...doc.elementsFromPoint(x, y)].map(node => node.closest?.('.oo-pdf-sheet')).find(Boolean);
  for (const background of (sheet || scope).querySelectorAll?.(PAGE_BACKGROUND_SELECTOR) || []) {
    if (seen.has(background) || !background.matches(OWNER_SELECTOR)) continue;
    if (!contains(background.getBoundingClientRect(), x, y)) continue;
    seen.add(background);
    nodes.push(background);
  }
  return nodes;
}

/** Keeps the order of `previous` keys when the same objects are read again (the selected one is raised meanwhile). */
export function stableStackKeys(keys = [], previous = []) {
  if (previous.length !== keys.length || !keys.every(key => previous.includes(key))) return keys;
  return previous;
}

const TYPE_RULES = [
  { match: node => node.classList.contains('oo-pdf-textbox'), type: 'Text', icon: 'type' },
  { match: node => node.classList.contains('oo-pdf-imagebox'), type: 'Image', icon: 'image' },
  { match: node => node.getAttribute('data-object-type') === 'image', type: 'Image', icon: 'image' },
  { match: node => node.getAttribute('data-object-type') === 'text', type: 'Text', icon: 'type' },
  { match: node => node.getAttribute('data-object-type') === 'form', type: 'Group', icon: 'boxes' },
  { match: node => node.classList.contains('is-simple-line'), type: 'Line', icon: 'minus' },
  { match: node => node.getAttribute('data-object-type') === 'path', type: 'Shape', icon: 'shapes' },
  { match: node => node.classList.contains('oo-pdf-object'), type: 'Comment or markup', icon: 'sticky-note' },
];

const MM_PER_PT = 25.4 / 72;
const mm = points => {
  const value = points * MM_PER_PT;
  return value >= 100 ? `${Math.round(value)}` : `${Math.round(value * 10) / 10}`;
};
const size = (w, h) => `${mm(w)} × ${mm(h)} mm`;

/**
 * What a path is, from its own geometry (design review: never just "Shape"): Line, Polyline, Curve, Rectangle,
 * Area/Polygon, Round shape, or Shape with n parts; its length or size in paper millimetres. Units: page points.
 */
export function describePathGeometry(d = '', { filled = false } = {}) {
  const lines = svgPathPolylines(d);
  const curved = /[Cc]/.test(d);
  if (!lines.length) return { name: 'Shape', detail: '' };
  const xs = lines.flatMap(line => line.points.map(point => point.x));
  const ys = lines.flatMap(line => line.points.map(point => point.y));
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  const length = lines.reduce((sum, line) => sum + line.points.reduce((acc, point, index) =>
    index ? acc + Math.hypot(point.x - line.points[index - 1].x, point.y - line.points[index - 1].y) : 0, 0), 0);
  if (lines.length > 1) {
    const open = lines.every(line => !line.closed && line.points.length <= 2);
    return { name: open ? `${lines.length} lines` : `Shape, ${lines.length} parts`, detail: size(w, h) };
  }
  const [line] = lines;
  const points = line.points.filter((point, index) => index === 0 ||
    Math.hypot(point.x - line.points[index - 1].x, point.y - line.points[index - 1].y) > 1e-6);
  const closed = line.closed || (points.length > 2 && Math.hypot(points[0].x - points.at(-1).x, points[0].y - points.at(-1).y) < 1e-3);
  const corners = closed && Math.hypot(points[0].x - points.at(-1).x, points[0].y - points.at(-1).y) < 1e-3 ? points.slice(0, -1) : points;
  if (!closed) {
    if (corners.length === 2 && !curved) return { name: 'Line', detail: `${mm(length)} mm` };
    return { name: curved ? 'Curve' : 'Polyline', detail: `${mm(length)} mm` };
  }
  if (curved) return { name: 'Round shape', detail: size(w, h) };
  if (corners.length === 4) {
    const right = corners.every((point, index) => {
      const a = corners[(index + 3) % 4];
      const b = corners[(index + 1) % 4];
      const u = { x: a.x - point.x, y: a.y - point.y };
      const v = { x: b.x - point.x, y: b.y - point.y };
      return Math.abs(u.x * v.x + u.y * v.y) <= 0.02 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y);
    });
    if (right) {
      // Width first: the side that runs more across the page.
      const a = { x: corners[1].x - corners[0].x, y: corners[1].y - corners[0].y };
      const b = { x: corners[2].x - corners[1].x, y: corners[2].y - corners[1].y };
      const [across, down] = Math.abs(a.x) >= Math.abs(b.x) ? [a, b] : [b, a];
      return { name: 'Rectangle', detail: size(Math.hypot(across.x, across.y), Math.hypot(down.x, down.y)) };
    }
  }
  return { name: filled ? 'Area' : 'Polygon', detail: size(w, h) };
}

function svgViewBox(svg) {
  const box = svg?.viewBox?.baseVal;
  return box && box.width > 0 && box.height > 0 ? { w: box.width, h: box.height } : null;
}

export const lineLabel = text => `“${text.trim().slice(0, 60)}”`;

/** What the stack list, the chip and the card show for one node: name, details, an outline preview, its colours. */
export function stackEntry(node) {
  const key = node?.getAttribute?.('data-selection-key') || '';
  const rule = TYPE_RULES.find(candidate => { try { return candidate.match(node); } catch { return false; } }) ||
    { type: 'Object', icon: 'shapes' };
  const background = Boolean(node?.classList?.contains('is-full-page-object'));
  const stroke = node?.getAttribute?.('data-stroke-color') || '';
  const fill = node?.getAttribute?.('data-fill-color') || '';
  const strokeWidth = Number(node?.getAttribute?.('data-path-stroke-width'));
  let label = (node?.getAttribute?.('aria-label') || node?.getAttribute?.('title') || '').trim();
  const details = [];
  let preview = null;
  const text = label.match(/^PDF text:\s*(.*)$/s);
  if (text) {
    label = lineLabel(text[1]);
    const font = node.getAttribute('data-embedded-font') || '';
    const fontSize = Number(node.getAttribute('data-font-size'));
    details.push(tr("Text"), [font, Number.isFinite(fontSize) && fontSize > 0 ? `${Math.round(fontSize * 10) / 10} pt` : ''].filter(Boolean).join(' '));
  } else if (node?.getAttribute?.('data-object-type') === 'path') {
    const line = node.querySelector(':scope > .oo-pdf-line-hit line');
    const path = node.querySelector(':scope > .oo-pdf-native-path-hit path');
    if (line) {
      const at = name => Number(line.getAttribute(name)) || 0;
      const sheet = node.closest('.oo-pdf-sheet');
      const pageWidth = Number(sheet?.getAttribute('data-page-width'));
      const zoom = sheet && pageWidth > 0 ? sheet.offsetWidth / pageWidth : 0;
      const px = Math.hypot(at('x2') - at('x1'), at('y2') - at('y1'));
      label = tr("Line");
      if (zoom > 0) details.push(`${mm(px / zoom)} mm`);
      const minX = Math.min(at('x1'), at('x2'));
      const minY = Math.min(at('y1'), at('y2'));
      preview = { d: `M ${at('x1') - minX} ${at('y1') - minY} L ${at('x2') - minX} ${at('y2') - minY}`,
        w: Math.max(1, Math.abs(at('x2') - at('x1'))), h: Math.max(1, Math.abs(at('y2') - at('y1'))) };
    } else if (path) {
      const d = path.getAttribute('d') || '';
      const geometry = describePathGeometry(d, { filled: Boolean(fill) });
      label = geometry.name;
      if (geometry.detail) details.push(geometry.detail);
      const box = svgViewBox(path.ownerSVGElement);
      if (box) preview = { d, w: box.w, h: box.h };
    } else {
      label = rule.type;
    }
    if (Number.isFinite(strokeWidth) && strokeWidth > 0 && stroke) details.push(`${Math.round(strokeWidth * 100) / 100} pt`);
  } else {
    if (!label) label = rule.type;
    if (label !== rule.type) details.push(rule.type);
    // Images, groups and comments: their size on paper.
    const sheet = node?.closest?.('.oo-pdf-sheet');
    const pageWidth = Number(sheet?.getAttribute('data-page-width'));
    const zoom = sheet && pageWidth > 0 ? sheet.offsetWidth / pageWidth : 0;
    if (zoom > 0 && node.offsetWidth && node.offsetHeight) details.push(size(node.offsetWidth / zoom, node.offsetHeight / zoom));
  }
  if (!label) label = rule.type;
  const note = background ? (rule.type === 'Image' ? tr("page image") : tr("whole page")) : '';
  return {
    key, label, type: details.filter(Boolean).filter(part => part !== label).join(' · '), icon: rule.icon, note, background,
    preview: preview ? { ...preview, stroke: stroke || '', fill: fill || '' } : null,
    swatch: stroke || fill || '',
  };
}

/** The next index for Alt+click: down the stack (Shift: up), wrapping around. */
export function cycleIndex(length, current, step = 1) {
  if (!(length > 0)) return -1;
  if (!(current >= 0)) return step < 0 ? length - 1 : 0;
  return ((current + step) % length + length) % length;
}

/** A point on a page as fractions of the page box, so a stack survives scrolling and zooming. */
export function pagePointFor(node, x, y) {
  const sheet = node?.closest?.('.oo-pdf-sheet');
  const rect = sheet?.getBoundingClientRect?.();
  if (!rect?.width || !rect?.height) return null;
  return { sheet, fx: (x - rect.left) / rect.width, fy: (y - rect.top) / rect.height };
}

export function screenPointFor(point) {
  const rect = point?.sheet?.isConnected ? point.sheet.getBoundingClientRect() : null;
  if (!rect?.width) return null;
  return { x: rect.left + point.fx * rect.width, y: rect.top + point.fy * rect.height };
}

/** Marks one node as the stack preview (list row under the pointer, Alt held); returns a function that clears it. */
export function previewStackNode(node, { blink = false } = {}) {
  if (!node) return () => {};
  node.classList.add('is-stack-preview');
  if (blink) node.classList.add('is-stack-blink');
  return () => node.classList.remove('is-stack-preview', 'is-stack-blink');
}

/** Selects a stack node the way a click on it would, without a click: focus selects every page object. */
export function selectStackNode(node, point = null) {
  if (!node?.isConnected) return false;
  if (typeof node.focus === 'function' && node.tabIndex >= 0) {
    // Focus selects; a node that kept focus after the selection moved on must lose it first to fire again.
    if (node.ownerDocument?.activeElement === node) node.blur();
    node.pdfPickedAlone = true;
    try { node.focus({ preventScroll: true }); } finally { delete node.pdfPickedAlone; }
    return true;
  }
  const at = point || (() => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })();
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y,
      pointerId: 1, isPrimary: true, button: 0, pointerType: 'mouse' }));
  }
  return true;
}

// ── One hit rule for click, hover, the stack list, Alt+click and N (PDF-A17) ─────────────────────────────────────
// Text under the pointer first: a click or double-click on a label means the label, also where it sits on a pipe, a
// dimension line or a fill (text is drawn over the page's objects; tldraw, Figma and Acrobat give text under the
// pointer the click; the line stays reachable beside the label and by Alt+click). Then, as in CAD and GIS editors, a
// line within STROKE_PX of the pointer before the inside of an area, the nearest line first; among areas the smallest
// wins (of those seen there: what an opaque picture or area hides comes last, what-covers.js); objects that cover most of the page (a plan image, a scan, a sheet frame) are never the target of a click, only
// entries of the list. A line is painted linework: a stroked or unfilled path, or a filled sliver at most STROKE_PX
// wide (CAD exports draw lines that way). The edge of a filled area is no line: near it, the pointer is on the area
// (tldraw keeps its edge margin for hollow shapes). Invisible text (what a scan's recognition wrote under the picture) comes after
// every text that is seen, whatever its size. A text box the user wrote lies over the page: a press on it means the box, also where a
// smaller text of the page runs under it, and of several boxes the topmost (PowerPoint).

// A shape the user drew (rectangle, ellipse, line, arrow, drawing) lies over the page's text as in PowerPoint: a press on
// its own ink, its outline within INK_PX or its fill, means the shape, also where text runs under it. Beside the ink
// the rule above holds, so text inside an unfilled rectangle stays one click away (Rückmeldung 2026-12-22). A text box that
// lies over the shape (an annotation painted after it) is on top of that ink: a press on it means the text box.
// A redaction mark is ink all over: it hides the text it lies on. Delete on it took that line away and left the mark.

export const STROKE_PX = 6;
export const INK_PX = 3;

/** Areas within this ratio count as one size: the topmost of them wins (two copies of one object, sub-pixel boxes). */
export const SAME_SIZE_RATIO = 1.05;

const byPaint = (a, b) => (a.paint ?? 0) - (b.paint ?? 0);

function bySizeThenPaint(list) {
  const sorted = [...list].sort((a, b) => (a.area ?? Infinity) - (b.area ?? Infinity) || byPaint(a, b));
  const ordered = [];
  for (let start = 0; start < sorted.length;) {
    const limit = (sorted[start].area ?? Infinity) * SAME_SIZE_RATIO;
    let end = start + 1;
    while (end < sorted.length && (sorted[end].area ?? Infinity) <= limit) end += 1;
    ordered.push(...sorted.slice(start, end).sort(byPaint));
    start = end;
  }
  return ordered;
}

/**
 * Orders hit candidates: `{ key, paint, stroke, text, own, distance, area, background }` (`paint`: 0 = topmost painted; `own`: written here).
 * Returns a new array: Comment markers (icons above the page) and drawn shapes hit on their ink by paint, own text boxes by paint, the page's text by size, then strokes by distance, then
 * the other areas by size (sizes within SAME_SIZE_RATIO of each other by paint order), then backgrounds; paint order
 * breaks ties. `layer`: the place in the paint order of the page's annotations (higher: above); page text has none and
 * lies under every drawn shape.
 */
export function rankStackCandidates(candidates = []) {
  const markers = candidates.filter(candidate => !candidate.background && candidate.marker).sort(byPaint);
  const inked = candidates.filter(candidate => !candidate.background && !candidate.marker && candidate.ink).sort(byPaint);
  const objects = candidates.filter(candidate => !candidate.background && !candidate.marker && !candidate.ink);
  const strokes = objects.filter(candidate => !candidate.text && candidate.stroke)
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0) || byPaint(a, b));
  const over = candidate => inked.findIndex(shape => (candidate.layer ?? 0) > (shape.layer ?? 0));
  const written = objects.filter(candidate => candidate.text);
  const texts = [
    ...written.filter(candidate => candidate.own).sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0) || byPaint(a, b)),
    ...[false, true].flatMap(invisible => bySizeThenPaint(written.filter(candidate => !candidate.own && Boolean(candidate.invisible) === invisible))),
  ];
  const raised = texts.filter(candidate => over(candidate) >= 0);
  return [
    ...markers,
    ...inked.flatMap((shape, index) => [...raised.filter(candidate => over(candidate) === index), shape]),
    ...texts.filter(candidate => !raised.includes(candidate)),
    ...strokes,
    ...bySizeThenPaint(objects.filter(candidate => !candidate.text && !candidate.stroke)),
    ...candidates.filter(candidate => candidate.background).sort(byPaint),
  ];
}

/** The object a click selects: the first ranked candidate that is seen there and no page background (or null). */
export function clickTarget(ranked = []) {
  return ranked.find(candidate => !candidate.background && !candidate.hidden) || null;
}

/** Whether only hidden objects lie at the point (behind a picture that cannot be selected itself): a click takes none. */
export const onlyHidden = (ranked = []) => !clickTarget(ranked) && ranked.some(candidate => candidate.hidden);

/**
 * XC-6: whether the click target at a point stays the same in any paint order of its candidates. Before a dense page is
 * inspected, only the objects under a click are on it (a hit inspection), painted in another order than the whole page
 * would be (their layer ranks are not known yet); the hit rule uses paint only to break ties, so a target that wins
 * without one is the target the whole page gives.
 */
export function clickTargetWithoutPaint(ranked = []) {
  const target = clickTarget(ranked);
  if (!target) return true;
  const kind = candidate => (candidate.ink ? 'ink' : candidate.text ? (candidate.invisible ? 'invisible text' : 'text') : candidate.stroke ? 'stroke' : 'fill');
  const rivals = ranked.filter(candidate => candidate !== target && !candidate.background && !candidate.hidden && kind(candidate) === kind(target));
  if (kind(target) === 'ink') return !rivals.length;
  if (kind(target) === 'stroke') return rivals.every(candidate => (candidate.distance ?? 0) > (target.distance ?? 0));
  return rivals.every(candidate => (candidate.area ?? Infinity) > (target.area ?? Infinity) * SAME_SIZE_RATIO);
}

/** Subpaths of an SVG path (M/L/C/Z) as polylines through their anchors. */
export function svgPathPolylines(d = '') {
  const tokens = String(d).match(/[MLCZmlcz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
  const lines = [];
  let current = null;
  let command = 'M';
  let numbers = [];
  const flush = () => {
    const take = command === 'C' ? 6 : 2;
    while (numbers.length >= take) {
      const chunk = numbers.splice(0, take);
      const point = { x: chunk[take - 2], y: chunk[take - 1] };
      if (command === 'M') { current = { points: [point], closed: false }; lines.push(current); command = 'L'; }
      else if (current) current.points.push(point);
    }
  };
  for (const token of tokens) {
    if (/^[MLCZ]$/i.test(token)) {
      flush();
      command = token.toUpperCase();
      if (command === 'Z' && current) { current.closed = true; current = null; }
      numbers = [];
    } else {
      numbers.push(Number(token));
      flush();
    }
  }
  return lines;
}

function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Distance from `point` to the polylines, the area they enclose (closed or filled subpaths) and the length of their
 * outline (with the closing edges of areas), in the same units.
 */
export function polylineMetrics(lines = [], point) {
  let distance = Infinity;
  let area = 0;
  let perimeter = 0;
  for (const line of lines) {
    const pts = line.points;
    for (let i = 1; i < pts.length; i += 1) {
      distance = Math.min(distance, segmentDistance(point, pts[i - 1], pts[i]));
      perimeter += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    if (pts.length === 1) distance = Math.min(distance, Math.hypot(point.x - pts[0].x, point.y - pts[0].y));
    if (line.closed && pts.length > 2) distance = Math.min(distance, segmentDistance(point, pts[pts.length - 1], pts[0]));
    if (pts.length > 2) {
      let sum = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        sum += a.x * b.y - b.x * a.y;
      }
      area += Math.abs(sum) / 2;
      perimeter += Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y);
    }
  }
  return { distance, area, perimeter };
}

/**
 * Whether a path's outline is linework a click within STROKE_PX may take: a stroked path, an unfilled path, or a filled
 * sliver (its mean width, 2 · area / outline, at most STROKE_PX). `metrics` from polylineMetrics in screen pixels.
 */
export function pathOutlineIsLine({ stroked = false, filled = false } = {}, { area = 0, perimeter = 0 } = {}) {
  if (stroked || !filled) return true;
  return perimeter > 0 && (2 * area) / perimeter <= STROKE_PX;
}

/** Text the pointer can be on: PDF text, a native text object, a text comment. */
// A Comment marker is an icon drawn above the page content, not a page object under it.
function isMarkerNode(node) {
  return node.classList.contains('oo-pdf-object') && node.classList.contains('type-comment');
}

const isRedactionMark = node => node.classList.contains('type-redact');

function isTextNode(node) {
  return node.classList.contains('oo-pdf-textbox') || node.getAttribute('data-object-type') === 'text' ||
    (node.classList.contains('oo-pdf-object') && node.classList.contains('type-text'));
}

/** The outline of a drawn shape in page points (its own box unturned), or null for anything else. */
function drawnShapeOutline(shape) {
  const x = Number(shape.x || 0), y = Number(shape.y || 0), w = Number(shape.w || 0), h = Number(shape.h || 0);
  if (shape.type === 'rect') return { closed: true, points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] };
  if (shape.type === 'ellipse') {
    return { closed: true, points: Array.from({ length: 64 }, (_, index) => ({
      x: x + w / 2 + w / 2 * Math.cos(index * Math.PI / 32), y: y + h / 2 + h / 2 * Math.sin(index * Math.PI / 32) })) };
  }
  if (shape.type === 'arrow') {
    return { closed: false, points: [{ x: x + Number(shape.x1 || 0), y: y + Number(shape.y1 || 0) },
      { x: x + Number(shape.x2 ?? w), y: y + Number(shape.y2 ?? h) }] };
  }
  return shape.type === 'draw' && shape.points?.length ? { closed: false, points: shape.points } : null;
}

// The band of a shape's text: its frame's width, as high as its paragraphs at least are.
function onShapeText(shape, point) {
  if (!hasShapeText(shape)) return false;
  const frame = shapeTextFrame(shape), x = point.x - Number(shape.x || 0) - frame.x, y = point.y - Number(shape.y || 0) - frame.y;
  const height = Math.min(frame.h, shape.shapeText.text.split('\n').length * shape.shapeText.fontSize * 1.2);
  return x >= 0 && x <= frame.w && Math.abs(y - frame.h / 2) <= height / 2;
}

/** Whether `point` (page points) is on the ink a drawn shape shows: its outline within `reach`, or its fill. */
export function onShapeInk(shape, point, reach = 0) {
  const outline = shape && drawnShapeOutline(shape);
  if (!outline) return false;
  let at = point;
  const angle = shape.type === 'arrow' ? 0 : Number(shape.angle || 0);
  if (angle) {
    const cx = Number(shape.x || 0) + Number(shape.w || 0) / 2, cy = Number(shape.y || 0) + Number(shape.h || 0) / 2;
    const dx = point.x - cx, dy = point.y - cy, cos = Math.cos(angle), sin = Math.sin(angle);
    at = { x: cx + dx * cos + dy * sin, y: cy - dx * sin + dy * cos };
  }
  if (outline.closed && shape.fillEnabled === true) {
    let inside = false;
    outline.points.forEach((a, index) => {
      const b = outline.points[(index + 1) % outline.points.length];
      if ((a.y > at.y) !== (b.y > at.y) && at.x < (b.x - a.x) * (at.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    });
    if (inside) return true;
  }
  // The lines of its text count as the shape, also without a fill.
  if (outline.closed && onShapeText(shape, at)) return true;
  const width = Number(shape.strokeWidth ?? 1);
  if (shape.strokeEnabled === false || !(width > 0)) return false;
  return polylineMetrics([outline], at).distance <= width / 2 + reach;
}

/** A drawn shape's node carries its model (`pdfShape`); the page surface its size (`pdfPageSize`). */
function nodeShowsInkAt(node, point, shape = node.pdfShape) {
  const surface = node.pdfShape ? node.closest?.('.oo-pdf-page-surface') : null;
  const box = surface?.getBoundingClientRect();
  const zoom = box?.width / Number(surface?.pdfPageSize?.width);
  if (!(zoom > 0)) return false;
  return onShapeInk(shape, { x: (point.x - box.left) / zoom, y: (point.y - box.top) / zoom }, INK_PX / zoom);
}

/**
 * A press on a zone that turns the selection, but on the ink of another drawn shape: that shape gets it (a small shape
 * beside a selected one lies under the zone). Returns whether it was handed on.
 */
export function passPressToInk(event) {
  const zone = event.currentTarget;
  const point = { x: event.clientX, y: event.clientY };
  const node = zone.ownerDocument.elementsFromPoint(point.x, point.y).map(hit => hit.closest?.('.oo-pdf-object'))
    .find(hit => hit && !hit.contains(zone) && !hit.classList.contains('is-selected') && nodeShowsInkAt(hit, point));
  return Boolean(node) && handPressTo(node, event);
}

/**
 * A press on the selected drawn shape `node`, which is raised above everything while it is selected, where a text box
 * painted over it lies: the text box gets the press, as it would with the shape not selected. The shape's outline stays
 * its own (coordinator 2026-12-23: only the handles and the edge of the selected shape go first).
 */
export function passPressToTextOver(event, node) {
  if (!node?.pdfShape || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (nodeShowsInkAt(node, { x: event.clientX, y: event.clientY }, { ...node.pdfShape, fillEnabled: false })) return false;
  const target = clickTarget(rankedStackAt(event.clientX, event.clientY, { root: node.closest('.oo-pdf-page-surface') }));
  if (!target?.text || target.node === node || target.node.classList.contains('is-selected') || !(target.layer > (Number(node.pdfPaintLayer) || 0))) return false;
  return handPressTo(target.node, event);
}

function handPressTo(node, event) {
  event.preventDefault();
  event.stopPropagation();
  const { clientX, clientY, pointerId, pointerType, isPrimary, button, buttons, shiftKey, ctrlKey, altKey, metaKey } = event;
  node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, clientX, clientY, pointerId, pointerType,
    isPrimary, button, buttons, shiftKey, ctrlKey, altKey, metaKey }));
  return true;
}

function rectArea(node) {
  const surface = node.querySelector?.(':scope > .oo-pdf-oriented-hit-surface');
  if (surface && surface.offsetWidth && surface.offsetHeight) {
    // An oriented surface is laid out unturned in CSS pixels of the unzoomed box; scale by the box's zoom.
    const box = node.getBoundingClientRect();
    const scale = node.offsetWidth ? box.width / node.offsetWidth : 1;
    return surface.offsetWidth * surface.offsetHeight * scale * scale;
  }
  const rect = node.getBoundingClientRect();
  return Math.max(1, rect.width * rect.height);
}

const polylineCache = new WeakMap();

function screenPolylines(element) {
  const d = element.getAttribute('d') || '';
  let entry = polylineCache.get(element);
  if (!entry || entry.d !== d) { entry = { d, lines: svgPathPolylines(d) }; polylineCache.set(element, entry); }
  const matrix = element.getScreenCTM?.();
  if (!matrix) return [];
  const map = point => ({ x: matrix.a * point.x + matrix.c * point.y + matrix.e, y: matrix.b * point.x + matrix.d * point.y + matrix.f });
  return entry.lines.map(line => ({ closed: line.closed, points: line.points.map(map) }));
}

/** One hit candidate for a stack node at a screen point. */
export function stackCandidate(node, point, paint = 0) {
  const key = node.getAttribute('data-selection-key') || '';
  const background = node.classList.contains('is-full-page-object');
  const line = node.querySelector(':scope > .oo-pdf-line-hit line');
  if (line) {
    const box = line.ownerSVGElement?.getBoundingClientRect();
    const a = { x: (box?.left || 0) + Number(line.getAttribute('x1')), y: (box?.top || 0) + Number(line.getAttribute('y1')) };
    const b = { x: (box?.left || 0) + Number(line.getAttribute('x2')), y: (box?.top || 0) + Number(line.getAttribute('y2')) };
    const distance = segmentDistance(point, a, b);
    return { key, node, paint, background, stroke: distance <= STROKE_PX, distance, area: 0 };
  }
  const path = node.querySelector(':scope > .oo-pdf-native-path-hit path');
  if (path) {
    const metrics = polylineMetrics(screenPolylines(path), point);
    const line = pathOutlineIsLine({
      stroked: node.hasAttribute('data-stroke-color'),
      filled: node.hasAttribute('data-fill-color') || node.classList.contains('has-interior-hit'),
    }, metrics);
    return { key, node, paint, background, stroke: line && metrics.distance <= STROKE_PX, distance: metrics.distance,
      area: Math.max(1, metrics.area) };
  }
  return { key, node, paint, background, stroke: false, ink: isRedactionMark(node) || nodeShowsInkAt(node, point), text: isTextNode(node), marker: isMarkerNode(node),
    invisible: node.classList.contains('is-invisible-text'),
    own: node.classList.contains('oo-pdf-object'), layer: Number(node.pdfPaintLayer) || 0, distance: Infinity, area: rectArea(node) };
}

// XC-7: the page's native objects can answer from data (native-object-hits.js `dataStackSource`) instead of their
// nodes; set by the shell for `?nativeOverlay=data`.
let stackDataSource = null;
export function setStackDataSource(source) {
  stackDataSource = typeof source === 'function' ? source : null;
}

// What a picture or an opaque area hides at a point (what-covers.js); set by the shell, which knows the paint order.
let hiddenSource = null;
export function setHiddenSource(source) {
  hiddenSource = typeof source === 'function' ? source : null;
}

/** Ranked candidates with the hidden ones behind the visible ones, before the page backgrounds. */
export function rankHiddenLast(ranked, hidden = []) {
  if (!hidden.length) return ranked;
  const behind = new Set(hidden);
  return [...ranked.filter(candidate => !candidate.background && !behind.has(candidate)),
    ...ranked.filter(candidate => behind.has(candidate)).map(candidate => ({ ...candidate, hidden: true })),
    ...ranked.filter(candidate => candidate.background && !behind.has(candidate))];
}

/**
 * Stack nodes at a point, ranked by the hit rule (see rankStackCandidates); each with its candidate data. What is hidden
 * there comes after what is seen, whatever its size.
 */
export function rankedStackAt(x, y, options = {}) {
  const nodes = stackNodesAt(x, y, options);
  const merged = stackDataSource ? stackDataSource(x, y, options, nodes, stackCandidate) : null;
  const ranked = rankStackCandidates(merged || nodes.map((node, paint) => stackCandidate(node, { x, y }, paint)));
  return ranked.length && hiddenSource ? rankHiddenLast(ranked, hiddenSource(x, y, options, ranked)) : ranked;
}

/** List entries for ranked candidates: paint position ("top"/"bottom") and the click's own target marked. */
export function stackEntries(ranked = [], firstKey = null, paintByKey = null) {
  // Paint order as read when the point was pressed: a selected object is raised above the others while selected.
  const paintOf = candidate => (paintByKey && Number.isFinite(paintByKey[candidate.key]) ? paintByKey[candidate.key] : candidate.paint);
  const paints = ranked.map(paintOf);
  const top = Math.min(...paints);
  const bottom = Math.max(...paints);
  // The click's target as read when the point was pressed (a selected object is raised and redrawn afterwards).
  const first = (firstKey && ranked.find(candidate => candidate.key === firstKey)) || clickTarget(ranked);
  return ranked.map(candidate => {
    const entry = stackEntry(candidate.node);
    const notes = [entry.note, candidate === first ? tr("first hit") : ''].filter(Boolean);
    const paint = paintOf(candidate);
    return { ...entry, note: notes.join(' · '), position: paint === top ? 'top' : paint === bottom ? 'bottom' : '' };
  });
}
