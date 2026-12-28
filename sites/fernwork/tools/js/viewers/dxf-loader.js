/**
 * Fernwork — DXF Loader
 *
 * Reads a `.dxf` file and produces our internal entity schema for the
 * generic vector viewer to render. All the AutoCAD-specific concerns
 * — ACI palette resolution, INSERT / block transform chains, HATCH
 * boundary tessellation, SPLINE control-point fallback — live here so
 * the viewer core can stay agnostic of any one file format.
 *
 * Parser: `dxf` by Ben Nortier (npm `dxf`, MIT-licensed). Lazy-loaded
 * via esm.sh on first call so users who never open a DXF don't pay
 * the parser's download cost.
 */

import { hslToRgb, rgbToCss, tessellateArc, tessellateEllipse, mtextToPlain, decodeDxfSpecials, formatNum } from './vector-viewer-utils.js';
import { ViewerFileError } from './viewer-errors.js';

// ─── AutoCAD Color Index (ACI) palette ───────────────────────────────
// First 10 entries cover the standard CAD colors; the rest of the
// 256-entry table is lazy-computed from ACI's well-known constructive
// algorithm (chromatic grid + grayscale ramp at the end).
const ACI_BASE = [
  [0, 0, 0],       //   0  BYBLOCK (handled separately)
  [255, 0, 0],     //   1  red
  [255, 255, 0],   //   2  yellow
  [0, 255, 0],     //   3  green
  [0, 255, 255],   //   4  cyan
  [0, 0, 255],     //   5  blue
  [255, 0, 255],   //   6  magenta
  [255, 255, 255], //   7  white (flipped to near-black on light BG by the caller)
  [65, 65, 65],    //   8  dark gray
  [128, 128, 128], //   9  mid gray
];

let ACI_CACHE = null;
function aciPalette() {
  if (ACI_CACHE) return ACI_CACHE;
  const p = new Array(256);
  for (let i = 0; i < ACI_BASE.length; i++) p[i] = ACI_BASE[i].slice();
  const hues = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  const satMap = [100, 50];
  const lightMap = [50, 62.5, 37.5, 75, 25];
  let idx = 10;
  for (let li = 0; li < lightMap.length; li++) {
    for (let si = 0; si < satMap.length; si++) {
      for (let hi = 0; hi < hues.length; hi++) {
        const [r, g, b] = hslToRgb(hues[hi], satMap[si], lightMap[li]);
        if (idx < 250) p[idx++] = [r, g, b];
      }
    }
  }
  for (let g = 0; g < 6; g++) {
    const v = Math.round(33 + (g * 222) / 5);
    p[250 + g] = [v, v, v];
  }
  ACI_CACHE = p;
  return p;
}

/**
 * Resolve an entity's display color, honoring AutoCAD's BYLAYER /
 * BYBLOCK semantics. We don't have block context here so BYBLOCK is
 * treated as BYLAYER, which is what most viewers do for unanchored
 * INSERT references.
 */
export function resolveEntityColor(entity, layersByName, bgLight) {
  let aci = entity.colorNumber;
  if (aci == null || aci === 256 || aci === 0) {
    const layer = layersByName[entity.layer];
    aci = layer?.colorNumber;
  }
  if (aci == null) aci = 7;
  if (aci < 0) aci = Math.abs(aci);
  const pal = aciPalette();
  let rgb = pal[aci] || pal[7];
  // ACI 7 = "black/white" — flip to the opposite of the background for
  // visibility on both themes.
  if (aci === 7) rgb = bgLight ? [30, 30, 30] : [240, 240, 240];
  return rgb.slice();
}

