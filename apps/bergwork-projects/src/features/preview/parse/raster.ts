// TIFF (Chromium/WebView2 zeigt TIFF nicht): Fotos und Scans mit utif2 (MIT), GeoTIFF/Höhenmodelle (Gleitkomma,
// Geo-Schlüssel) mit geotiff.js (MIT). Läuft im Worker, liefert RGBA, verkleinert auf höchstens MAX_SIDE.

import UTIF from "utif2";

export const MAX_SIDE = 2400;

export interface RasterData {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** Seiten (mehrseitige Scans) */
  pages: number;
  page: number;
  /** Originalgröße */
  fullWidth: number;
  fullHeight: number;
  geo?: { epsg?: number; bbox?: number[]; bands: number; min?: number; max?: number; nodata?: number | null; type: string };
}

function shrink(src: Uint8Array | Uint8ClampedArray, w: number, h: number): { rgba: Uint8ClampedArray; width: number; height: number } {
  const step = Math.max(1, Math.ceil(Math.max(w, h) / MAX_SIDE));
  if (step === 1) return { rgba: new Uint8ClampedArray(src.buffer, src.byteOffset, src.byteLength), width: w, height: h };
  const ow = Math.floor(w / step);
  const oh = Math.floor(h / step);
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let y = 0; y < oh; y += 1) {
    for (let x = 0; x < ow; x += 1) {
      const s = ((y * step) * w + x * step) * 4;
      const o = (y * ow + x) * 4;
      out[o] = src[s]!;
      out[o + 1] = src[s + 1]!;
      out[o + 2] = src[s + 2]!;
      out[o + 3] = src[s + 3]!;
    }
  }
  return { rgba: out, width: ow, height: oh };
}

const GEO_KEYS = 34735;

export async function tiffData(bytes: Uint8Array, page = 0): Promise<RasterData> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const ifds = UTIF.decode(buf);
  // Unterbilder (Vorschauen in Kamera-TIFFs) sind keine Seiten
  const pages = ifds.filter((i) => !(Number((i as Record<string, number[]>)["t254"]?.[0] ?? 0) & 1));
  const list = pages.length ? pages : ifds;
  const ifd = list[Math.min(page, list.length - 1)]!;
  const tags = ifd as unknown as Record<string, number[]>;
  const isGeo = !!tags[`t${GEO_KEYS}`] || tags["t339"]?.[0] === 3 || (tags["t258"]?.[0] ?? 8) > 16;
  if (isGeo) return geoTiffData(buf, list.length);
  (UTIF.decodeImage as (b: ArrayBuffer, i: unknown, all: unknown) => void)(buf, ifd, ifds);
  const w = ifd.width as number;
  const h = ifd.height as number;
  const small = shrink(UTIF.toRGBA8(ifd), w, h);
  return { ...small, pages: list.length, page: Math.min(page, list.length - 1), fullWidth: w, fullHeight: h };
}

async function geoTiffData(buf: ArrayBuffer, pages: number): Promise<RasterData> {
  const { fromArrayBuffer } = await import("geotiff");
  const tiff = await fromArrayBuffer(buf);
  const image = await tiff.getImage();
  const fw = image.getWidth();
  const fh = image.getHeight();
  const scale = Math.min(1, MAX_SIDE / Math.max(fw, fh));
  const width = Math.max(1, Math.round(fw * scale));
  const height = Math.max(1, Math.round(fh * scale));
  const bands = image.getSamplesPerPixel();
  const rasters = (await image.readRasters({ width, height, resampleMethod: "nearest" })) as unknown as ArrayLike<number>[];
  const nodata = image.getGDALNoData();
  const rgba = new Uint8ClampedArray(width * height * 4);
  const fmt = image.getSampleFormat();
  const bits = image.getBitsPerSample();
  let min: number | undefined;
  let max: number | undefined;
  if (bands >= 3 && bits <= 8) {
    for (let i = 0; i < width * height; i += 1) {
      rgba[i * 4] = rasters[0]![i]!;
      rgba[i * 4 + 1] = rasters[1]![i]!;
      rgba[i * 4 + 2] = rasters[2]![i]!;
      rgba[i * 4 + 3] = bands >= 4 ? rasters[3]![i]! : 255;
    }
  } else {
    // eine Kanal (Höhen, Messwerte): auf 2–98 % strecken, Höhenfarben wie im Viewer
    const band = rasters[0]!;
    const vals: number[] = [];
    for (let i = 0; i < band.length; i += Math.max(1, Math.floor(band.length / 50_000))) {
      const v = band[i]!;
      if (Number.isFinite(v) && v !== nodata && v > -1e30) vals.push(v);
    }
    vals.sort((a, b) => a - b);
    min = vals[Math.floor(vals.length * 0.02)] ?? 0;
    max = vals[Math.floor(vals.length * 0.98)] ?? 1;
    const span = max - min || 1;
    for (let i = 0; i < width * height; i += 1) {
      const v = band[i]!;
      if (!Number.isFinite(v) || v === nodata || v <= -1e30) continue;
      const [r, g, b] = ramp(Math.max(0, Math.min(1, (v - min) / span)));
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = 255;
    }
  }
  const keys = image.getGeoKeys() as Record<string, number> | null;
  let bbox: number[] | undefined;
  try {
    bbox = image.getBoundingBox();
  } catch {
    bbox = undefined;
  }
  return {
    width,
    height,
    rgba,
    pages,
    page: 0,
    fullWidth: fw,
    fullHeight: fh,
    geo: { epsg: keys?.ProjectedCSTypeGeoKey ?? keys?.GeographicTypeGeoKey, bbox, bands, min, max, nodata, type: `${fmt === 3 ? "float" : fmt === 2 ? "int" : "uint"}${bits}` },
  };
}

/** Höhenfarben (blau → grün → gelb → braun → weiß) */
export function ramp(t: number): [number, number, number] {
  const stops: [number, number, number, number][] = [
    [0, 44, 123, 182],
    [0.25, 0, 166, 140],
    [0.5, 166, 217, 106],
    [0.7, 253, 174, 97],
    [0.88, 166, 97, 26],
    [1, 245, 245, 245],
  ];
  for (let i = 1; i < stops.length; i += 1) {
    const [t1, r1, g1, b1] = stops[i]!;
    const [t0, r0, g0, b0] = stops[i - 1]!;
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0 || 1);
      return [r0 + (r1 - r0) * f, g0 + (g1 - g0) * f, b0 + (b1 - b0) * f];
    }
  }
  return [245, 245, 245];
}
