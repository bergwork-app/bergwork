// UI-independent helpers for the geo/3D viewer specs (viewers-geo-*.spec.ts):
// pixel statistics of a rendered stage, a tiny PNG encoder for fake map tiles, and UTM → WGS84.
import { expect, type Locator, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GEO_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'geo');
export const fixture = (name: string) => join(GEO_FIXTURES, name);
/** Drawing origin of plan.dxf / parcels.zip / cloud.xyz (ETRS89 / UTM 32N). */
export const E0 = 512400;
export const N0 = 5402300;

export type Rgb = [number, number, number];
export interface StageStats {
  w: number; h: number;
  /** Most common colour along the border (the background). */
  bg: Rgb;
  /** Pixels whose largest channel difference from bg exceeds `inkTolerance`. */
  ink: number;
  /** Bounding box of ink pixels in element coordinates (null when nothing is drawn). */
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Pixel counts per requested colour (max channel difference ≤ tolerance). */
  counts: Record<string, number>;
  /** Bounding box per requested colour (null when the colour does not occur). */
  boxes: Record<string, { x0: number; y0: number; x1: number; y1: number } | null>;
  /** 16 × 16 mean luminance grid, to detect that the picture changed. */
  grid: number[];
  /** Number of 8 × 8 px cells that contain ink (covered area; robust for sparse point clouds). */
  cells: number;
  /** Ink occupancy of the 8 × 8 px cells, row-major, '1' = has ink. */
  cellMask: string;
}

/**
 * Screenshot `target` and measure it in the page (no image library needed in Node).
 * `css` is applied only while the screenshot is taken (e.g. to hide floating overlays).
 */
export async function stageStats(page: Page, target: Locator, opts: {
  colors?: Record<string, [number, number, number, number]>;
  css?: string;
  inkTolerance?: number;
  region?: { x: number; y: number; w: number; h: number };
} = {}): Promise<StageStats> {
  const buf = await target.screenshot({ style: opts.css, animations: 'disabled', scale: 'css' });
  return page.evaluate(async ({ b64, colors, tol, region }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(img, 0, 0);
    const rx = region ? Math.max(0, Math.round(region.x)) : 0;
    const ry = region ? Math.max(0, Math.round(region.y)) : 0;
    const w = region ? Math.min(img.width - rx, Math.round(region.w)) : img.width;
    const h = region ? Math.min(img.height - ry, Math.round(region.h)) : img.height;
    const d = x.getImageData(rx, ry, w, h).data;
    const tally = new Map<number, number>();
    const at = (px: number, py: number) => (py * w + px) * 4;
    const border = (px: number, py: number) => {
      const i = at(px, py);
      const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      tally.set(key, (tally.get(key) || 0) + 1);
    };
    for (let px = 0; px < w; px += 2) { border(px, 0); border(px, h - 1); }
    for (let py = 0; py < h; py += 2) { border(0, py); border(w - 1, py); }
    let best = 0, bestN = -1;
    for (const [k, n] of tally) if (n > bestN) { best = k; bestN = n; }
    const bg: [number, number, number] = [((best >> 10) & 31) * 8 + 4, ((best >> 5) & 31) * 8 + 4, (best & 31) * 8 + 4];
    let ink = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const counts: Record<string, number> = {};
    const cb: Record<string, number[]> = {};
    const entries = Object.entries(colors);
    for (const [name] of entries) { counts[name] = 0; cb[name] = [Infinity, Infinity, -Infinity, -Infinity]; }
    const G = 16, gsum = new Array(G * G).fill(0), gn = new Array(G * G).fill(0);
    const CW = Math.ceil(w / 8), CH = Math.ceil(h / 8), cell = new Uint8Array(CW * CH);
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const i = at(px, py);
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const diff = Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2]));
        if (diff > tol) {
          ink++;
          cell[(py >> 3) * CW + (px >> 3)] = 1;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
        for (const [name, [cr, cg, cb2, ct]] of entries) {
          if (Math.abs(r - cr) <= ct && Math.abs(g - cg) <= ct && Math.abs(b - cb2) <= ct) {
            counts[name]++;
            const q = cb[name];
            if (px < q[0]) q[0] = px; if (py < q[1]) q[1] = py; if (px > q[2]) q[2] = px; if (py > q[3]) q[3] = py;
          }
        }
        const gi = Math.min(G - 1, Math.floor((py / h) * G)) * G + Math.min(G - 1, Math.floor((px / w) * G));
        gsum[gi] += 0.299 * r + 0.587 * g + 0.114 * b; gn[gi]++;
      }
    }
    return {
      w, h, bg, ink, counts,
      boxes: Object.fromEntries(Object.entries(cb).map(([k, q]) => [k, q[0] === Infinity ? null : { x0: q[0], y0: q[1], x1: q[2], y1: q[3] }])),
      bbox: ink ? { x0, y0, x1, y1 } : null,
      grid: gsum.map((s, i) => (gn[i] ? s / gn[i] : 0)),
      cells: cell.reduce((a, v) => a + v, 0),
      cellMask: Array.from(cell).join(''),
    };
  }, { b64: buf.toString('base64'), colors: opts.colors || {}, tol: opts.inkTolerance ?? 40, region: opts.region || null });
}