// ─── Transform chain → 2D affine matrix [a b c d e f] ───────────────
//  [ a c e ] [x]
//  [ b d f ] [y]
//  [ 0 0 1 ] [1]
function transformMatrix(t) {
  const tx = t.x || 0;
  const ty = t.y || 0;
  const sx = t.scaleX ?? 1;
  const sy = t.scaleY ?? 1;
  const r = ((t.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(r), sin = Math.sin(r);
  if (t.extrusionZ === -1) {
    // Mirror about Y-axis (flip X) before the rest
    return [-sx * cos, sx * sin, sy * sin, sy * cos, -tx, ty];
  }
  return [sx * cos, sx * sin, -sy * sin, sy * cos, tx, ty];
}
function matMul(A, B) {
  return [
    A[0] * B[0] + A[2] * B[1],
    A[1] * B[0] + A[3] * B[1],
    A[0] * B[2] + A[2] * B[3],
    A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4],
    A[1] * B[4] + A[3] * B[5] + A[5],
  ];
}
function composeTransforms(transforms) {
  if (!transforms || !transforms.length) return [1, 0, 0, 1, 0, 0];
  let M = transformMatrix(transforms[0]);
  for (let i = 1; i < transforms.length; i++) M = matMul(M, transformMatrix(transforms[i]));
  return M;
}
function applyMat(M, x, y) {
  return { x: M[0] * x + M[2] * y + M[4], y: M[1] * x + M[3] * y + M[5] };
}
function applyMatDir(M, x, y) {
  // Direction vector — translation-free.
  return { x: M[0] * x + M[2] * y, y: M[1] * x + M[3] * y };
}
function matScaleAvg(M) {
  return (Math.hypot(M[0], M[1]) + Math.hypot(M[2], M[3])) / 2;
}
function matRotationRad(M) {
  return Math.atan2(M[1], M[0]);
}

// ─── Entity normalization ────────────────────────────────────────────
// Converts a `dxf@5.3.1` denormalised entity to our internal schema with
// all transforms pre-applied. Returns null if the entity can't be
// rendered (e.g. unsupported subtype or empty geometry).
function normalize(e) {
  const M = composeTransforms(e.transforms || []);
  const scale = matScaleAvg(M);
  const rotDeg = (matRotationRad(M) * 180) / Math.PI;
  const common = { layer: e.layer, colorNumber: e.colorNumber, handle: e.handle };

  // The `transforms` chain is 2D-affine (denormalise bakes INSERT
  // scale / rotation / translation, all authored in XY). Z passes
  // through untouched — 2D renderer ignores .z; 3D uses it.
  const withZ = (p2, z) => ({ x: p2.x, y: p2.y, z: z || 0 });

  switch (e.type) {
    case 'LINE': {
      const a = withZ(applyMat(M, e.start.x, e.start.y), e.start.z);
      const b = withZ(applyMat(M, e.end.x, e.end.y), e.end.z);
      return { ...common, type: 'LINE', vertices: [a, b] };
    }
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      // LWPOLYLINE is 2D-by-design (flat). POLYLINE can be 3D.
      const verts = (e.vertices || []).map((v) => {
        const p = applyMat(M, v.x || 0, v.y || 0);
        return { x: p.x, y: p.y, z: v.z || 0, bulge: v.bulge || 0 };
      });
      return { ...common, type: e.type, vertices: verts, closed: !!e.closed };
    }
    case 'CIRCLE': {
      const c = withZ(applyMat(M, e.x, e.y), e.z);
      return { ...common, type: 'CIRCLE', center: c, radius: (e.r || 0) * scale };
    }
    case 'ARC': {
      const c = withZ(applyMat(M, e.x, e.y), e.z);
      // dxf@5.3.1 stores ARC angles in RADIANS. Internal schema uses DEGREES.
      let sa = ((e.startAngle || 0) * 180) / Math.PI + rotDeg;
      let ea = ((e.endAngle || 0) * 180) / Math.PI + rotDeg;
      return { ...common, type: 'ARC', center: c, radius: (e.r || 0) * scale, startAngle: sa, endAngle: ea };
    }
    case 'ELLIPSE': {
      const c = withZ(applyMat(M, e.x, e.y), e.z);
      const maj = applyMatDir(M, e.majorX || 0, e.majorY || 0);
      return { ...common, type: 'ELLIPSE', center: c, majorAxisEndPoint: maj, axisRatio: e.axisRatio || 1, startAngle: e.startAngle || 0, endAngle: e.endAngle ?? Math.PI * 2 };
    }
    case 'POINT': {
      const p = withZ(applyMat(M, e.x, e.y), e.z);
      return { ...common, type: 'POINT', position: p };
    }
    case 'SOLID': {
      const pts = (e.corners || []).map((c) => withZ(applyMat(M, c.x || 0, c.y || 0), c.z));
      return { ...common, type: 'SOLID', points: pts };
    }
    case '3DFACE': {
      const pts = (e.vertices || []).map((c) => withZ(applyMat(M, c.x || 0, c.y || 0), c.z));
      return { ...common, type: '3DFACE', points: pts };
    }
    case 'HATCH': {
      const loops = (e.boundary?.loops || []).map((loop) => loopToPoints(loop)).filter((l) => l.length >= 3);
      if (!loops.length) return null;
      // Hatches lie on a planar boundary — z from the first original
      // boundary point or from the entity's elevation field.
      const hatchZ = e.elevation || e.z || 0;
      const tLoops = loops.map((loop) => loop.map((p) => withZ(applyMat(M, p.x, p.y), p.z ?? hatchZ)));
      return { ...common, type: 'HATCH', loops: tLoops };
    }
    case 'SPLINE': {
      // Splines can be true 3D. Control / fit points may carry .z.
      const rawPts = splineToPoints(e);
      const pts = rawPts.map((p) => ({ ...applyMat(M, p.x, p.y), z: p.z || 0 }));
      if (pts.length < 2) return null;
      return { ...common, type: 'LWPOLYLINE', vertices: pts, closed: !!e.closed };
    }
    case 'TEXT': {
      // Aligned TEXT (horizontal / vertical justification set) is placed
      // by its second alignment point.
      const aligned = ((e.hAlign || 0) !== 0 || (e.vAlign || 0) !== 0) && e.x2 != null;
      const p = withZ(applyMat(M, aligned ? e.x2 : e.x, aligned ? e.y2 : e.y), e.z);
      const text = decodeDxfSpecials(e.string || '');
      if (!text.trim()) return null;
      return {
        ...common, type: 'TEXT', position: p, text,
        height: (e.textHeight || 1) * scale,
        rotation: (e.rotation || 0) + rotDeg,
        widthFactor: e.relScaleX || 1,
        hAlign: e.hAlign || 0, vAlign: e.vAlign || 0,
      };
    }
    case 'MTEXT': {
      const p = withZ(applyMat(M, e.x || 0, e.y || 0), e.z);
      const text = mtextToPlain(e.string || '');
      if (!text.trim()) return null;
      const dirDeg = e.xAxisX != null || e.xAxisY != null ? (Math.atan2(e.xAxisY || 0, e.xAxisX ?? 1) * 180) / Math.PI : 0;
      return {
        ...common, type: 'MTEXT', position: p, text,
        height: (e.nominalTextHeight || 1) * scale,
        rotation: dirDeg + rotDeg,
        attach: e.attachmentPoint || 1,
        refWidth: (e.refRectangleWidth || 0) * scale,
        lineSpacing: e.lineSpacingFactor || 1,
      };
    }
    case 'INSERT':
      // Should have been expanded by denormalise; ignore stragglers.
      return null;
    default:
      return null;
  }
}

