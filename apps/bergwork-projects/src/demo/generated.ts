// Deterministische Inhalte für generierte Beispieldateien (Seed → immer derselbe Plan, dasselbe Foto …).
// Vorschau (SVG) und Download (PDF, XLSX, DOCX, DXF, LAS) rechnen mit denselben Daten; Fachtexte (Gebiete, Straßen,
// Sätze, Positionen) kommen aus dem Profil des Beispielmandanten (`profiles.ts`).

import type { DemoProfile } from "./profiles";

export type Pt = [number, number];

export function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- Lageplan

export interface Lot {
  pts: Pt[];
  label: string;
  target: boolean;
  area: number;
}

export interface PlanGeometry {
  lots: Lot[];
  buildings: { pts: Pt[]; main: boolean }[];
  road: { top: Pt[]; bottom: Pt[]; name: string };
  trees: [number, number, number][];
  area: string;
  scale: string;
}

function polygonArea(pts: Pt[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a / 2);
}

function shrink(pts: Pt[], factor: number, dx = 0, dy = 0): Pt[] {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return pts.map(([x, y]) => [cx + (x - cx) * factor + dx, cy + (y - cy) * factor + dy]);
}

/** Zeichenfläche 420 × 297 (A3 quer), Planfeld bis y = 250 */
export function planGeometry(seed: number, profile: DemoProfile): PlanGeometry {
  const r = rng(seed);
  const lots: Lot[] = [];
  const buildings: PlanGeometry["buildings"] = [];
  const base = 1100 + Math.floor(r() * 600);
  const grid = (x0: number, x1: number, y0: number, y1: number, cols: number, rows: number) => {
    const v: Pt[][] = [];
    for (let i = 0; i <= cols; i += 1) {
      v.push([]);
      for (let j = 0; j <= rows; j += 1) {
        const edgeX = i === 0 || i === cols;
        const edgeY = j === 0 || j === rows;
        const dx = (x1 - x0) / cols;
        const dy = (y1 - y0) / rows;
        v[i]!.push([x0 + i * dx + (edgeX ? 0 : (r() - 0.5) * dx * 0.45), y0 + j * dy + (edgeY ? 0 : (r() - 0.5) * dy * 0.35)]);
      }
    }
    return v;
  };
  const top = grid(14, 406, 14, 160, 5, 2);
  const bottom = grid(14, 406, 206, 250, 4, 1);
  const target = Math.floor(r() * 10);
  let k = 0;
  for (const [v, cols, rows] of [[top, 5, 2], [bottom, 4, 1]] as const) {
    for (let i = 0; i < cols; i += 1) {
      for (let j = 0; j < rows; j += 1) {
        const pts: Pt[] = [v[i]![j]!, v[i + 1]![j]!, v[i + 1]![j + 1]!, v[i]![j + 1]!];
        const isTarget = k === target;
        const sub = r() < 0.35 ? `/${1 + Math.floor(r() * 6)}` : "";
        lots.push({ pts, label: `${base + k * 3}${sub}`, target: isTarget, area: Math.round(polygonArea(pts) * 0.62) });
        if (isTarget) buildings.push({ pts: shrink(pts, 0.42, 0, -4), main: true });
        else if (r() < 0.6) buildings.push({ pts: shrink(pts, 0.3 + r() * 0.12, (r() - 0.5) * 16, (r() - 0.5) * 10), main: false });
        k += 1;
      }
    }
  }
  const wave = r() * 6;
  const roadTop: Pt[] = [];
  const roadBottom: Pt[] = [];
  for (let x = 14; x <= 406; x += 28) {
    const y = 172 + Math.sin(x / 70 + wave) * 4;
    roadTop.push([x, y]);
    roadBottom.push([x, y + 24]);
  }
  const trees: PlanGeometry["trees"] = [];
  for (let i = 0; i < 14; i += 1) trees.push([20 + r() * 380, 20 + r() * 140, 3 + r() * 4]);
  const { streets, areas } = profile.plan;
  return {
    lots,
    buildings,
    road: { top: roadTop, bottom: roadBottom, name: streets[Math.floor(r() * streets.length)]! },
    trees,
    area: areas[Math.floor(r() * areas.length)]!,
    scale: ["1:250", "1:500", "1:1000"][Math.floor(r() * 3)]!,
  };
}

