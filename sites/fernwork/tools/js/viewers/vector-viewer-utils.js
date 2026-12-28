/**
 * Fernwork — Vector Viewer Utilities
 *
 * Pure, format-agnostic helpers shared between the DXF and Shapefile
 * viewers. Everything in here operates on our internal entity schema
 * (LINE, LWPOLYLINE / POLYLINE, CIRCLE, ARC, ELLIPSE, POINT, SOLID,
 * 3DFACE, HATCH) that both loaders normalise into.
 *
 * Internal entity shape (the contract every loader must produce):
 *   { type, layer, colorNumber?, handle?, ... }
 *   plus per-type fields (vertices / center+radius / etc.)
 *
 * No DOM, no parser, no module-level state — these are dependency-free
 * functions so the units stay testable and reusable.
 */

// ─── Color helpers ──────────────────────────────────────────────────
export function rgbToCss([r, g, b]) { return `rgb(${r},${g},${b})`; }

export function hslToRgb(h, s, l) {
  h /= 360; s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))));
  };
  return [f(0), f(8), f(4)];
}

// ─── Tessellation (used by HATCH boundaries and a few loaders) ──────
export function tessellateArc(cx, cy, r, aStart, aEnd, ccw, push) {
  let s = aStart, e = aEnd;
  if (ccw) { if (e < s) e += Math.PI * 2; } else { [s, e] = [e, s]; if (e < s) e += Math.PI * 2; }
  const steps = Math.max(16, Math.ceil(Math.abs(e - s) * 24 / (Math.PI * 2)));
  for (let i = 0; i <= steps; i++) {
    const a = s + (e - s) * (i / steps);
    push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
}

export function tessellateEllipse(cx, cy, majX, majY, ratio, aStart, aEnd, ccw, push) {
  const rx = Math.hypot(majX, majY);
  const ry = rx * (ratio || 1);
  const rot = Math.atan2(majY, majX);
  let s = aStart, e = aEnd;
  if (ccw) { if (e < s) e += Math.PI * 2; } else { [s, e] = [e, s]; if (e < s) e += Math.PI * 2; }
  const steps = Math.max(16, Math.ceil(Math.abs(e - s) * 24 / (Math.PI * 2)));
  for (let i = 0; i <= steps; i++) {
    const a = s + (e - s) * (i / steps);
    const lx = rx * Math.cos(a), ly = ry * Math.sin(a);
    push(cx + lx * Math.cos(rot) - ly * Math.sin(rot), cy + lx * Math.sin(rot) + ly * Math.cos(rot));
  }
}

// ─── Geometry primitives ────────────────────────────────────────────
export function dist(ax, ay, bx, by) { const dx = bx - ax, dy = by - ay; return Math.hypot(dx, dy); }

export function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function pointCircleDist(px, py, cx, cy, r) {
  return Math.abs(Math.hypot(px - cx, py - cy) - r);
}

export function pointArcDist(px, py, cx, cy, r, startDeg, endDeg) {
  const ang = (Math.atan2(py - cy, px - cx) * 180 / Math.PI + 360) % 360;
  let s = (startDeg + 360) % 360, e = (endDeg + 360) % 360;
  let onArc;
  if (s <= e) onArc = ang >= s && ang <= e;
  else onArc = ang >= s || ang <= e;
  if (onArc) return Math.abs(Math.hypot(px - cx, py - cy) - r);
  const sx = cx + r * Math.cos(s * Math.PI / 180), sy = cy + r * Math.sin(s * Math.PI / 180);
  const ex = cx + r * Math.cos(e * Math.PI / 180), ey = cy + r * Math.sin(e * Math.PI / 180);
  return Math.min(Math.hypot(px - sx, py - sy), Math.hypot(px - ex, py - ey));
}

export function polylineLength(verts, closed) {
  let L = 0;
  for (let i = 1; i < verts.length; i++) L += dist(verts[i - 1].x, verts[i - 1].y, verts[i].x, verts[i].y);
  if (closed && verts.length > 2) L += dist(verts[verts.length - 1].x, verts[verts.length - 1].y, verts[0].x, verts[0].y);
  return L;
}

export function polylineArea(verts) {
  let a = 0;
  for (let i = 0; i < verts.length; i++) {
    const j = (i + 1) % verts.length;
    a += verts[i].x * verts[j].y - verts[j].x * verts[i].y;
  }
  return Math.abs(a) / 2;
}

export function hatchArea(loops) {
  // Outer loop area minus holes (signed shoelace approximation that
  // ignores winding direction — good enough for picking / readout).
  if (!loops.length) return 0;
  let outer = polylineArea(loops[0]);
  let holes = 0;
  for (let i = 1; i < loops.length; i++) holes += polylineArea(loops[i]);
  return Math.max(0, outer - holes);
}

export function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInHatch(px, py, loops) {
  let inside = false;
  for (const loop of loops) if (pointInPoly(px, py, loop)) inside = !inside;
  return inside;
}

// ─── Path building (renders an entity into a 2D canvas context) ─────
//
// Returns true when the path produced is fillable (closed & has area),
// false when it's a stroke-only path. Callers typically use the same
// path for both fill and stroke passes, gating the fill on the return
// value.
export function entityPath(ctx, e, lineWidth) {
  ctx.beginPath();
  if (e.type === 'LINE') {
    ctx.moveTo(e.vertices[0].x, e.vertices[0].y);
    ctx.lineTo(e.vertices[1].x, e.vertices[1].y);
    return false;
  }
  if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
    if (!e.vertices?.length) return false;
    ctx.moveTo(e.vertices[0].x, e.vertices[0].y);
    for (let i = 1; i < e.vertices.length; i++) ctx.lineTo(e.vertices[i].x, e.vertices[i].y);
    const closed = !!e.closed;
    if (closed) ctx.closePath();
    return closed;
  }
  if (e.type === 'CIRCLE') {
    ctx.arc(e.center.x, e.center.y, e.radius, 0, Math.PI * 2);
    return true;
  }
  if (e.type === 'ARC') {
    ctx.arc(e.center.x, e.center.y, e.radius, e.startAngle * Math.PI / 180, e.endAngle * Math.PI / 180, false);
    return false;
  }
  if (e.type === 'ELLIPSE') {
    if (typeof ctx.ellipse === 'function') {
      const rx = Math.hypot(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y);
      const ry = rx * (e.axisRatio || 1);
      const rot = Math.atan2(e.majorAxisEndPoint.y, e.majorAxisEndPoint.x);
      ctx.ellipse(e.center.x, e.center.y, rx, ry, rot, e.startAngle || 0, e.endAngle || Math.PI * 2);
    }
    return false;
  }
  if (e.type === 'POINT') {
    ctx.moveTo(e.position.x - lineWidth, e.position.y);
    ctx.lineTo(e.position.x + lineWidth, e.position.y);
    ctx.moveTo(e.position.x, e.position.y - lineWidth);
    ctx.lineTo(e.position.x, e.position.y + lineWidth);
    return false;
  }
  if (e.type === 'SOLID' || e.type === '3DFACE') {
    const pts = e.points || [];
    if (pts.length < 3) return false;
    // SOLID stores corners in zigzag order (TL, TR, BL, BR) — reorder
    // to TL, TR, BR, BL for a regular polygon path.
    const order = e.type === 'SOLID' && pts.length >= 4
      ? [pts[0], pts[1], pts[3], pts[2]]
      : pts;
    ctx.moveTo(order[0].x, order[0].y);
    for (let i = 1; i < order.length; i++) ctx.lineTo(order[i].x, order[i].y);
    ctx.closePath();
    return true;
  }
  if (e.type === 'HATCH') {
    for (const loop of e.loops) {
      if (loop.length < 2) continue;
      ctx.moveTo(loop[0].x, loop[0].y);
      for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i].x, loop[i].y);
      ctx.closePath();
    }
    return true;
  }
  return false;
}