/** Mean absolute luminance difference between two stats grids (0 = identical). */
export function gridDiff(a: StageStats, b: StageStats): number {
  let s = 0;
  for (let i = 0; i < a.grid.length; i++) s += Math.abs(a.grid[i] - b.grid[i]);
  return s / a.grid.length;
}

/** Share of ink cells that differ between two pictures (0 = same coverage, 1 = disjoint). */
export function cellDiff(a: StageStats, b: StageStats): number {
  let diff = 0, union = 0;
  for (let i = 0; i < Math.min(a.cellMask.length, b.cellMask.length); i++) {
    const x = a.cellMask[i] === '1', y = b.cellMask[i] === '1';
    if (x || y) union++;
    if (x !== y) diff++;
  }
  return union ? diff / union : 0;
}

// ───────────────────────────── PNG (solid colour tiles) ─────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf: Buffer) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A solid-colour RGB PNG (used as a fake raster tile). */
export function solidPng([r, g, b]: Rgb, size = 64): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.alloc(1 + size * 3);
  for (let i = 0; i < size; i++) { row[1 + i * 3] = r; row[2 + i * 3] = g; row[3 + i * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ───────────────────────────── UTM → WGS84 (GRS80/WGS84, Krüger series) ─────────────────────────────
export function utmToLonLat(E: number, N: number, zone: number, north = true): { lon: number; lat: number } {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996;
  const e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const x = E - 500000, y = north ? N : N - 10000000;
  const M = y / k0;
  const mu = M / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const phi1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu);
  const C1 = ep2 * Math.cos(phi1) ** 2, T1 = Math.tan(phi1) ** 2;
  const N1 = a / Math.sqrt(1 - e2 * Math.sin(phi1) ** 2), R1 = (a * (1 - e2)) / (1 - e2 * Math.sin(phi1) ** 2) ** 1.5;
  const D = x / (N1 * k0);
  const lat = phi1 - (N1 * Math.tan(phi1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
  const lon0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
  const lon = lon0 + (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / Math.cos(phi1);
  return { lon: (lon * 180) / Math.PI, lat: (lat * 180) / Math.PI };
}
export function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  return { x: Math.floor(((lon + 180) / 360) * n), y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n) };
}

/** Parse the vector viewers' coordinate readout ("x: 512404.17   y: 5402312.50   ·   zoom: 38.333"). */
export function parseReadout(text: string): { x: number; y: number; zoom: number } | null {
  const m = /x:\s*(-?[\d.]+)\s+y:\s*(-?[\d.]+).*?zoom:\s*([\d.]+)/s.exec(text || '');
  return m ? { x: +m[1], y: +m[2], zoom: +m[3] } : null;
}

/**
 * Screen position of a drawing coordinate in the 2D vector viewers, derived from the live coordinate readout
 * (hover two points with the Pan tool, no snapping).
 */
export async function vectorWorldMapper(page: Page, stage: Locator, readout: Locator) {
  let box = (await stage.boundingBox())!;
  const read = async (x: number, y: number) => {
    await page.mouse.move(x, y);
    await expect.poll(async () => parseReadout(await readout.innerText())).not.toBeNull();
    return parseReadout(await readout.innerText())!;
  };
  // Warm-up hover: the readout may appear only now and shift the layout; measure the stage after it.
  await read(box.x + box.width / 2, box.y + box.height / 2);
  box = (await stage.boundingBox())!;
  const cx0 = box.x + box.width / 2, cy0 = box.y + box.height / 2;
  const a = await read(cx0 - 120, cy0 - 80);
  const b = await read(cx0 + 120, cy0 + 80);
  const sx = 240 / (b.x - a.x), sy = 160 / (a.y - b.y);
  // Offsets are kept relative to the stage, so a page scroll after mapping (call sync()) does not break them.
  const ax = cx0 - 120 - box.x, ay = cy0 - 80 - box.y;
  return {
    scale: sx, zoom: a.zoom,
    toScreen: (wx: number, wy: number) => ({ x: box.x + ax + (wx - a.x) * sx, y: box.y + ay - (wy - a.y) * sy }),
    /** Re-read the stage position (after anything that may have scrolled the page). */
    sync: async () => { box = (await stage.boundingBox())!; },
    read,
  };
}
