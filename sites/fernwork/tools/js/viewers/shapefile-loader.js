/**
 * Fernwork — Shapefile Loader
 *
 * Reads ESRI Shapefiles (.shp + .dbf + optional .prj, .shx) and turns
 * them into our internal entity schema for the generic vector viewer
 * to render. Accepts either a single `.zip` containing the shapefile
 * components (most common distribution form) or — when the user drops
 * several files at once — the loose `.shp` / `.dbf` / `.prj` set.
 *
 * Parser: `shpjs` by Calvin Metcalf (MIT). We only use its low-level
 * `parseShp` / `parseDbf` entry points, NOT the convenience
 * `shp(...)` wrapper, because that wrapper would auto-reproject any
 * file with a recognised .prj into WGS84 lon/lat. For an engineering
 * tool that sits next to the DXF viewer that's the wrong default —
 * survey shapefiles in UTM / GK3 should display in their native
 * coordinate system so distances and areas read correctly. The .prj
 * is parsed and surfaced to the user, but no automatic transform is
 * applied.
 *
 * Geometry mapping:
 *   Point / PointZ / PointM             → POINT
 *   MultiPoint*                         → multiple POINTs
 *   PolyLine* (one or many parts)       → LWPOLYLINE per part
 *   Polygon* (one or many rings)        → HATCH (with even-odd hole rule) +
 *                                          a closed LWPOLYLINE outline per ring
 *
 * Attributes from the .dbf land on each entity as `_attributes` and
 * are surfaced in the selection panel via the viewer's `extraInfo`
 * hook.
 *
 * Layers: each .shp file becomes one "layer" named after the file's
 * base name. When the user drops a single .shp / .zip you get one
 * layer; multi-shape zips yield one per shape.
 */

import { hslToRgb, rgbToCss, entityArea as hatchAreaOf } from './vector-viewer-utils.js';
import { ViewerFileError } from './viewer-errors.js';

// ─── Lazy parser loaders ─────────────────────────────────────────────
// All of these are large enough that we only want to fetch them when a
// shapefile is actually opened. Re-loading is cheap (browsers cache
// the modules) but we still memoise so multiple file drops don't pay
// the resolution overhead twice.
let _shpjsP = null;
function loadShpjs() {
  if (!_shpjsP) {
    // shpjs 6.x exports `parseShp`, `parseDbf`, `parseZip` as NAMED
    // exports. The default export is just the convenience `shp()`
    // wrapper that auto-reprojects to WGS84 — exactly what we don't
    // want here. Earlier we did `m.default || m` which always picked
    // `m.default` (a function with no `.parseShp` property), causing
    // the runtime error "shpjs.parseShp is not a function". Pluck
    // the named exports explicitly so the API is documented at the
    // call site.
    _shpjsP = import('../../vendor/shpjs-6.1.0/shpjs.js').then((m) => ({
      parseShp: m.parseShp,
      parseDbf: m.parseDbf,
      parseZip: m.parseZip,
      shp:      m.default,
    }));
  }
  return _shpjsP;
}

let _jszipP = null;
function loadJSZip() {
  if (!_jszipP) {
    _jszipP = import('../../vendor/jszip-3.10.1/jszip.esm.js').then(
      (m) => m.default || m,
    );
  }
  return _jszipP;
}

// ─── Color picker for shapefile layers ───────────────────────────────
// Shapefiles don't carry a per-feature color, just one geometry type
// per file. We assign a stable, distinct color per layer using a
// hashed hue → HSL → RGB so the same file always loads with the same
// look (useful when the user closes and reopens it).
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function layerColor(name, bgLight) {
  const hue = hashStr(name) % 360;
  const sat = 65;
  // Lower lightness on light BG (so colors don't wash out), higher on
  // dark BG (so they pop against the near-black background).
  const light = bgLight ? 38 : 62;
  return hslToRgb(hue, sat, light);
}

// ─── Shape-type → internal-entity conversion ─────────────────────────
// shpjs returns geometries in GeoJSON-ish form: { type, coordinates }.
// Some shape types (PointZ, PolygonZ, PolygonM) carry per-vertex z /
// m values; shpjs unpacks those onto the coordinate tuple as a 3rd /
// 4th array element. We forward Z to the internal entity so the 3D
// view can extrude correctly; M is geometry-irrelevant and dropped.
function pointFromCoord(co) {
  return { x: co[0], y: co[1], z: co[2] || 0 };
}