// "Fillable" means the entity was authored as a face / area (not just
// a curve that happens to close). Closed polylines are intentionally
// excluded because they're often used as centerlines or boundaries
// where filling them would obscure the drawing.
export function isFillable(e) {
  return e.type === 'SOLID' || e.type === '3DFACE' || e.type === 'HATCH';
}

export function entityBBox(e) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y) => { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; };
  if (isTextEntity(e) && e._local) {
    for (const p of textBoxCorners(e)) grow(p.x, p.y);
    return { minX, minY, maxX, maxY };
  }
  if (e.vertices) for (const v of e.vertices) grow(v.x, v.y);
  if (e.center && e.radius != null) {
    grow(e.center.x - e.radius, e.center.y - e.radius);
    grow(e.center.x + e.radius, e.center.y + e.radius);
  }
  if (e.center && e.majorAxisEndPoint) {
    const rx = Math.hypot(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y);
    const ry = rx * (e.axisRatio || 1);
    const r = Math.max(rx, ry);
    grow(e.center.x - r, e.center.y - r);
    grow(e.center.x + r, e.center.y + r);
  }
  if (e.position) grow(e.position.x, e.position.y);
  if (e.points) for (const p of e.points) grow(p.x, p.y);
  if (e.loops) for (const loop of e.loops) for (const p of loop) grow(p.x, p.y);
  return { minX, minY, maxX, maxY };
}