// Flatten one HATCH boundary loop (a sequence of LINE / ARC / ELLIPSE
// / SPLINE / POLYLINE sub-entities) into a list of {x,y,z} points.
function loopToPoints(loop) {
  const out = [];
  const push = (x, y, z) => {
    if (!out.length || out[out.length - 1].x !== x || out[out.length - 1].y !== y) {
      out.push({ x, y, z: z || 0 });
    }
  };
  const ents = loop.entities || [];
  for (const le of ents) {
    if (le.type === 'POLYLINE') {
      for (const p of le.points || []) push(p.x, p.y, p.z);
    } else if (le.type === 'LINE') {
      push(le.start.x, le.start.y, le.start.z);
      push(le.end.x, le.end.y, le.end.z);
    } else if (le.type === 'ARC') {
      tessellateArc(le.center.x, le.center.y, le.radius, le.startAngle, le.endAngle, le.counterClockWise, (x, y) => push(x, y, le.center.z));
    } else if (le.type === 'ELLIPSE') {
      tessellateEllipse(le.center.x, le.center.y, le.major.x, le.major.y, le.minor, le.startAngle, le.endAngle, le.counterClockWise, (x, y) => push(x, y, le.center.z));
    } else if (le.type === 'SPLINE') {
      const pts = splineToPoints(le);
      for (const p of pts) push(p.x, p.y, p.z);
    }
  }
  return out;
}

// Crude spline fallback: just output the control polygon — good
// enough for visualizing and picking area, and avoids us shipping a
// NURBS evaluator for a viewer where most splines come from
// architectural sweeps that read fine as polylines.
function splineToPoints(e) {
  const cps = e.controlPoints?.points || [];
  if (!cps.length && e.fitPoints) return e.fitPoints.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
  return cps.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
}

