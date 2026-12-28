// Messdaten aus Geräten und Punktlisten: Leica GSI-8/16, // overfit-ok: Dateiformate der Branche, keine Beispieldaten
// LandXML (Punkte, Anzahl DGM-Dreiecke), Trimble JobXML/JXL (Punkte mit Code), Koordinatenlisten (KOO/KOR/TXT/CSV:
// Nr Rechtswert Hochwert Höhe). Ergebnis: Punkttabelle + Punktskizze im gemeinsamen 2D-Modell. Ohne DOM (Worker).

import { VectorBuilder, type VectorModel } from "./vector";

interface SurveyPoint {
  id: string;
  e?: number;
  n?: number;
  h?: number;
  code?: string;
  extra?: Record<string, string>;
}

const num = (s: string | undefined) => {
  if (s === undefined) return undefined;
  const v = Number(s.trim().replace(",", "."));
  return Number.isFinite(v) ? v : undefined;
};

/** GSI-Einheit (6. Stelle der Wortinfo) → Faktor auf Meter bzw. Grad/gon */
function gsiValue(word: string): { wi: number; value: string; num?: number } | null {
  const m = /^\*?(\d{2})([0-9.]{4})([+-])(\S+)$/.exec(word);
  if (!m) return null;
  const wi = Number(m[1]);
  const info = m[2]!;
  const unit = info[info.length - 1];
  const raw = m[4]!;
  const sign = m[3] === "-" ? -1 : 1;
  const digits = Number(raw);
  let value: number | undefined;
  if (Number.isFinite(digits)) {
    const f = unit === "0" ? 1e-3 : unit === "1" ? 3.048e-4 : unit === "6" ? 1e-4 : unit === "7" ? 3.048e-5 : unit === "8" ? 1e-5 : unit === "2" || unit === "3" ? 1e-5 : 1e-3;
    value = sign * digits * f;
  }
  return { wi, value: raw.replace(/^0+(?=\w)/, ""), num: value };
}

export function parseGsi(text: string): SurveyPoint[] {
  const out: SurveyPoint[] = [];
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().replace(/^\*/, "").split(/\s+/).filter(Boolean);
    let p: SurveyPoint | null = null;
    for (const w of words) {
      const v = gsiValue(w);
      if (!v) continue;
      if (v.wi === 11) p = { id: v.value, extra: {} };
      if (!p) continue;
      if (v.wi === 81) p.e = v.num;
      else if (v.wi === 82) p.n = v.num;
      else if (v.wi === 83) p.h = v.num;
      else if (v.wi === 71 || v.wi === 41) p.code = v.value;
      else if (v.wi === 21) p.extra!.hz = v.num?.toFixed(5) ?? v.value;
      else if (v.wi === 22) p.extra!.v = v.num?.toFixed(5) ?? v.value;
      else if (v.wi === 31) p.extra!.sd = v.num?.toFixed(4) ?? v.value;
      else if (v.wi === 32) p.extra!.hd = v.num?.toFixed(4) ?? v.value;
      else if (v.wi === 87) p.extra!.th = v.num?.toFixed(3) ?? v.value;
    }
    if (p) out.push(p);
  }
  return out;
}