/**
 * Returns true if an entity is "flat-like" — meaning some part of its
 * geometry sits on the z=0 plane and would therefore drag the 3D
 * orbit camera onto the ground when the rest of the drawing lives at
 * a real elevation (e.g. surveyed terrain at 700 m a.s.l. with a
 * draughtsman's title block / legend at z=0).
 *
 * Used by the 3D view's "Ignore 2D in 3D" toggle. The 2D view never
 * filters anything — flat-or-not, those entities are still part of
 * the drawing.
 *
 * Polylines get the strictest treatment: a single z=0 vertex is
 * enough to disqualify the whole shape. That's because a polyline
 * going from (x, y, 700) down to (x, y, 0) bridges the entire
 * elevation range and ruins the 3D bbox / fit even though it isn't
 * technically a 2D entity.
 */
export function isFlatLikeEntity(e) {
  switch (e.type) {
    case 'LINE':
      return (e.vertices[0].z || 0) === 0 && (e.vertices[1].z || 0) === 0;
    case 'LWPOLYLINE':
    case 'POLYLINE':
      return (e.vertices || []).some(v => (v.z || 0) === 0);
    case 'CIRCLE':
    case 'ARC':
    case 'ELLIPSE':
      return (e.center.z || 0) === 0;
    case 'POINT':
      return (e.position.z || 0) === 0;
    case 'SOLID':
    case '3DFACE':
      return (e.points || []).every(p => (p.z || 0) === 0);
    case 'HATCH':
      return (e.loops || []).every(loop => loop.every(p => (p.z || 0) === 0));
    default:
      return false;
  }
}

/**
 * Translate every coord-bearing field of an entity by (-ox, -oy).
 *
 * Why we do this: Vector files authored against real-world coordinate
 * systems (UTM, GK3 / Gauss-Krüger, building survey grids) routinely
 * carry coordinates in the millions. The 2D Canvas renderer multiplies
 * `(world - cam) * scale` and the 3D scene stores positions in a
 * `Float32BufferAttribute` — both lose meaningful precision past about
 * 7 decimal digits, so lines turn into a "krakelig" zigzag and the
 * model falls apart on zoom-in.
 *
 * Centering each loaded file around (0,0) keeps every coordinate well
 * within float32's sweet spot. Display paths that show absolute
 * coordinates to the user add the original origin back at the very
 * end. Distances and calibration are translation-invariant, so they
 * don't need any adjustment.
 *
 * Only translates X and Y. Z passes through untouched (heights are
 * normally already small relative to the XY span).
 */
