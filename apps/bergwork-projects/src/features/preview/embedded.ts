// Vorschaubilder, die Programme beim Speichern in die Datei legen – sofort da, ohne Fremddienst:
//  - Office/OpenDocument/iWork: Bild im ZIP (`docProps/thumbnail.jpeg`, `Thumbnails/thumbnail.png`, `preview.jpg`)
//  - DWG ab R13: Bildbereich (BMP bzw. PNG ab 2013), Zeiger bei 0x0D
//  - RAW (CR2/CR3/NEF/ARW/DNG/RAF/ORF/RW2/PEF …): größtes eingebettetes JPEG
//  - PSD/PSB: zusammengesetztes Bild (RGB/Grau, 8 Bit, roh oder RLE) bzw. Vorschaubild-Ressource 1036
//  - EPS (DOS-Kopf C5D0D3C6): TIFF-Vorschau; SketchUp: eingebettetes PNG
// Reine Funktionen ohne DOM – laufen im Worker und in den Tests.

import { unzipSync } from "fflate";

export interface EmbeddedImage {
  /** Bilddaten zum direkten Anzeigen (JPEG/PNG/BMP) oder TIFF (→ utif2) bzw. Rohpixel (RGBA) */
  mime: "image/jpeg" | "image/png" | "image/bmp" | "image/tiff" | "image/x-rgba";
  data: Uint8Array;
  width?: number;
  height?: number;
  /** woher das Bild stammt (Anzeige „Vorschaubild aus der Datei“) */
  from: "office" | "odf" | "iwork" | "dwg" | "raw" | "psd" | "eps" | "skp" | "epub";
}

const u32le = (b: Uint8Array, p: number) => (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0;
const u32be = (b: Uint8Array, p: number) => ((b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!) >>> 0;
const u16be = (b: Uint8Array, p: number) => (b[p]! << 8) | b[p + 1]!;
const u16le = (b: Uint8Array, p: number) => b[p]! | (b[p + 1]! << 8);

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/** Vorschaubilder in ZIP-Containern, Reihenfolge = bevorzugt */
export const ZIP_THUMBS: [RegExp, EmbeddedImage["from"]][] = [
  [/^docProps\/thumbnail\.(jpe?g|png)$/i, "office"],
  [/^Thumbnails\/thumbnail\.png$/, "odf"],
  [/^(preview\.jpg|preview-web\.jpg|QuickLook\/Thumbnail\.jpg|QuickLook\/Preview\.jpg)$/, "iwork"],
];

export function zipThumbnail(bytes: Uint8Array): EmbeddedImage | null {
  if (!isZip(bytes)) return null;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => ZIP_THUMBS.some(([re]) => re.test(f.name)) && f.originalSize < 30e6 });
  } catch {
    return null;
  }
  for (const [re, from] of ZIP_THUMBS) {
    const name = Object.keys(files).find((n) => re.test(n));
    if (name && files[name]!.length) return { mime: /png$/i.test(name) ? "image/png" : "image/jpeg", data: files[name]!, from };
  }
  return null;
}

/** DWG ab R13 (AC1012): Bildbereich mit BMP (code 2) bzw. PNG (code 6, ab AutoCAD 2013) */
export function dwgThumbnail(b: Uint8Array): EmbeddedImage | null {
  if (b.length < 0x20 || b[0] !== 0x41 || b[1] !== 0x43) return null; // „AC“
  const seek = u32le(b, 0x0d);
  if (!seek || seek + 21 > b.length) return null;
  const count = b[seek + 20]!;
  let p = seek + 21;
  let png: [number, number] | null = null;
  let bmp: [number, number] | null = null;
  for (let i = 0; i < count && p + 9 <= b.length; i += 1, p += 9) {
    const code = b[p]!;
    const start = u32le(b, p + 1);
    const size = u32le(b, p + 5);
    if (start + size > b.length || !size) continue;
    if (code === 6) png = [start, size];
    if (code === 2) bmp = [start, size];
  }
  if (png) return { mime: "image/png", data: b.slice(png[0], png[0] + png[1]), from: "dwg" };
  if (bmp) return dwgBmp(b.subarray(bmp[0], bmp[0] + bmp[1]));
  return null;
}