const tagText = (block: string, tag: string) => new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`, "i").exec(block)?.[1]?.trim();

export function parseLandXml(text: string): { points: SurveyPoint[]; faces: number; surfaces: number } {
  const points: SurveyPoint[] = [];
  for (const m of text.matchAll(/<CgPoint\b([^>]*)>([^<]*)<\/CgPoint>/gi)) {
    const attrs = m[1]!;
    const name = /\b(?:name|oID|pntRef)="([^"]*)"/i.exec(attrs)?.[1] ?? String(points.length + 1);
    const code = /\bcode="([^"]*)"/i.exec(attrs)?.[1];
    // LandXML: „Nord Ost Höhe“
    const [n, e, h] = m[2]!.trim().split(/\s+/).map(Number);
    points.push({ id: name, n, e, h, code });
  }
  const faces = (text.match(/<F\b/g) ?? []).length;
  const surfaces = (text.match(/<Surface\b/g) ?? []).length;
  return { points, faces, surfaces };
}

export function parseJobXml(text: string): SurveyPoint[] {
  const points = new Map<string, SurveyPoint>();
  for (const m of text.matchAll(/<PointRecord\b[^>]*>([\s\S]*?)<\/PointRecord>/gi)) {
    const block = m[1]!;
    if (/<Deleted>\s*true/i.test(block)) continue;
    const id = tagText(block, "Name") ?? "";
    const grid = /<(?:Grid|ComputedGrid)\b[^>]*>([\s\S]*?)<\/(?:Grid|ComputedGrid)>/i.exec(block)?.[1] ?? "";
    const p: SurveyPoint = { id, n: num(tagText(grid, "North")), e: num(tagText(grid, "East")), h: num(tagText(grid, "Elevation")), code: tagText(block, "Code") };
    if (p.e === undefined && p.n === undefined) {
      const wgs = /<WGS84\b[^>]*>([\s\S]*?)<\/WGS84>/i.exec(block)?.[1];
      if (wgs) (p.n = num(tagText(wgs, "Latitude"))), (p.e = num(tagText(wgs, "Longitude"))), (p.h = num(tagText(wgs, "Height")));
    }
    // jüngste Messung gilt (JobXML speichert jeden Stand)
    points.set(id || String(points.size + 1), p);
  }
  return [...points.values()];
}

/** Koordinatenliste: je Zeile Nr + 2–3 Zahlen (Trenner Leerzeichen, Tab, ; oder ,) */
export function parseCoordList(text: string): SurveyPoint[] {
  const out: SurveyPoint[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^[#;!*]/.test(t)) continue;
    const parts = t.includes(";") ? t.split(";") : t.includes("\t") ? t.split("\t") : t.split(/\s+|,(?=\s*-?\d)/);
    const cells = parts.map((p) => p.trim()).filter(Boolean);
    if (cells.length < 3) continue;
    const nums = cells.slice(1).map(num);
    if (nums[0] === undefined || nums[1] === undefined) continue;
    out.push({ id: cells[0]!, e: nums[0], n: nums[1], h: nums[2], code: cells.slice(4).join(" ") || undefined });
  }
  return out;
}

/** Wirkt der Text wie eine Koordinatenliste? (≥ 80 % der ersten Zeilen: Nr + 2 Zahlen) */
export function looksLikeCoordList(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 50);
  if (lines.length < 3) return false;
  return parseCoordList(lines.join("\n")).length >= lines.length * 0.8;
}

export function surveyModel(text: string, ext: string): VectorModel {
  // .jxl ist auch JPEG XL (Bild): ohne XML-Kopf keine Trimble-Datei – nächste Stufe der Vorschau
  if ((ext === "jxl" || ext === "landxml") && !/^\s*</.test(text.slice(0, 200))) throw new Error("kein XML"); // i18n-ignore (interner Fehler, nächste Stufe)
  let points: SurveyPoint[];
  let format: string;
  const info: [string, string][] = [];
  if (/<LandXML[\s>]/i.test(text)) {
    const r = parseLandXml(text);
    points = r.points;
    format = "LandXML";
    if (r.surfaces) info.push(["surfaces", String(r.surfaces)], ["faces", String(r.faces)]);
  } else if (/<JOBFile[\s>]/i.test(text)) {
    points = parseJobXml(text);
    format = "Trimble JobXML";
  } else if (ext === "gsi" || /^\*?11[0-9.]{4}[+-]/m.test(text)) {
    points = parseGsi(text);
    format = /^\*/m.test(text) ? "Leica GSI-16" : "Leica GSI-8";
  } else {
    points = parseCoordList(text);
    format = ext.toUpperCase() || "TXT";
  }
  const b = new VectorBuilder();
  const layers = new Map<string, number>();
  for (const p of points) {
    if (p.e === undefined || p.n === undefined) continue;
    const code = p.code ?? "";
    let l = layers.get(code);
    if (l === undefined) layers.set(code, (l = b.layer(code || "points")));
    // Rechtswert nach rechts, Hochwert nach oben
    b.point({ x: p.e, y: p.n, l, label: p.id });
  }
  const extraCols = [...new Set(points.flatMap((p) => Object.keys(p.extra ?? {})))];
  const columns = ["id", "e", "n", "h", "code", ...extraCols];
  const f = (v: number | undefined, digits: number) => (v === undefined ? "" : v.toFixed(digits));
  const rows = points.slice(0, 5000).map((p) => [p.id, f(p.e, 3), f(p.n, 3), f(p.h, 3), p.code ?? "", ...extraCols.map((k) => p.extra?.[k] ?? "")]);
  info.unshift(["format", format], ["points", String(points.length)]);
  const withCoords = points.filter((p) => p.e !== undefined && p.n !== undefined).length;
  if (withCoords !== points.length) info.push(["withCoords", String(withCoords)]);
  return b.build("survey", info, { table: { columns, rows, total: points.length } });
}