export function recenterEntity(e, ox, oy) {
  if (!ox && !oy) return;
  if (e.vertices) for (const v of e.vertices) { v.x -= ox; v.y -= oy; }
  if (e.center)   { e.center.x   -= ox; e.center.y   -= oy; }
  if (e.position) { e.position.x -= ox; e.position.y -= oy; }
  if (e.points)   for (const p of e.points) { p.x -= ox; p.y -= oy; }
  if (e.loops)    for (const loop of e.loops) for (const p of loop) { p.x -= ox; p.y -= oy; }
  // `radius`, `majorAxisEndPoint` (a direction, not a position),
  // `axisRatio`, `startAngle`, `endAngle`, `bulge`, `closed` are all
  // either scalars or relative vectors → invariant under translation.
}

export function entityLength(e) {
  if (e.type === 'LINE') return dist(e.vertices[0].x, e.vertices[0].y, e.vertices[1].x, e.vertices[1].y);
  if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') return polylineLength(e.vertices || [], e.closed);
  if (e.type === 'CIRCLE') return 2 * Math.PI * e.radius;
  if (e.type === 'ARC') {
    let span = ((e.endAngle - e.startAngle) % 360 + 360) % 360;
    return e.radius * (span * Math.PI / 180);
  }
  return null;
}

export function entityArea(e) {
  if (e.type === 'CIRCLE') return Math.PI * e.radius * e.radius;
  if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.closed && e.vertices?.length >= 3) {
    return polylineArea(e.vertices);
  }
  if (e.type === 'SOLID' || e.type === '3DFACE') {
    if (!e.points || e.points.length < 3) return null;
    const pts = e.type === 'SOLID' && e.points.length >= 4
      ? [e.points[0], e.points[1], e.points[3], e.points[2]]
      : e.points;
    return polylineArea(pts);
  }
  if (e.type === 'HATCH') return hatchArea(e.loops);
  return null;
}

// ─── Text (TEXT / MTEXT) ────────────────────────────────────────────
// Internal schema: { type: 'TEXT' | 'MTEXT', position, height, rotation (deg), widthFactor?, hAlign?, vAlign?,
// attach? (MTEXT 1…9), refWidth?, lineSpacing?, text }. `measureTextEntity` adds `_local`: the text block in
// world units relative to `position` (unrotated), plus one entry per line. Drawing happens in screen space.

export const TEXT_FONT = 'Arial, Helvetica, "Liberation Sans", sans-serif';
// CAD text height is the cap height; a sans font's em is ≈ 1.4 × its cap height.
const EM_PER_HEIGHT = 1.4;
const DESCENT = 0.25;

export function isTextEntity(e) { return e && (e.type === 'TEXT' || e.type === 'MTEXT'); }

let measureCtx = null;
function textWidth(str) {
  if (!measureCtx) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(8, 8) : document.createElement('canvas');
    measureCtx = c.getContext('2d');
    measureCtx.font = `100px ${TEXT_FONT}`;
  }
  return measureCtx.measureText(str).width / 100;
}