/**
 * Public loader. Reads a DXF File / Blob and returns:
 *   {
 *     entities:      Array of normalised entities (internal schema)
 *     layersByName:  { [name]: { name, colorNumber, _visible } }
 *     resolveColor:  (entity, bgLight) => [r, g, b]
 *     summary:       human-readable status text
 *   }
 *
 * The viewer core is responsible for:
 *   - re-running `resolveColor` whenever the theme flips
 *   - calling `recenterEntity` and `entityBBox` (utils)
 *   - persisting the file via `saveViewerFile`
 */
export async function loadDxfEntities(file) {
  const mod = await import('../../vendor/dxf-5.3.1/dxf.js');
  const Helper = mod.Helper || mod.default?.Helper || mod.default;
  const text = await file.text();
  const helper = new Helper(text);
  const parsed = helper.parsed;
  const denorm = helper.denormalised;

  const layersByName = parsed?.tables?.layers || {};
  for (const k of Object.keys(layersByName)) layersByName[k]._visible = true;
  for (const e of denorm) {
    if (e.layer && !layersByName[e.layer]) {
      layersByName[e.layer] = { name: e.layer, _visible: true, colorNumber: 7 };
    }
  }

  // Block references: denormalise expands an INSERT into copies of the
  // block's entities that share the same transform object for that
  // reference. The top-level (last applied) transform identifies the
  // INSERT the user sees, so picking any part selects the whole block.
  const topInserts = (parsed?.entities || []).filter((e) => e.type === 'INSERT');
  const groups = new Map();
  const groupFor = (t) => {
    if (!t) return null;
    let g = groups.get(t);
    if (!g) {
      const ins = topInserts.find((i) => i.x === t.x && i.y === t.y && (i.rotation || 0) === (t.rotation || 0)
        && (i.scaleX ?? 1) === (t.scaleX ?? 1) && (i.scaleY ?? 1) === (t.scaleY ?? 1));
      g = {
        kind: 'INSERT', block: ins?.block || '', handle: ins?.handle || '', layer: ins?.layer || '',
        x: t.x || 0, y: t.y || 0, scaleX: t.scaleX ?? 1, scaleY: t.scaleY ?? 1, rotation: t.rotation || 0,
      };
      groups.set(t, g);
    }
    return g;
  };

  const entities = [];
  for (const e of denorm) {
    const n = normalize(e);
    if (!n) continue;
    n._visible = layersByName[n.layer]?._visible !== false;
    const tr = e.transforms || [];
    if (tr.length) n._group = groupFor(tr[tr.length - 1]);
    entities.push(n);
  }

  const layerCount = Object.keys(layersByName).length;
  // The parser reads anything without complaint: no entities and no layer table means it found no DXF in the bytes.
  if (!entities.length && !layerCount) throw new ViewerFileError('it contains no drawing. The file is empty or is not a DXF file.');
  const hatchCount = entities.filter((e) => e.type === 'HATCH').length;
  const textCount = entities.filter((e) => e.type === 'TEXT' || e.type === 'MTEXT').length;
  const summary = `DXF loaded: ${entities.length} entities, ${layerCount} layer${layerCount === 1 ? '' : 's'}`
    + (hatchCount ? `, ${hatchCount} hatch${hatchCount === 1 ? '' : 'es'}` : '')
    + (textCount ? `, ${textCount} text${textCount === 1 ? '' : 's'}` : '');

  return {
    entities,
    layersByName,
    resolveColor: (entity, bgLight) => {
      const rgb = resolveEntityColor(entity, layersByName, bgLight);
      return { rgb, css: rgbToCss(rgb) };
    },
    // Selection panel rows for a selected block reference.
    groupInfo: (g, members, { fmtRaw }) => [
      ['Type', 'INSERT'],
      ['Block', g.block || '(unnamed)'],
      ['Layer', g.layer || members[0]?.layer || '(none)'],
      ...(g.handle ? [['Handle', g.handle]] : []),
      ['Insertion point', `(${fmtRaw(g.x)}, ${fmtRaw(g.y)})`],
      ['Scale', g.scaleX === g.scaleY ? formatNum(g.scaleX) : `${formatNum(g.scaleX)} × ${formatNum(g.scaleY)}`],
      ['Rotation', `${formatNum(g.rotation)}°`],
      ['Entities', String(members.length)],
    ],
    summary,
  };
}
