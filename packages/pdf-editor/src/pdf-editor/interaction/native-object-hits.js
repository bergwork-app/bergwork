// Native objects hit as data (XC-7, renderer step 6, PDF-A11). The browser used to decide which page object lies under
// the pointer: every object was a DOM node whose transparent outline (`pointer-events: visibleStroke`, the box, the
// filled inside) took the press, and the hit rule in selection-stack.js read the nodes under the point. Here the same
// decision is made from the page's inspection data: a geometry index (object-hit-index.js) finds the boxes near the
// point, and each object's hit shape (box, 10 px line, path outline, filled inside) is tested the way the browser
// tested its node. The candidates carry the hit rule's own numbers (distance, area, text, background, paint order), so
// rankStackCandidates orders them exactly as before. Units: CSS pixels of the unturned page surface (page units × zoom).
//
// A hit shape (from the shell, `nativeObjectHitShape`), page units unless noted:
//   key         selection key (`nativeObject:<sourceId>`)
//   z, order    the node's z-index and its position among the page's object nodes (paint order: z, then order)
//   x, y, w, h  the object's box; `line` a straight line's ends {a, b} (it has no box hit, only its 10 px stroke)
//   pathD       a path's outline in the box's own viewBox (0 0 max(1, w) max(1, h), stretched over the box)
//   interior    a filled path whose inside takes the press (`has-interior-hit`)
//   strokeAttr, fillAttr  the node shows a stroke/fill colour (`data-stroke-color`/`data-fill-color`)
//   quadPoints  a turned object's quad in the box's own units (0..w, 0..h): its polygon (`.oo-pdf-quad-hit-surface`,
//               stretched over the node inside its border, `pointer-events: all`, 1.5 px stroke) takes a press
//   lineLength  a straight line's length (page units): from SIMPLE_LINE_PX on screen it has no quad polygon
//   text, background, typeName

import { STROKE_PX, pathOutlineIsLine, polylineMetrics, rankHiddenLast, rankStackCandidates, svgPathPolylines } from './selection-stack.js';

/** Half the width of the transparent stroke that took a press on a path or line (CSS: stroke-width 10). */
export const HIT_STROKE_HALF_PX = 5;
/** The node's border (`.oo-pdf-native-object { border: 1px }`): its SVGs are laid out inside it. */
export const NODE_BORDER_PX = 1;
/** Nodes are at least this large (a point or a hairline still has a box to press). */
export const MIN_NODE_PX = 8;
/** Straight lines at least this long on screen are edited at their ends and have no box (`is-simple-line`). */
export const SIMPLE_LINE_PX = 24;

const finite = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** The node's border box in surface pixels, as the shell lays it out. */
export function nodeBox(shape, zoom) {
  const left = finite(shape.x) * zoom;
  const top = finite(shape.y) * zoom;
  if (shape.line) {
    return { left, top, width: Math.max(0, finite(shape.w) * zoom), height: Math.max(0, finite(shape.h) * zoom) };
  }
  return {
    left,
    top,
    width: Math.max(MIN_NODE_PX, (finite(shape.w) || MIN_NODE_PX) * zoom),
    height: Math.max(MIN_NODE_PX, (finite(shape.h) || MIN_NODE_PX) * zoom),
  };
}

function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Subpaths of an SVG path (M/L/C/Z, absolute, as the shell writes them) with every curve flattened: the browser hit
 * the true curve, not the polyline through its anchors that the hit rule's numbers use.
 */