function geomToEntities(geom, common) {
  if (!geom) return [];
  const out = [];
  switch (geom.type) {
    case 'Point':
      out.push({ ...common, type: 'POINT', position: pointFromCoord(geom.coordinates) });
      break;
    case 'MultiPoint':
      for (const co of geom.coordinates) {
        out.push({ ...common, type: 'POINT', position: pointFromCoord(co) });
      }
      break;
    case 'LineString':
      out.push({
        ...common,
        type: 'LWPOLYLINE',
        vertices: geom.coordinates.map(pointFromCoord),
        closed: false,
      });
      break;
    case 'MultiLineString':
      for (const part of geom.coordinates) {
        out.push({
          ...common,
          type: 'LWPOLYLINE',
          vertices: part.map(pointFromCoord),
          closed: false,
        });
      }
      break;
    case 'Polygon': {
      // The first ring is the outer boundary; subsequent rings are
      // holes. We model this as a single HATCH (so picking + filling
      // honour the holes via even-odd) PLUS one stroked closed
      // polyline per ring (so the boundary lines are always visible
      // even when "Fill faces" is off).
      const loops = geom.coordinates.map((ring) => ring.map(pointFromCoord));
      if (loops.length && loops[0].length >= 3) {
        out.push({ ...common, type: 'HATCH', loops });
      }
      // The outlines get their own copies of the ring points: the
      // viewer recentres every entity in place, and shared point
      // objects were shifted twice (coordinates and basemaps ended up
      // off by the file origin).
      for (const ring of loops) {
        if (ring.length >= 2) {
          out.push({
            ...common,
            type: 'LWPOLYLINE',
            vertices: ring.map((p) => ({ ...p })),
            closed: true,
          });
        }
      }
      break;
    }
    case 'MultiPolygon':
      for (const poly of geom.coordinates) {
        // Each polygon in a MultiPolygon is its own ring set.
        out.push(...geomToEntities({ type: 'Polygon', coordinates: poly }, common));
      }
      break;
    default:
      // GeometryCollection / unknown → skipped silently. Shapefiles
      // never produce GeometryCollection in practice.
      break;
  }
  return out;
}

// ─── Zip vs. raw .shp routing ────────────────────────────────────────
// Returns an array of `{ name, shpBuf, dbfBuf?, prjText? }` describing
// every shapefile we found inside the input. A plain `.shp` upload
// produces a single entry; a `.zip` may produce many.
async function unpackInput(file) {
  const lname = file.name.toLowerCase();
  if (lname.endsWith('.zip')) {
    const JSZip = await loadJSZip();
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const shapes = new Map(); // base name → entry
    const ensure = (base) => {
      if (!shapes.has(base)) shapes.set(base, { name: base });
      return shapes.get(base);
    };
    for (const entryName of Object.keys(zip.files)) {
      // Strip directory components — many distributors zip the file
      // inside a folder. We only care about the base name and the
      // extension.
      const file = zip.files[entryName];
      if (file.dir) continue;
      const m = /([^/\\]+?)\.(shp|dbf|prj|shx|cpg)$/i.exec(entryName);
      if (!m) continue;
      const base = m[1];
      const ext = m[2].toLowerCase();
      const e = ensure(base);
      if (ext === 'shp')        e.shpBuf = await file.async('arraybuffer');
      else if (ext === 'dbf')   e.dbfBuf = await file.async('arraybuffer');
      else if (ext === 'prj')   e.prjText = await file.async('string');
      else if (ext === 'cpg')   e.cpgText = (await file.async('string')).trim();
      // .shx is the index file — shpjs doesn't need it for sequential
      // parsing, so we ignore it.
    }
    const out = [];
    for (const e of shapes.values()) {
      if (e.shpBuf) out.push(e);
    }
    if (!out.length) {
      throw new ViewerFileError('the ZIP contains no .shp file.');
    }
    return out;
  }
  // Plain .shp upload — no attributes, no projection. Better than
  // nothing; we'll show the geometry and tell the user to bundle a
  // .dbf next time.
  if (lname.endsWith('.shp')) {
    return [{ name: file.name.replace(/\.shp$/i, ''), shpBuf: await file.arrayBuffer() }];
  }
  throw new ViewerFileError('drop a .shp file or a .zip with the shapefile parts (.shp, .dbf, .shx).');
}