/** Lay out a text entity once (after transforms, before/after recentering — offsets are relative). */
export function measureTextEntity(e) {
  const h = Math.max(1e-9, e.height || 1);
  const em = h * EM_PER_HEIGHT;
  const wf = e.widthFactor || 1;
  let raw = String(e.text || '').split('\n');
  if (e.type === 'MTEXT' && e.refWidth > 0) {
    const wrapped = [];
    for (const para of raw) {
      const words = para.split(/(\s+)/);
      let line = '';
      for (const w of words) {
        const next = line + w;
        if (line.trim() && textWidth(next.trimEnd()) * em * wf > e.refWidth * 1.001) { wrapped.push(line.trimEnd()); line = w.trimStart(); }
        else line = next;
      }
      wrapped.push(line.trimEnd());
    }
    raw = wrapped;
  }
  const widths = raw.map((l) => textWidth(l) * em * wf);
  const W = Math.max(0, ...widths);
  const lines = [];
  let x0, y0, x1, y1;
  if (e.type === 'TEXT') {
    const hA = e.hAlign || 0, vA = e.vAlign || 0;
    const dx = hA === 1 || hA === 4 ? -W / 2 : hA === 2 ? -W : 0;
    const baseline = hA === 4 || vA === 2 ? -h / 2 : vA === 1 ? DESCENT * h : vA === 3 ? -h : 0;
    lines.push({ text: raw.join(' '), x: dx, y: baseline });
    x0 = dx; x1 = dx + W; y0 = baseline - DESCENT * h; y1 = baseline + h;
  } else {
    const attach = e.attach || 1;
    const col = (attach - 1) % 3, row = Math.floor((attach - 1) / 3);
    const lineH = h * (5 / 3) * (e.lineSpacing || 1);
    const H = h + (raw.length - 1) * lineH;
    const left = col === 1 ? -W / 2 : col === 2 ? -W : 0;
    const top = row === 0 ? 0 : row === 1 ? H / 2 : H;
    raw.forEach((t, i) => {
      const lx = left + (col === 1 ? (W - widths[i]) / 2 : col === 2 ? W - widths[i] : 0);
      lines.push({ text: t, x: lx, y: top - h - i * lineH });
    });
    x0 = left; x1 = left + W; y0 = top - H - DESCENT * h; y1 = top;
  }
  e._local = { x0, y0, x1, y1, lines, em };
  return e._local;
}