export function flattenSvgPath(d = '', steps = 12) {
  const tokens = String(d).match(/[MLCZmlcz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
  const lines = [];
  let current = null;
  let command = 'M';
  let numbers = [];
  let last = { x: 0, y: 0 };
  let start = null;
  const flush = () => {
    const take = command === 'C' ? 6 : 2;
    while (numbers.length >= take) {
      const chunk = numbers.splice(0, take);
      if (command === 'M') {
        last = { x: chunk[0], y: chunk[1] };
        start = last;
        current = { points: [last], closed: false };
        lines.push(current);
        command = 'L';
      } else if (command === 'L') {
        last = { x: chunk[0], y: chunk[1] };
        if (!current) { current = { points: [start || last], closed: false }; lines.push(current); }
        current.points.push(last);
      } else {
        const [c1x, c1y, c2x, c2y, x, y] = chunk;
        if (!current) { current = { points: [start || last], closed: false }; lines.push(current); }
        const p0 = last;
        for (let i = 1; i <= steps; i += 1) {
          const t = i / steps;
          const u = 1 - t;
          current.points.push({
            x: u * u * u * p0.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
            y: u * u * u * p0.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y,
          });
        }
        last = { x, y };
      }
    }
  };
  for (const token of tokens) {
    if (/^[MLCZ]$/i.test(token)) {
      flush();
      command = token.toUpperCase();
      if (command === 'Z' && current) {
        current.closed = true;
        current = null;
        last = start || last;
      }
      numbers = [];
    } else {
      numbers.push(Number(token));
      flush();
    }
  }
  return lines;
}

/** Nonzero winding of the point around the subpaths (SVG's default fill rule; open subpaths fill as if closed). */
export function windingNumber(lines, point) {
  let winding = 0;
  for (const line of lines) {
    const pts = line.points;
    if (pts.length < 3) continue;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (a.y <= point.y) {
        if (b.y > point.y && (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y) > 0) winding += 1;
      } else if (b.y <= point.y && (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y) < 0) {
        winding -= 1;
      }
    }
  }
  return winding;
}

function outlineDistance(lines, point) {
  let distance = Infinity;
  for (const line of lines) {
    const pts = line.points;
    if (pts.length === 1) distance = Math.min(distance, Math.hypot(point.x - pts[0].x, point.y - pts[0].y));
    for (let i = 1; i < pts.length; i += 1) distance = Math.min(distance, segmentDistance(point, pts[i - 1], pts[i]));
    if (line.closed && pts.length > 2) distance = Math.min(distance, segmentDistance(point, pts[pts.length - 1], pts[0]));
  }
  return distance;
}

const flatCache = new Map();
const anchorCache = new Map();
const CACHE_LIMIT = 4096;
function cached(cache, d, build) {
  let entry = cache.get(d);
  if (!entry) {
    if (cache.size >= CACHE_LIMIT) cache.clear();
    entry = build(d);
    cache.set(d, entry);
  }
  return entry;
}

/**
 * Maps viewBox polylines onto the node's SVG in surface pixels. The SVG (`inset: 0`, no width or height of its own) is
 * as wide as the node inside its border and as high as its viewBox's aspect ratio makes it: one scale for both axes,
 * not the node's (at least 8 px) height.
 */
function placeLines(lines, shape, box) {
  const left = box.left + NODE_BORDER_PX;
  const top = box.top + NODE_BORDER_PX;
  const scale = Math.max(0, box.width - 2 * NODE_BORDER_PX) / Math.max(1, finite(shape.w) || 1);
  return lines.map(line => ({ closed: line.closed, points: line.points.map(p => ({ x: left + p.x * scale, y: top + p.y * scale })) }));
}

/** Whether a path's fill paints the surface point (`evenOdd`: the path's own fill rule, else nonzero). */
export function fillHolds(shape, point, zoom = 1, evenOdd = false) {
  if (!shape?.interior || !shape.pathD) return false;
  const lines = placeLines(cached(flatCache, shape.pathD, d => flattenSvgPath(d)), shape, nodeBox(shape, zoom));
  if (!evenOdd) return windingNumber(lines, point) !== 0;
  return lines.filter(line => line.points.length > 2 && pointInPolygon(line.points, point)).length % 2 === 1;
}

const inBox = (box, point) => box.width > 0 && box.height > 0 &&
  point.x >= box.left && point.x <= box.left + box.width && point.y >= box.top && point.y <= box.top + box.height;

function pointInPolygon(points, point) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Signed margin of the point in the node's quad polygon (positive inside), or null where the node has none. */
function quadMargin(shape, box, point, zoom) {
  const quad = shape.quadPoints;
  if (!Array.isArray(quad) || quad.length < 3) return null;
  if (shape.line && finite(shape.lineLength) * zoom >= SIMPLE_LINE_PX) return null;
  const left = box.left + NODE_BORDER_PX;
  const top = box.top + NODE_BORDER_PX;
  const sx = Math.max(0, box.width - 2 * NODE_BORDER_PX) / Math.max(1, finite(shape.w) || 1);
  const sy = Math.max(0, box.height - 2 * NODE_BORDER_PX) / Math.max(1, finite(shape.h) || 1);
  const points = quad.map(p => ({ x: left + finite(p.x) * sx, y: top + finite(p.y) * sy }));
  const edge = outlineDistance([{ points, closed: true }], point);
  return pointInPolygon(points, point) ? edge + QUAD_STROKE_HALF_PX : QUAD_STROKE_HALF_PX - edge;
}

/** Half the quad polygon's stroke (`stroke-width: 1.5`, non-scaling). */
export const QUAD_STROKE_HALF_PX = 0.75;

/**
 * The hit candidate of one object at a surface point, or null where its node would not have taken the press.
 * `margin`: how far (px) the point is from the edge of the hit shape (small values: a pixel's rounding can decide).
 */
export function nativeHitCandidate(shape, point, zoom = 1, { near = 0 } = {}) {
  if (!shape) return null;
  // `near` (diagnostics): also objects missed by at most this many pixels, with a negative margin.
  const box = nodeBox(shape, zoom);
  const key = shape.key;
  const background = Boolean(shape.background);
  if (shape.line) {
    const origin = { x: box.left + NODE_BORDER_PX, y: box.top + NODE_BORDER_PX };
    const a = { x: origin.x + (finite(shape.line.a.x) - finite(shape.x)) * zoom, y: origin.y + (finite(shape.line.a.y) - finite(shape.y)) * zoom };
    const b = { x: origin.x + (finite(shape.line.b.x) - finite(shape.x)) * zoom, y: origin.y + (finite(shape.line.b.y) - finite(shape.y)) * zoom };
    const distance = segmentDistance(point, a, b);
    const margin = Math.max(HIT_STROKE_HALF_PX - distance, quadMargin(shape, box, point, zoom) ?? -Infinity);
    if (margin < -near) return null;
    return { key, background, stroke: distance <= STROKE_PX, distance, area: 0, margin };
  }
  if (shape.typeName === 'path' && shape.pathD) {
    const flat = placeLines(cached(flatCache, shape.pathD, d => flattenSvgPath(d)), shape, box);
    const edge = outlineDistance(flat, point);
    let margin = HIT_STROKE_HALF_PX - edge;
    if (shape.interior && windingNumber(flat, point) !== 0) margin = Math.max(margin, edge);
    margin = Math.max(margin, quadMargin(shape, box, point, zoom) ?? -Infinity);
    if (margin < -near) return null;
    const metrics = polylineMetrics(placeLines(cached(anchorCache, shape.pathD, d => svgPathPolylines(d)), shape, box), point);
    const line = pathOutlineIsLine({ stroked: Boolean(shape.strokeAttr), filled: Boolean(shape.fillAttr || shape.interior) }, metrics);
    return { key, background, stroke: line && metrics.distance <= STROKE_PX, distance: metrics.distance,
      area: Math.max(1, metrics.area), margin };
  }
  if (shape.typeName === 'path') {
    const margin = quadMargin(shape, box, point, zoom);
    if (margin === null || margin < -near) return null;
    // A path without an outline of its own: its node's box measures it, like any other object.
    return { key, background, stroke: false, text: false, distance: Infinity, area: Math.max(1, box.width * box.height), margin };
  }
  const turned = quadMargin(shape, box, point, zoom);
  if (turned !== null) {
    if (turned < -near) return null;
    return { key, background, stroke: false, text: Boolean(shape.text), distance: Infinity,
      area: Math.max(1, box.width * box.height), margin: turned };
  }
  if (shape.quad) return null;
  if (!(box.width > 0 && box.height > 0)) return null;
  const dx = Math.max(box.left - point.x, 0, point.x - box.left - box.width);
  const dy = Math.max(box.top - point.y, 0, point.y - box.top - box.height);
  const margin = inBox(box, point)
    ? Math.min(point.x - box.left, box.left + box.width - point.x, point.y - box.top, box.top + box.height - point.y)
    : -Math.hypot(dx, dy);
  if (margin < -near) return null;
  return { key, background, stroke: false, text: Boolean(shape.text), distance: Infinity,
    area: Math.max(1, box.width * box.height), margin };
}

/**
 * The objects whose nodes would have taken a press at a surface point, topmost painted first (`paint` 0..n-1):
 * a higher z-index paints above, at the same z-index the later node.
 */
export function nativeHitsAt(shapes = [], point, zoom = 1, options = {}) {
  const mouse = options.mouse ?? finePointer();
  const hits = [];
  const backgrounds = [];
  for (const shape of shapes) {
    const candidate = nativeHitCandidate(shape, point, zoom, options);
    if (!candidate) continue;
    const hit = { candidate, z: finite(shape.z), order: finite(shape.order) };
    // With a mouse a page-sized object that is not a path takes no press (CSS, `(hover: hover) and (pointer: fine)`):
    // the hit rule adds it by its box under everything else, in the page's node order (selection-stack.js).
    if (mouse && candidate.background && shape.typeName !== 'path') backgrounds.push(hit);
    else hits.push(hit);
  }
  hits.sort((left, right) => right.z - left.z || right.order - left.order);
  backgrounds.sort((left, right) => left.order - right.order);
  return [
    ...hits.map(hit => ({ ...hit.candidate, z: hit.z })),
    ...backgrounds.map(hit => ({ ...hit.candidate, z: hit.z, underAll: true })),
  ].map((candidate, paint) => ({ ...candidate, paint }));
}

function finePointer() {
  try {
    return Boolean(globalThis.matchMedia?.('(hover: hover) and (pointer: fine)')?.matches);
  } catch {
    return false;
  }
}

/** The hit rule's order of the objects at a point (see rankStackCandidates). */
export function rankedNativeHitsAt(shapes, point, zoom = 1, options = {}) {
  return rankStackCandidates(nativeHitsAt(shapes, point, zoom, options));
}

/**
 * Merges candidates read from the DOM (other layers, selected and edited objects) with the data candidates of one
 * native layer, topmost painted first. `placeOf(candidate)` places a DOM candidate: `{ above: true }` (a layer painted
 * above the native layer), `{ above: false }` (below it) or `{ z }` (a node of the native layer itself, by its z-index;
 * on a tie the node paints above). Returns one list with `paint` renumbered; the order inside each group is kept.
 */
export function mergeStackPaint(domCandidates = [], dataCandidates = [], placeOf = () => ({ above: false })) {
  const byPaint = (a, b) => (a.paint ?? 0) - (b.paint ?? 0);
  const above = [];
  const below = [];
  const layer = [];
  for (const candidate of [...domCandidates].sort(byPaint)) {
    const place = placeOf(candidate) || {};
    if (Number.isFinite(place.z)) layer.push({ candidate, z: place.z, dom: 0 });
    else if (place.above) above.push(candidate);
    else below.push(candidate);
  }
  for (const candidate of [...dataCandidates].sort(byPaint)) layer.push({ candidate, z: finite(candidate.z), dom: 1 });
  layer.sort((a, b) => b.z - a.z || a.dom - b.dom || byPaint(a.candidate, b.candidate));
  return [...above, ...layer.map(entry => entry.candidate), ...below].map((candidate, paint) => ({ ...candidate, paint }));
}

// ── Pages that answer for their native objects (one provider per page surface, registered by the shell) ──────────
// provider: { surface, layer(), covers(node), stackAt(clientX, clientY, { near }), nodeFor(key), mount(clientX, clientY) }

const providers = new Set();

export function registerNativeStackProvider(provider) {
  providers.add(provider);
  return () => providers.delete(provider);
}

function providerAt(x, y, root = null) {
  for (const provider of providers) {
    const surface = provider.surface;
    if (!surface?.isConnected || (root && root !== surface && !root.contains(surface))) continue;
    const rect = surface.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return provider;
  }
  return null;
}

/** The data answer alone at a viewport point: the page's native objects there, ranked by the hit rule. */
export function nativeStackAt(x, y, { root = null, near = 0 } = {}) {
  const provider = providerAt(x, y, root);
  if (!provider) return [];
  const ranked = rankStackCandidates(provider.stackAt(x, y, { near }));
  return rankHiddenLast(ranked, provider.hiddenAt?.(x, y, ranked) || []);
}

/** The ranked candidates that lie hidden at the point (what-covers.js), for selection-stack.js `setHiddenSource`. */
export function hiddenStackAt(x, y, options = {}, ranked = []) {
  return providerAt(x, y, options.root)?.hiddenAt?.(x, y, ranked) || [];
}

/** Whether a provider answers at the point (diagnostics). */
export function nativeStackProviderAt(x, y, root = null) {
  return providerAt(x, y, root);
}

const zIndexOf = element => {
  const z = Number.parseInt(globalThis.getComputedStyle?.(element)?.zIndex, 10);
  return Number.isFinite(z) ? z : 0;
};

/**
 * selection-stack.js `setStackDataSource`: the stack at a viewport point with the native objects of the page under it
 * from data and everything else (text, images, comments, the selected and edited objects) from the DOM nodes there.
 * null where no page answers (the DOM stack is used).
 */
export function dataStackSource(x, y, options = {}, nodes = [], stackCandidate) {
  const provider = providerAt(x, y, options.root);
  if (!provider) return null;
  const surface = provider.surface;
  let data = provider.stackAt(x, y);
  // The stack list, the hover outline and Alt+click name and mark objects by their nodes: mount the ones at the point.
  if (data.some(candidate => !provider.nodeFor(candidate.key))) provider.mount?.(x, y);
  data = data.map(candidate => ({ ...candidate, node: provider.nodeFor(candidate.key), data: true }));
  const layer = provider.layer();
  const layerZ = layer ? zIndexOf(layer) : 0;
  const dom = nodes.filter(node => !provider.covers(node)).map((node, paint) => stackCandidate(node, { x, y }, paint));
  const placeOf = candidate => {
    const node = candidate.node;
    if (!layer || !node) return { above: true };
    if (layer.contains(node)) return { z: zIndexOf(node.closest('[data-selection-key]') || node) };
    let child = node;
    while (child && child.parentElement !== surface) child = child.parentElement;
    if (!child) return { above: true };
    const z = zIndexOf(child);
    return { above: z > layerZ || (z === layerZ && Boolean(layer.compareDocumentPosition(child) & 4)) };
  };
  const under = data.filter(candidate => candidate.underAll);
  const merged = mergeStackPaint(dom, data.filter(candidate => !candidate.underAll), placeOf);
  return [...merged, ...under].map((candidate, paint) => ({ ...candidate, paint }));
}