export const centroid = (pts: Pt[]): Pt => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
export const ptsAttr = (pts: Pt[]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

/** DXF (R12, ENTITIES): Grundstücksgrenzen, Gebäude, Beschriftung; Koordinaten in Metern */
export function planDxf(seed: number, profile: DemoProfile): string {
  const geo = planGeometry(seed, profile);
  const m = (x: number, y: number) => [32_500 + x * 0.36, 97_000 + (297 - y) * 0.36] as const;
  const out: string[] = ["0", "SECTION", "2", "ENTITIES"];
  const poly = (pts: Pt[], layer: string) => {
    pts.forEach((p, i) => {
      const [x1, y1] = m(...p);
      const [x2, y2] = m(...pts[(i + 1) % pts.length]!);
      out.push("0", "LINE", "8", layer, "10", x1.toFixed(3), "20", y1.toFixed(3), "30", "0", "11", x2.toFixed(3), "21", y2.toFixed(3), "31", "0");
    });
  };
  for (const p of geo.lots) {
    poly(p.pts, "GRENZE");
    const [cx, cy] = centroid(p.pts);
    const [x, y] = m(cx, cy);
    out.push("0", "TEXT", "8", "TEXT", "10", x.toFixed(3), "20", y.toFixed(3), "30", "0", "40", "1.5", "1", p.label);
  }
  for (const b of geo.buildings) poly(b.pts, "GEBAEUDE");
  out.push("0", "ENDSEC", "0", "EOF");
  return out.join("\r\n");
}

// ---------------------------------------------------------------- Punktwolke

export interface CloudPoint {
  x: number;
  y: number;
  z: number;
}

/** Gelände 60 × 40 m, Höhe 0…1 normiert (z in Metern über 480) */
export function pointCloud(seed: number, count = 1600): CloudPoint[] {
  const r = rng(seed);
  const a = 1 + r() * 2;
  const b = 1 + r() * 2;
  const ph = r() * 6;
  const out: CloudPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const x = r();
    const y = r();
    let z = 0.45 + 0.25 * Math.sin(x * a * 3 + ph) * Math.cos(y * b * 2) + 0.2 * x - 0.1 * y + (r() - 0.5) * 0.04;
    // Gebäude als Quader
    if (x > 0.55 && x < 0.72 && y > 0.3 && y < 0.5) z += 0.35;
    out.push({ x, y, z: Math.max(0, Math.min(1, z)) });
  }
  return out;
}