/** Bildbereich-Einträge eines DWG (Code, Anfang, Länge) aus dem Kopf des Bildbereichs (`seek` … `seek + 21 + 9·n`) */
export function dwgImageEntries(area: Uint8Array): { code: number; start: number; size: number }[] {
  const count = area[20] ?? 0;
  const out = [];
  for (let i = 0, p = 21; i < count && p + 9 <= area.length; i += 1, p += 9) out.push({ code: area[p]!, start: u32le(area, p + 1), size: u32le(area, p + 5) });
  return out;
}

/** DIB aus dem DWG-Bildbereich (ohne Dateikopf) als BMP-Datei */
export function dwgBmp(dib: Uint8Array): EmbeddedImage | null {
  if (dib.length < 40) return null;
  const head = new Uint8Array(14);
  const bits = u16le(dib, 14);
  const colors = u32le(dib, 32) || (bits <= 8 ? 1 << bits : 0);
  head[0] = 0x42;
  head[1] = 0x4d;
  new DataView(head.buffer).setUint32(2, 14 + dib.length, true);
  new DataView(head.buffer).setUint32(10, 14 + u32le(dib, 0) + colors * 4, true);
  const out = new Uint8Array(14 + dib.length);
  out.set(head);
  out.set(dib, 14);
  return { mime: "image/bmp", data: out, width: u32le(dib, 4), height: Math.abs(new DataView(dib.buffer, dib.byteOffset).getInt32(8, true)), from: "dwg" };
}

/** Ende eines JPEG ab `start` (SOI) und seine Größe aus SOF; null = kein gültiges JPEG */
function jpegAt(b: Uint8Array, start: number): { end: number; width: number; height: number } | null {
  let p = start + 2;
  let width = 0;
  let height = 0;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1]!;
    if (marker === 0xff) {
      p += 1;
      continue;
    }
    if (marker === 0xd9) return { end: p + 2, width, height };
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      p += 2;
      continue;
    }
    const len = u16be(b, p + 2);
    if (len < 2) return null;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      height = u16be(b, p + 5);
      width = u16be(b, p + 7);
    }
    if (marker === 0xda) {
      // Bilddaten bis zum nächsten Marker außer Füllbyte (FF00) und Restart (FFD0–D7)
      let q = p + 2 + len;
      while (q + 1 < b.length) {
        if (b[q] === 0xff && b[q + 1] !== 0 && !(b[q + 1]! >= 0xd0 && b[q + 1]! <= 0xd7)) break;
        q += 1;
      }
      p = q;
      continue;
    }
    p += 2 + len;
  }
  return null;
}

/** Größtes eingebettetes JPEG (RAW-Dateien legen fast immer eine Vorschau in voller oder halber Größe ab) */
export function largestJpeg(b: Uint8Array, maxScan = 64): EmbeddedImage | null {
  let best: { start: number; end: number; width: number; height: number } | null = null;
  let found = 0;
  for (let i = 0; i + 3 < b.length && found < maxScan; i += 1) {
    if (b[i] !== 0xff || b[i + 1] !== 0xd8 || b[i + 2] !== 0xff) continue;
    found += 1;
    const j = jpegAt(b, i);
    if (!j || !j.width) continue;
    if (!best || j.width * j.height > best.width * best.height) best = { start: i, ...j };
    i = j.end - 1; // eingebettete Vorschauen im JPEG (EXIF) überspringen – das äußere ist größer
  }
  if (!best || best.width < 64) return null;
  return { mime: "image/jpeg", data: b.slice(best.start, best.end), width: best.width, height: best.height, from: "raw" };
}

/** PackBits (PSD-RLE) für eine Zeile */
function unpackBits(src: Uint8Array, p: number, end: number, out: Uint8Array, o: number, n: number) {
  let w = 0;
  while (p < end && w < n) {
    const h = src[p]!;
    p += 1;
    if (h < 128) {
      const c = Math.min(h + 1, n - w);
      out.set(src.subarray(p, p + c), o + w);
      p += h + 1;
      w += c;
    } else if (h > 128) {
      const c = Math.min(257 - h, n - w);
      out.fill(src[p]!, o + w, o + w + c);
      p += 1;
      w += c;
    }
  }
}