/** The four corners of a text block in world coordinates. */
export function textBoxCorners(e) {
  const L = e._local || measureTextEntity(e);
  const r = ((e.rotation || 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const p = e.position;
  return [[L.x0, L.y0], [L.x1, L.y0], [L.x1, L.y1], [L.x0, L.y1]].map(([x, y]) => ({ x: p.x + x * c - y * s, y: p.y + x * s + y * c }));
}

export function pointInText(e, wx, wy, margin = 0) {
  const L = e._local || measureTextEntity(e);
  const r = ((e.rotation || 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const dx = wx - e.position.x, dy = wy - e.position.y;
  const lx = dx * c + dy * s, ly = -dx * s + dy * c;
  return lx >= L.x0 - margin && lx <= L.x1 + margin && ly >= L.y0 - margin && ly <= L.y1 + margin;
}

/**
 * Draw a text entity in screen space. `toScreen(wx, wy)` maps world → CSS px, `scale` is px per world unit.
 * Text smaller than ~2 px is "greeked" as a thin line, like CAD viewers do.
 */
export function drawTextEntity(ctx, e, toScreen, scale, color, selected = false) {
  const L = e._local || measureTextEntity(e);
  const px = L.em * scale;
  if (!(px > 0)) return;
  const a = toScreen(e.position.x, e.position.y);
  const r = ((e.rotation || 0) * Math.PI) / 180;
  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(-r);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  if (px < 2) {
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const line of L.lines) {
      const w = textWidth(line.text) * L.em * (e.widthFactor || 1) * scale;
      ctx.moveTo(line.x * scale, -line.y * scale - px * 0.3);
      ctx.lineTo(line.x * scale + w, -line.y * scale - px * 0.3);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.font = `${selected ? '600 ' : ''}${px}px ${TEXT_FONT}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const wf = e.widthFactor || 1;
  for (const line of L.lines) {
    ctx.save();
    ctx.translate(line.x * scale, -line.y * scale);
    if (wf !== 1) ctx.scale(wf, 1);
    ctx.fillText(line.text, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

/** Turn MTEXT inline formatting into plain lines (`\P` → newline; font, colour, height codes dropped). */
export function mtextToPlain(s) {
  let t = String(s || '');
  t = t.replace(/\\\\/g, '\u0000')
    .replace(/\\P/g, '\n')
    .replace(/\\~/g, ' ')
    .replace(/\\S([^;]*?)[#^/]([^;]*?);/g, '$1/$2')
    .replace(/\\[fFHhCcTtQqWwAap][^;]*;/g, '')
    .replace(/\\[LlOoKkNnXx]/g, '')
    .replace(/[{}]/g, '');
  t = t.replace(/\u0000/g, '\\');
  return decodeDxfSpecials(t);
}
/** %%c ⌀, %%d °, %%p ±, %%% %, %%u / %%o (underline/overline toggles) dropped. */
export function decodeDxfSpecials(s) {
  return String(s || '').replace(/%%[cC]/g, '⌀').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoO]/g, '').replace(/%%%/g, '%');
}

// ─── Picking & snap ─────────────────────────────────────────────────
export function pickEntity(entities, wx, wy, threshold) {
  let best = null, bestD = threshold;
  let bestFace = null, bestFaceArea = Infinity;
  // For overlapping faces (filled HATCH / SOLID / 3DFACE) we prefer
  // the smallest one so users can pick e.g. a hole inside an outer
  // boundary by clicking on it.
  const faceHit = (e) => {
    const bb = e._bbox;
    const area = (bb.maxX - bb.minX) * (bb.maxY - bb.minY) || 1;
    if (area < bestFaceArea) { bestFaceArea = area; bestFace = e; }
  };
  for (const e of entities) {
    if (!e._visible) continue;

    if (e.type === 'HATCH') {
      if (pointInHatch(wx, wy, e.loops)) faceHit(e);
      continue;
    }
    if (e.type === 'SOLID' || e.type === '3DFACE') {
      const pts = e.type === 'SOLID' && e.points?.length >= 4
        ? [e.points[0], e.points[1], e.points[3], e.points[2]]
        : (e.points || []);
      if (pts.length >= 3 && pointInPoly(wx, wy, pts)) faceHit(e);
      continue;
    }

    let d = Infinity;
    if (isTextEntity(e)) {
      if (pointInText(e, wx, wy, threshold)) d = 0;
      if (d < bestD || (d === 0 && best && !isTextEntity(best))) { bestD = d; best = e; }
      continue;
    }
    if (e.type === 'LINE') d = pointSegDist(wx, wy, e.vertices[0].x, e.vertices[0].y, e.vertices[1].x, e.vertices[1].y);
    else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
      const v = e.vertices || [];
      for (let i = 1; i < v.length; i++) d = Math.min(d, pointSegDist(wx, wy, v[i - 1].x, v[i - 1].y, v[i].x, v[i].y));
      if (e.closed && v.length > 2) {
        d = Math.min(d, pointSegDist(wx, wy, v[v.length - 1].x, v[v.length - 1].y, v[0].x, v[0].y));
      }
    }
    else if (e.type === 'CIRCLE') d = pointCircleDist(wx, wy, e.center.x, e.center.y, e.radius);
    else if (e.type === 'ARC') d = pointArcDist(wx, wy, e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle);
    else if (e.type === 'POINT' && e.position) d = Math.hypot(wx - e.position.x, wy - e.position.y);

    if (d < bestD) { bestD = d; best = e; }
  }
  // Prefer line / curve hits when both kinds match — they're more
  // intentional clicks ("I'm trying to grab THIS line", not "I'm just
  // hovering over a face that happens to be there").
  return best || bestFace;
}

export function collectSnapPoints(entities) {
  const pts = [];
  for (const e of entities) {
    if (!e._visible) continue;
    if (e.vertices) for (const v of e.vertices) pts.push({ x: v.x, y: v.y });
    if (e.center) pts.push({ x: e.center.x, y: e.center.y });
    if (e.position) pts.push({ x: e.position.x, y: e.position.y });
    if (e.points) for (const p of e.points) pts.push({ x: p.x, y: p.y });
    if (e.loops) for (const loop of e.loops) for (const p of loop) pts.push({ x: p.x, y: p.y });
  }
  return pts;
}

export function nearestSnapPoint(snaps, wx, wy, thresholdW) {
  let best = null, bestD = thresholdW;
  for (const p of snaps) {
    const d = Math.hypot(wx - p.x, wy - p.y);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

// ─── Formatting ─────────────────────────────────────────────────────
export function formatNum(n) {
  if (n == null) return '—';
  if (Math.abs(n) >= 1000) return n.toFixed(2);
  if (Math.abs(n) >= 1) return n.toFixed(3);
  return n.toFixed(4);
}

export function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}