export function heightColor(z: number): string {
  const stops: [number, number, number][] = [[42, 76, 160], [38, 150, 140], [120, 190, 80], [235, 200, 70], [225, 95, 60]];
  const t = Math.max(0, Math.min(0.9999, z)) * (stops.length - 1);
  const i = Math.floor(t);
  const f = t - i;
  const c = stops[i]!.map((v, k) => Math.round(v + (stops[i + 1]![k]! - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

// ---------------------------------------------------------------- Tabelle

export interface SheetData {
  title: string;
  head: string[];
  rows: (string | number)[][];
}

export function sheetData(seed: number, profile: DemoProfile, title = "Tabelle"): SheetData {
  if (!seed) return { title, head: ["A", "B", "C", "D", "E"], rows: [] };
  const r = rng(seed);
  const n = 6 + Math.floor(r() * 5);
  const rows: (string | number)[][] = [];
  for (let i = 0; i < n; i += 1) {
    const qty = Math.round((1 + r() * 14) * 2) / 2;
    const price = Math.round(30 + r() * 120);
    const { positions, units } = profile;
    rows.push([positions[(i + seed) % positions.length]!, qty, units[Math.floor(r() * units.length)]!, price, Math.round(qty * price * 100) / 100]);
  }
  return { title, head: profile.sheetHead, rows };
}

export const fmtNum = (v: string | number, locale = "de-DE") => (typeof v === "number" ? v.toLocaleString(locale, { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 }) : v);

// ---------------------------------------------------------------- Dokument

export interface DocData {
  title: string;
  date: string;
  paragraphs: string[];
  table: boolean;
}

export function docData(seed: number, profile: DemoProfile, title = "Dokument"): DocData {
  if (!seed) return { title, date: "", paragraphs: [], table: false };
  const r = rng(seed);
  const paragraphs: string[] = [];
  const count = 3 + Math.floor(r() * 3);
  for (let i = 0; i < count; i += 1) {
    const len = 2 + Math.floor(r() * 3);
    const parts: string[] = [];
    for (let j = 0; j < len; j += 1) parts.push(profile.sentences[Math.floor(r() * profile.sentences.length)]!);
    paragraphs.push(parts.join(" "));
  }
  const d = new Date(2026, Math.floor(r() * 11), 1 + Math.floor(r() * 27));
  return { title, date: d.toLocaleDateString(profile.locale), paragraphs, table: r() < 0.5 };
}

/** Text in Zeilen umbrechen (ungefähre Zeichenbreite) */
export function wrap(text: string, chars: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if ((line + " " + word).trim().length > chars) {
      if (line) lines.push(line);
      line = word;
    } else line = `${line} ${word}`.trim();
  }
  if (line) lines.push(line);
  return lines;
}

// ---------------------------------------------------------------- Foto

export interface PhotoScene {
  sky: [string, string];
  sun: Pt | null;
  far: string;
  mid: string;
  near: string;
  field: string;
  mountains: Pt[][];
  hills: Pt[];
  trees: [number, number, number][];
  house: boolean;
  tripod: boolean;
  stripes: boolean;
}

const PALETTES = [
  { sky: ["#7fb3e6", "#dcecf8"], far: "#8aa0bd", mid: "#6f9a5d", near: "#557d43", field: "#9bbd5f" },
  { sky: ["#f2b37a", "#fde6c8"], far: "#a58f9d", mid: "#8a8a4f", near: "#6d6a35", field: "#c4a75a" },
  { sky: ["#b9c4cf", "#e6eaee"], far: "#98a3ae", mid: "#7c8f77", near: "#5f735a", field: "#8fa37e" },
  { sky: ["#5d93d1", "#bcd8f2"], far: "#7c90b0", mid: "#c48a3f", near: "#8d6a2e", field: "#d0a85a" },
] as const;

/** Bühne 400 × 300 */
export function photoScene(seed: number): PhotoScene {
  const r = rng(seed + 7);
  const p = PALETTES[Math.floor(r() * PALETTES.length)]!;
  const ridge = (y: number, amp: number, step: number): Pt[] => {
    const pts: Pt[] = [[0, 300]];
    for (let x = 0; x <= 400; x += step) pts.push([x, y - r() * amp]);
    pts.push([400, 300]);
    return pts;
  };
  const trees: PhotoScene["trees"] = [];
  const n = 3 + Math.floor(r() * 7);
  for (let i = 0; i < n; i += 1) trees.push([r() * 400, 190 + r() * 40, 10 + r() * 16]);
  return {
    sky: [p.sky[0], p.sky[1]],
    sun: r() < 0.6 ? [60 + r() * 280, 40 + r() * 40] : null,
    far: p.far,
    mid: p.mid,
    near: p.near,
    field: p.field,
    mountains: [ridge(130, 60, 40), ridge(165, 30, 25)],
    hills: ridge(205, 18, 50),
    trees: trees.sort((a, b) => a[1] - b[1]),
    house: r() < 0.55,
    tripod: r() < 0.5,
    stripes: r() < 0.6,
  };
}