/** PSD/PSB: zusammengesetztes Bild (8 Bit RGB/Grau) als RGBA, sonst Vorschaubild-Ressource (JPEG) */
export function psdImage(b: Uint8Array, maxSide = 2048): EmbeddedImage | null {
  if (b.length < 30 || b[0] !== 0x38 || b[1] !== 0x42 || b[2] !== 0x50 || b[3] !== 0x53) return null; // 8BPS
  const version = u16be(b, 4);
  const channels = u16be(b, 12);
  const height = u32be(b, 14);
  const width = u32be(b, 18);
  const depth = u16be(b, 22);
  const mode = u16be(b, 24);
  let p = 26;
  p += 4 + u32be(b, p); // Farbtabelle
  const resLen = u32be(b, p);
  const resStart = p + 4;
  let thumb: EmbeddedImage | null = null;
  for (let r = resStart; r + 12 < resStart + resLen; ) {
    if (b[r] !== 0x38 || b[r + 1] !== 0x42 || b[r + 2] !== 0x49 || b[r + 3] !== 0x4d) break; // 8BIM
    const id = u16be(b, r + 4);
    const nameLen = b[r + 6]!;
    let q = r + 6 + 1 + nameLen;
    if ((nameLen + 1) % 2) q += 1;
    const size = u32be(b, q);
    const data = q + 4;
    if (id === 1036 && size > 28) thumb = { mime: "image/jpeg", data: b.slice(data + 28, data + size), width: u32be(b, data + 4), height: u32be(b, data + 8), from: "psd" };
    r = data + size + (size % 2);
  }
  p = resStart + resLen;
  p += version === 2 ? 8 + Number(new DataView(b.buffer, b.byteOffset).getBigUint64(p)) : 4 + u32be(b, p); // Ebenen
  const supported = depth === 8 && (mode === 3 || mode === 1) && width > 0 && height > 0 && width * height <= 200e6;
  if (!supported || p + 2 > b.length) return thumb;
  const compression = u16be(b, p);
  p += 2;
  const used = mode === 3 ? Math.min(channels, 3) : 1;
  const step = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const ow = Math.ceil(width / step);
  const oh = Math.ceil(height / step);
  const rgba = new Uint8Array(ow * oh * 4).fill(255);
  const row = new Uint8Array(width);
  try {
    if (compression === 1) {
      const countBytes = version === 2 ? 4 : 2;
      const counts = p;
      let data = p + channels * height * countBytes;
      for (let c = 0; c < channels; c += 1) {
        for (let y = 0; y < height; y += 1) {
          const ci = counts + (c * height + y) * countBytes;
          const len = countBytes === 4 ? u32be(b, ci) : u16be(b, ci);
          if (c < used && y % step === 0) {
            unpackBits(b, data, data + len, row, 0, width);
            const oy = y / step;
            for (let x = 0, ox = 0; x < width; x += step, ox += 1) {
              const o = (oy * ow + ox) * 4;
              if (mode === 1) rgba[o] = rgba[o + 1] = rgba[o + 2] = row[x]!;
              else rgba[o + c] = row[x]!;
            }
          }
          data += len;
        }
      }
    } else if (compression === 0) {
      for (let c = 0; c < used; c += 1) {
        const base = p + c * width * height;
        for (let y = 0; y < height; y += step) {
          const oy = y / step;
          for (let x = 0, ox = 0; x < width; x += step, ox += 1) {
            const v = b[base + y * width + x]!;
            const o = (oy * ow + ox) * 4;
            if (mode === 1) rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
            else rgba[o + c] = v;
          }
        }
      }
    } else return thumb;
  } catch {
    return thumb;
  }
  return { mime: "image/x-rgba", data: rgba, width: ow, height: oh, from: "psd" };
}

