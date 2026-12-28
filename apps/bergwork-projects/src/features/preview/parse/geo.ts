// Geodaten → 2D-Modell: GeoJSON direkt, Shape (shpjs + proj4, MIT; mit .prj nach WGS84 umgerechnet), KML/KMZ/GPX
// (togeojson, BSD-2 – braucht DOMParser, läuft deshalb im Fenster, nicht im Worker). Ohne Hintergrundkarte: keine
// Fremddienste, Daten bleiben auf dem Gerät.

import { VectorBuilder, type VectorModel } from "./vector";

type Geometry = { type: string; coordinates?: any; geometries?: Geometry[] };
type Feature = { type: "Feature"; geometry: Geometry | null; properties?: Record<string, unknown> | null };

function featuresOf(json: any): Feature[] {
  if (!json) return [];
  if (Array.isArray(json)) return json.flatMap(featuresOf);
  if (json.type === "FeatureCollection") return (json.features ?? []) as Feature[];
  if (json.type === "Feature") return [json as Feature];
  if (json.type && (json.coordinates || json.geometries)) return [{ type: "Feature", geometry: json as Geometry, properties: {} }];
  return [];
}

const LAYER = { polygon: "polygon", line: "line", point: "point" } as const;

export function geoModel(json: unknown, format: string, extraInfo: [string, string][] = []): VectorModel {
  const features = featuresOf(json);
  const b = new VectorBuilder();
  const lp = b.layer(LAYER.polygon);
  const ll = b.layer(LAYER.line);
  const lpt = b.layer(LAYER.point);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const seen = (c: number[]) => {
    if (c[0]! < minX) minX = c[0]!;
    if (c[0]! > maxX) maxX = c[0]!;
    if (c[1]! < minY) minY = c[1]!;
    if (c[1]! > maxY) maxY = c[1]!;
  };
  const types = new Map<string, number>();
  const walk = (g: Geometry | null | undefined, label?: string) => {
    if (!g) return;
    types.set(g.type, (types.get(g.type) ?? 0) + 1);
    const c = g.coordinates;
    switch (g.type) {
      case "Point":
        seen(c);
        b.point({ x: c[0], y: c[1], l: lpt, label });
        break;
      case "MultiPoint":
        for (const p of c) seen(p), b.point({ x: p[0], y: p[1], l: lpt, label });
        break;
      case "LineString":
        c.forEach(seen);
        b.path(ll, c, false);
        break;
      case "MultiLineString":
        for (const line of c) line.forEach(seen), b.path(ll, line, false);
        break;
      case "Polygon":
        for (const ring of c) ring.forEach(seen), b.path(lp, ring, true);
        break;
      case "MultiPolygon":
        for (const poly of c) for (const ring of poly) ring.forEach(seen), b.path(lp, ring, true);
        break;
      case "GeometryCollection":
        for (const x of g.geometries ?? []) walk(x, label);
        break;
    }
  };
  const columns = new Set<string>();
  for (const f of features.slice(0, 500)) for (const k of Object.keys(f.properties ?? {})) if (columns.size < 40) columns.add(k);
  const labelKey = [...columns].find((k) => /^(name|bezeichnung|label|title|id|nr|flurst|pnr)$/i.test(k));
  for (const f of features) walk(f.geometry, labelKey ? String(f.properties?.[labelKey] ?? "") || undefined : undefined);
  const geographic = minX >= -180.0001 && maxX <= 180.0001 && minY >= -90.0001 && maxY <= 90.0001;
  const cols = [...columns];
  const rows = features.slice(0, 500).map((f) => cols.map((k) => fmt(f.properties?.[k])));
  const info: [string, string][] = [["format", format], ["features", String(features.length)], ...extraInfo];
  const typeText = [...types.entries()].map(([k, v]) => `${k} ${v}`).join(", ");
  if (typeText) info.push(["types", typeText]);
  if (Number.isFinite(minX)) info.push(["extent", `${round(minX)} … ${round(maxX)} × ${round(minY)} … ${round(maxY)}`]);
  return b.build("geo", info, { geographic, table: cols.length ? { columns: cols, rows, total: features.length } : undefined });
}

const round = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(1) : v.toFixed(5));
const fmt = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Shapefile aus .shp (+ .dbf, .prj, .cpg, falls vorhanden) */
export async function shapeModel(shp: Uint8Array, siblings: { dbf?: Uint8Array | null; prj?: string | null; cpg?: string | null }): Promise<VectorModel> {
  const { parseShp, parseDbf, combine } = await import("shpjs");
  const geoms = parseShp(shp, siblings.prj ?? undefined);
  const props = siblings.dbf ? parseDbf(siblings.dbf, siblings.cpg ?? undefined) : undefined;
  const fc = combine([geoms, props]);
  const crs = siblings.prj ? /^(?:PROJCS|GEOGCS|PROJCRS|GEOGCRS)\["([^"]+)"/.exec(siblings.prj)?.[1] : undefined;
  return geoModel(fc, "Shape", crs ? [["crs", crs]] : []);
}

/** KML, KMZ (ZIP mit doc.kml) und GPX – im Fenster (DOMParser) */
export async function xmlGeoModel(bytes: Uint8Array, ext: string): Promise<VectorModel> {
  let data = bytes;
  if (ext === "kmz") {
    const { unzipSync } = await import("fflate");
    const files = unzipSync(bytes, { filter: (f) => f.name.toLowerCase().endsWith(".kml") });
    data = files["doc.kml"] ?? Object.values(files)[0] ?? new Uint8Array();
  }
  const text = new TextDecoder().decode(data); // kodierung-ok: KML/GPX sind XML in UTF-8 (Standard der Formate), Vorschau liest nur
  const dom = new DOMParser().parseFromString(text, "application/xml");
  const tg = await import("@tmcw/togeojson");
  const fc = ext === "gpx" ? tg.gpx(dom) : tg.kml(dom);
  return geoModel(fc, ext.toUpperCase());
}
