// DXF (und DWG nach der Umwandlung durch acadrust in Rust) → 2D-Modell. dxf 5.3.1 (MIT) liest und löst Blöcke auf;
// Linienzüge, Bögen, Kreise, Ellipsen, Splines über die Bibliothek, Texte selbst (Lage, Höhe, Drehung).
// Strahlen/Konstruktionslinien (XLINE/RAY) bleiben weg – sie zerdrücken sonst die Ausdehnung.

import { parseString, denormalise, colors } from "dxf";
import entityToPolylineMod from "dxf/lib/entityToPolyline";
import applyTransformsMod from "dxf/lib/applyTransforms";
import { VectorBuilder, hex, type VectorModel } from "./vector";

type Entity = Record<string, any> & { type: string; layer?: string; transforms?: any[] };
const entityToPolyline: (e: Entity) => number[][] = (entityToPolylineMod as { default?: unknown }).default as never ?? entityToPolylineMod;
const applyTransforms: (p: number[][], t: unknown[]) => number[][] = (applyTransformsMod as { default?: unknown }).default as never ?? applyTransformsMod;

const LINEAR = new Set(["LINE", "LWPOLYLINE", "POLYLINE", "CIRCLE", "ELLIPSE", "ARC", "SPLINE"]);

/** MTEXT-Formatierung entfernen: \P Absatz, {\fArial|b0;…}, \A1; usw. */
export function plainMtext(s: string): string {
  return s
    .replace(/\\P/g, "\n")
    .replace(/\\[ACcFfHhQqTtWw][^;]*;/g, "")
    .replace(/\\[LlOoKk]/g, "")
    .replace(/\\S([^;]*?)[\^#/]([^;]*?);/g, "$1/$2")
    .replace(/[{}]/g, "")
    .replace(/%%[cC]/g, "⌀")
    .replace(/%%[dD]/g, "°")
    .replace(/%%[pP]/g, "±")
    .replace(/%%[uUoO]/g, "")
    .replace(/\\~/g, " ")
    .replace(/\\\\/g, "\\");
}

const aci = (n: number | undefined): string | null => {
  if (n === undefined || n === 0 || n === 256 || n === 7 || !(colors as number[][])[Math.abs(n)]) return null; // 7 = weiß/schwarz → Vordergrund
  return hex((colors as number[][])[Math.abs(n)]!);
};

export function dxfModel(text: string, label = "DXF"): VectorModel {
  const parsed = parseString(text) as { header?: Record<string, any>; tables?: { layers?: Record<string, any> }; entities: Entity[]; blocks?: unknown[] };
  const b = new VectorBuilder();
  const layerTable = parsed.tables?.layers ?? {};
  for (const [name, l] of Object.entries(layerTable)) {
    const off = typeof l.colorNumber === "number" && l.colorNumber < 0;
    const frozen = typeof l.flags === "number" && (l.flags & 1) === 1;
    b.layer(name, aci(l.colorNumber), !off && !frozen);
  }
  const entities = denormalise(parsed) as Entity[];
  const types = new Map<string, number>();
  for (const e of entities) {
    types.set(e.type, (types.get(e.type) ?? 0) + 1);
    const l = b.layer(e.layer ?? "0");
    const color = typeof e.colorNumber === "number" && e.colorNumber !== 256 ? b.color(aci(e.colorNumber)) : -1;
    const tr = e.transforms ?? [];
    try {
      if (LINEAR.has(e.type)) {
        const pts = applyTransforms(entityToPolyline(e), tr);
        const closed = e.type === "CIRCLE" || ((e.type === "LWPOLYLINE" || e.type === "POLYLINE") && !!e.closed);
        b.path(l, pts, closed, color);
      } else if (e.type === "TEXT" || e.type === "MTEXT" || e.type === "ATTRIB") {
        const scale = tr.reduce((s: number, t: { scaleY?: number }) => s * Math.abs(t.scaleY ?? 1), 1);
        const rot0 = e.type === "MTEXT" ? (e.xAxisX !== undefined ? (Math.atan2(e.xAxisY ?? 0, e.xAxisX) * 180) / Math.PI : (e.rotation ?? 0)) : (e.rotation ?? 0);
        const rot = tr.reduce((r: number, t: { rotation?: number }) => r + (t.rotation ?? 0), rot0);
        // TEXT mit Ausrichtung: Ausrichtungspunkt (11/21) statt Einfügepunkt
        const useAlign = e.type !== "MTEXT" && (e.hAlign || e.vAlign) && e.x2 !== undefined;
        const [p] = applyTransforms([[useAlign ? e.x2 : e.x, useAlign ? e.y2 : e.y]], tr);
        const raw = e.type === "MTEXT" ? plainMtext(e.string ?? "") : plainMtext(e.string ?? e.text ?? "");
        b.text({ x: p![0]!, y: p![1]!, h: (e.textHeight ?? e.nominalTextHeight ?? 1) * scale, r: rot, t: raw, l, c: color >= 0 ? b.colors[color]! : null });
      } else if (e.type === "POINT") {
        const [p] = applyTransforms([[e.x, e.y]], tr);
        b.point({ x: p![0]!, y: p![1]!, l });
      } else if (e.type === "SOLID" || e.type === "3DFACE") {
        const corners = (e.corners ?? e.vertices ?? []).map((v: { x: number; y: number }) => [v.x, v.y]);
        if (corners.length >= 3) b.path(l, applyTransforms(corners, tr), true, color);
      } else if (e.type === "HATCH") {
        for (const loop of e.boundary?.polylines ?? e.boundaries ?? []) {
          const pts = Array.isArray(loop) ? loop : loop.vertices;
          if (pts?.length) b.path(l, applyTransforms(pts.map((v: any) => (Array.isArray(v) ? v : [v.x, v.y])), tr), true, color);
        }
      }
    } catch {
      // einzelne kaputte Objekte überspringen
    }
  }
  const header = parsed.header ?? {};
  const units = ["", "in", "ft", "mi", "mm", "cm", "m", "km"][header.insUnits as number] ?? "";
  const info: [string, string][] = [
    ["format", label],
    ["objects", String(entities.length)],
    ["layers", String(b.layers.length)],
  ];
  if (header.version ?? header.acadVersion) info.push(["version", String(header.version ?? header.acadVersion)]);
  if (units) info.push(["units", units]);
  const top = [...types.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(", ");
  if (top) info.push(["types", top]);
  return b.build("cad", info);
}
