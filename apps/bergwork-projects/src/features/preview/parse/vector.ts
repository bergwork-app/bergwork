// Gemeinsames 2D-Modell für Pläne und Geodaten (DXF, DWG über acadrust → DXF, GeoJSON, KML, GPX, Shape,
// Messpunkte). Eine Darstellung (views/VectorView.tsx) zeichnet alles gleich: Linien je Ebene, Texte, Punkte.

export interface VectorLayer {
  name: string;
  /** Farbe „#rrggbb“ oder null = Vordergrund des Themas */
  color: string | null;
  /** Ebene beim Öffnen sichtbar (DXF: aus/gefroren = false) */
  visible: boolean;
  count: number;
}

export interface VectorText {
  x: number;
  y: number;
  /** Höhe in Zeichnungseinheiten */
  h: number;
  /** Drehung in Grad (gegen den Uhrzeigersinn) */
  r: number;
  t: string;
  l: number;
  c: string | null;
}

export interface VectorPoint {
  x: number;
  y: number;
  l: number;
  label?: string;
}

export interface VectorModel {
  kind: "cad" | "geo" | "survey";
  layers: VectorLayer[];
  /** je Linienzug: Ebene, Farbe (Index in `colors`, -1 = Ebenenfarbe), geschlossen, Anfang/Anzahl in `coords` (Paare) */
  paths: { l: number; c: number; closed: boolean; s: number; n: number }[];
  colors: string[];
  coords: Float64Array;
  texts: VectorText[];
  points: VectorPoint[];
  /** ganze Ausdehnung und robuster Ausschnitt (ohne einzelne Ausreißer weit draußen) */
  bounds: [number, number, number, number];
  view: [number, number, number, number];
  /** Länge/Breite (WGS84) – Darstellung staucht die Länge mit cos(Breite) */
  geographic?: boolean;
  /** Steckbrief: Anzahl, Version, Einheiten, Koordinatensystem … */
  info: [string, string][];
  /** Attribut-Tabelle (Geodaten): Spalten und erste Zeilen */
  table?: { columns: string[]; rows: string[][]; total: number };
  /** Grenze erreicht: nur ein Teil gezeichnet */
  truncated?: boolean;
}

export const MAX_COORDS = 6_000_000; // Paare
export const MAX_TEXTS = 20_000;

/** Baut ein Modell schrittweise (Worker) */
export class VectorBuilder {
  layers: VectorLayer[] = [];
  private layerIx = new Map<string, number>();
  colors: string[] = [];
  private colorIx = new Map<string, number>();
  paths: VectorModel["paths"] = [];
  private buf = new Float64Array(1 << 16);
  private len = 0;
  texts: VectorText[] = [];
  points: VectorPoint[] = [];
  truncated = false;

  layer(name: string, color: string | null = null, visible = true): number {
    let i = this.layerIx.get(name);
    if (i === undefined) {
      i = this.layers.length;
      this.layers.push({ name, color, visible, count: 0 });
      this.layerIx.set(name, i);
    }
    return i;
  }

  color(c: string | null): number {
    if (!c) return -1;
    let i = this.colorIx.get(c);
    if (i === undefined) {
      i = this.colors.length;
      this.colors.push(c);
      this.colorIx.set(c, i);
    }
    return i;
  }

  path(l: number, pts: ArrayLike<number> | number[][], closed = false, color = -1) {
    const flat = Array.isArray(pts) && Array.isArray(pts[0]);
    const n = flat ? (pts as number[][]).length : (pts as ArrayLike<number>).length / 2;
    if (n < 2) return;
    if (this.len / 2 + n > MAX_COORDS) {
      this.truncated = true;
      return;
    }
    while (this.len + n * 2 > this.buf.length) {
      const next = new Float64Array(this.buf.length * 2);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    const s = this.len / 2;
    let valid = 0;
    for (let i = 0; i < n; i += 1) {
      const x = flat ? (pts as number[][])[i]![0]! : (pts as ArrayLike<number>)[i * 2]!;
      const y = flat ? (pts as number[][])[i]![1]! : (pts as ArrayLike<number>)[i * 2 + 1]!;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      this.buf[this.len++] = x;
      this.buf[this.len++] = y;
      valid += 1;
    }
    if (valid < 2) {
      this.len = s * 2;
      return;
    }
    this.paths.push({ l, c: color, closed, s, n: valid });
    this.layers[l]!.count += 1;
  }

  text(t: VectorText) {
    if (!t.t.trim() || !Number.isFinite(t.x) || !Number.isFinite(t.y)) return;
    if (this.texts.length >= MAX_TEXTS) {
      this.truncated = true;
      return;
    }
    this.texts.push(t);
    this.layers[t.l]!.count += 1;
  }

  point(p: VectorPoint) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    this.points.push(p);
    this.layers[p.l]!.count += 1;
  }

  build(kind: VectorModel["kind"], info: [string, string][], extra: Partial<VectorModel> = {}): VectorModel {
    const coords = this.buf.slice(0, this.len);
    const xs: number[] = [];
    const ys: number[] = [];
    const step = Math.max(1, Math.floor(this.len / 2 / 200_000));
    for (let i = 0; i < this.len / 2; i += step) {
      xs.push(coords[i * 2]!);
      ys.push(coords[i * 2 + 1]!);
    }
    for (const p of this.points) xs.push(p.x), ys.push(p.y);
    for (const t of this.texts.slice(0, 5000)) xs.push(t.x), ys.push(t.y);
    const { bounds, view } = robustBounds(xs, ys);
    return { kind, layers: this.layers, paths: this.paths, colors: this.colors, coords, texts: this.texts, points: this.points, bounds, view, info, truncated: this.truncated, ...extra };
  }
}

/**
 * Ausdehnung und Ausschnitt: einzelne Objekte weit draußen (Strahlen, verirrte Blöcke bei 1e20) zerdrücken sonst
 * die ganze Zeichnung. Ausschnitt = 0,5–99,5-%-Quantil plus Rand, wenn die volle Ausdehnung viel größer ist.
 */
export function robustBounds(xs: number[], ys: number[]): { bounds: [number, number, number, number]; view: [number, number, number, number] } {
  if (!xs.length) return { bounds: [0, 0, 1, 1], view: [0, 0, 1, 1] };
  const sx = Float64Array.from(xs).sort();
  const sy = Float64Array.from(ys).sort();
  const q = (a: Float64Array, f: number) => a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))]!;
  const bounds: [number, number, number, number] = [sx[0]!, sy[0]!, sx[sx.length - 1]!, sy[sy.length - 1]!];
  const lo: [number, number, number, number] = [q(sx, 0.005), q(sy, 0.005), q(sx, 0.995), q(sy, 0.995)];
  const w = Math.max(lo[2] - lo[0], 1e-9);
  const h = Math.max(lo[3] - lo[1], 1e-9);
  const full = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]);
  const view: [number, number, number, number] = full > 3 * Math.max(w, h) ? [lo[0] - w * 0.05, lo[1] - h * 0.05, lo[2] + w * 0.05, lo[3] + h * 0.05] : bounds;
  if (view[2] - view[0] < 1e-9) (view[0] -= 1), (view[2] += 1);
  if (view[3] - view[1] < 1e-9) (view[1] -= 1), (view[3] += 1);
  return { bounds, view };
}

export const hex = (rgb: readonly number[]) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