// ─── Public loader ───────────────────────────────────────────────────
export async function loadShapefileEntities(file) {
  const shpjs = await loadShpjs();
  const inputs = await unpackInput(file);

  const entities = [];
  const layersByName = {};
  const attrByEntity = new WeakMap(); // entity → attribute object (for selection panel)
  let firstPrj = '';
  let totalFeatures = 0;

  for (const input of inputs) {
    // shpjs.parseShp returns an array of GeoJSON-shaped geometries.
    // We pass an empty/null prj so it does NOT reproject — survey
    // shapefiles must keep their native coordinates.
    const geometries = shpjs.parseShp(input.shpBuf, null);
    let attributes = [];
    if (input.dbfBuf) {
      try {
        attributes = shpjs.parseDbf(input.dbfBuf, input.cpgText || 'utf-8');
      } catch (err) {
        // A malformed .dbf shouldn't block us from showing geometry.
        // Fall back to empty attributes and warn so the user can fix
        // the file if they care about the metadata.
        console.warn('[shapefile-loader] dbf parse failed, geometry only:', err);
      }
    }
    const layerName = input.name || 'shape';
    if (!layersByName[layerName]) {
      layersByName[layerName] = { name: layerName, _visible: true };
    }
    const common = { layer: layerName };
    for (let i = 0; i < geometries.length; i++) {
      const ents = geomToEntities(geometries[i], common);
      const attrs = attributes[i];
      // One feature = one selectable object (its fill and outlines).
      const group = ents.length > 1 ? { kind: 'Feature', layer: layerName, index: i + 1, geometry: geometries[i]?.type || '' } : null;
      for (const ent of ents) {
        if (attrs) attrByEntity.set(ent, attrs);
        if (group) ent._group = group;
        entities.push(ent);
      }
      if (ents.length) totalFeatures++;
    }
    if (!firstPrj && input.prjText) firstPrj = input.prjText;
  }

  if (!entities.length) {
    throw new ViewerFileError('it contains no shapes that can be drawn.');
  }

  // ─── Color resolution ──────────────────────────────────────────────
  // One color per layer, recomputed when the BG flips (so light-mode
  // gets darker hues, dark-mode brighter ones). Cached per call so we
  // don't recompute the same hue 10k times for a dense layer.
  const resolveColor = (entity, bgLight) => {
    const rgb = layerColor(entity.layer || 'shape', bgLight);
    return { rgb, css: rgbToCss(rgb) };
  };

  // ─── Selection panel extras ────────────────────────────────────────
  // The viewer calls this when the user picks an entity. We surface
  // the .dbf attributes as readable rows. Long string values are
  // truncated so the side panel doesn't blow up the layout.
  const extraInfo = (entity) => {
    const attrs = attrByEntity.get(entity);
    if (!attrs) return [];
    const rows = [];
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      let s = String(v);
      if (s.length > 60) s = s.slice(0, 57) + '…';
      rows.push([k, s]);
    }
    return rows;
  };

  const layerCount = Object.keys(layersByName).length;
  const summary = `Shapefile loaded: ${totalFeatures} feature${totalFeatures === 1 ? '' : 's'}, `
    + `${entities.length} geometr${entities.length === 1 ? 'y' : 'ies'}, `
    + `${layerCount} layer${layerCount === 1 ? '' : 's'}`
    + (firstPrj ? ' · projection from .prj kept native (no reprojection)' : '');

  // Selection panel rows for a whole feature (fill + outlines).
  const groupInfo = (g, members, { fmtArea, colorText }) => {
    const hatch = members.find((m) => m.type === 'HATCH');
    const rows = [
      ['Type', g.geometry || 'Feature'],
      ['Layer', g.layer],
      ['Feature', `#${g.index}`],
      ['Color', colorText(members[0])],
    ];
    if (hatch) rows.push(['Area', fmtArea(hatchAreaOf(hatch))]);
    return rows;
  };

  return {
    entities,
    layersByName,
    resolveColor,
    extraInfo,
    groupInfo,
    summary,
    // Surfaced for future use (CRS-aware features like the upcoming
    // basemap will read this to pick a default projection).
    prj: firstPrj,
  };
}