/** DOS-EPS mit TIFF-Vorschau (Kopf C5 D0 D3 C6) */
export function epsPreview(b: Uint8Array): EmbeddedImage | null {
  if (b.length < 30 || b[0] !== 0xc5 || b[1] !== 0xd0 || b[2] !== 0xd3 || b[3] !== 0xc6) return null;
  const start = u32le(b, 20);
  const len = u32le(b, 24);
  if (!start || !len || start + len > b.length) return null;
  return { mime: "image/tiff", data: b.slice(start, start + len), from: "eps" };
}

/** Erstes größeres PNG in einer Binärdatei (SketchUp legt das Vorschaubild so ab) */
export function firstPng(b: Uint8Array, from: EmbeddedImage["from"] = "skp"): EmbeddedImage | null {
  for (let i = 0; i + 8 < b.length; i += 1) {
    if (b[i] !== 0x89 || b[i + 1] !== 0x50 || b[i + 2] !== 0x4e || b[i + 3] !== 0x47) continue;
    // Chunks bis IEND
    let p = i + 8;
    while (p + 12 <= b.length) {
      const len = u32be(b, p);
      const type = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
      p += 12 + len;
      if (type === "IEND") {
        const w = u32be(b, i + 16);
        if (w >= 32) return { mime: "image/png", data: b.slice(i, p), width: w, height: u32be(b, i + 20), from };
        break;
      }
    }
  }
  return null;
}

/** EPUB: Umschlagbild (OPF `cover-image` bzw. `meta name=cover`) */
export function epubCover(bytes: Uint8Array): (EmbeddedImage & { title?: string; author?: string }) | null {
  if (!isZip(bytes)) return null;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => /(\.opf|container\.xml)$/i.test(f.name) });
  } catch {
    return null;
  }
  const dec = new TextDecoder(); // kodierung-ok: EPUB-Paketdateien sind XML in UTF-8, nur Anzeige
  const container = files["META-INF/container.xml"];
  const opfPath = (container && /full-path="([^"]+)"/.exec(dec.decode(container))?.[1]) ?? Object.keys(files).find((n) => n.endsWith(".opf"));
  const opf = opfPath && files[opfPath] ? dec.decode(files[opfPath]) : "";
  const title = /<dc:title[^>]*>([^<]+)</i.exec(opf)?.[1]?.trim();
  const author = /<dc:creator[^>]*>([^<]+)</i.exec(opf)?.[1]?.trim();
  const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map((m) => m[0]);
  const attr = (tag: string, a: string) => new RegExp(`\\b${a}="([^"]*)"`, "i").exec(tag)?.[1];
  const coverId = /<meta\b[^>]*name="cover"[^>]*content="([^"]+)"/i.exec(opf)?.[1];
  const item = items.find((t) => /cover-image/.test(attr(t, "properties") ?? "")) ?? items.find((t) => coverId && attr(t, "id") === coverId) ?? items.find((t) => /^image\//.test(attr(t, "media-type") ?? "") && /cover/i.test(attr(t, "href") ?? ""));
  const href = item && attr(item, "href");
  if (!href) return null;
  const base = opfPath?.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const path = decodeURIComponent(base + href).replace(/[^/]+\/\.\.\//g, "");
  let img: Record<string, Uint8Array>;
  try {
    img = unzipSync(bytes, { filter: (f) => f.name === path });
  } catch {
    return null;
  }
  const data = img[path];
  if (!data) return null;
  return { mime: /png$/i.test(path) ? "image/png" : "image/jpeg", data, from: "epub", title, author };
}

/** Passendes eingebettetes Bild je Endung */
export function embeddedImage(ext: string, bytes: Uint8Array): EmbeddedImage | null {
  if (ext === "dwg") return dwgThumbnail(bytes);
  if (ext === "psd" || ext === "psb") return psdImage(bytes);
  if (ext === "eps") return epsPreview(bytes) ?? largestJpeg(bytes);
  if (ext === "skp") return firstPng(bytes);
  if (ext === "epub") return epubCover(bytes);
  if (isZip(bytes)) return zipThumbnail(bytes);
  return largestJpeg(bytes);
}
