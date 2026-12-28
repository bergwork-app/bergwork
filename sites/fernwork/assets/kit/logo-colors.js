// Fernwork One · colours of a logo (ES module, browser). The "For enterprise" dialog suggests a company's primary and
// secondary colour from its logo and lets a person pick any pixel of it. The logo (SVG, PNG or JPG, usually a data:
// URL) is drawn into a canvas through <img>, so an SVG runs no script. Transparent and almost white pixels are never suggested (they are the logo's background).
import { rgbToOklch, toHex } from './tenant-color.js';

const SAMPLE = 128; // longest side drawn for the analysis
const cache = new Map(); // src → Promise<{ data, width, height }>

/** Loads `src` into an <img>; an SVG without its own size gets one, so it can be drawn. */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The logo could not be read.'));
    img.src = src;
  });
}

/** Draws `img` into a canvas whose longest side is `max` px (aspect kept); returns { canvas, ctx }. */
export function drawLogo(img, max) {
  const w0 = img.naturalWidth || 256; const h0 = img.naturalHeight || w0;
  const k = max / Math.max(w0, h0);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w0 * k)); canvas.height = Math.max(1, Math.round(h0 * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

function pixels(src) {
  if (!cache.has(src)) {
    cache.set(src, loadImage(src).then((img) => {
      const { canvas, ctx } = drawLogo(img, SAMPLE);
      return { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
    }));
    if (cache.size > 8) cache.delete(cache.keys().next().value);
  }
  return cache.get(src);
}

const lab = ([r, g, b]) => { const [L, C, H] = rgbToOklch([r / 255, g / 255, b / 255]); return [L, C * Math.cos(H * Math.PI / 180), C * Math.sin(H * Math.PI / 180)]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** Background-like: fully or mostly transparent, or almost white and grey. */
export function isBackground(r, g, b, a) {
  if (a < 128) return true;
  const [L, C] = rgbToOklch([r / 255, g / 255, b / 255]);
  return L > 0.95 && C < 0.03;
}

/**
 * The main colours of a logo, most frequent first: [{ hex, share, chroma }], at most `count`, each clearly different
 * from the others. `share` is the part of the logo's visible pixels.
 */
export async function logoColors(src, { count = 6 } = {}) {
  const { data } = await pixels(src);
  const bins = new Map(); let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
    if (isBackground(r, g, b, data[i + 3])) continue;
    const key = (r << 16) | (g << 8) | b;
    bins.set(key, (bins.get(key) || 0) + 1);
    total++;
  }
  if (!total) return [];
  // Merge neighbouring colours (anti-aliased edges, gradients) into clusters, most frequent first. A cluster keeps its
  // most frequent colour, so a flat brand colour comes back exactly, not shifted by its edges.
  const clusters = [];
  for (const [key, n] of [...bins].sort((x, y) => y[1] - x[1])) {
    const rgb = [key >> 16, (key >> 8) & 255, key & 255];
    const p = lab(rgb);
    const near = clusters.find((c) => dist(c.lab, p) < 0.07);
    if (near) near.n += n;
    else clusters.push({ n, rgb, lab: p });
  }
  const out = [];
  for (const c of clusters.sort((x, y) => y.n - x.n)) {
    if (c.n / total < 0.01) break;
    if (out.some((o) => dist(o.lab, c.lab) < 0.1)) continue;
    out.push({ hex: toHex(c.rgb.map((v) => v / 255)), share: c.n / total, chroma: Math.hypot(c.lab[1], c.lab[2]), lab: c.lab });
    if (out.length >= count) break;
  }
  return out.map(({ hex, share, chroma }) => ({ hex, share, chroma }));
}

/**
 * A primary and a secondary colour from logoColors(): the most frequent coloured one is the primary, the next
 * different colour (coloured or not) the secondary. A logo with one colour suggests it for both. Null without colours.
 */
export function suggestPair(colors) {
  if (!colors.length) return null;
  const vivid = colors.filter((c) => c.chroma >= 0.04);
  const primary = (vivid[0] || colors[0]).hex;
  const rest = colors.filter((c) => c.hex !== primary);
  const secondary = (rest.find((c) => c.chroma >= 0.04) || rest[0] || { hex: primary }).hex;
  return { primary, secondary };
}

/** '#rrggbb' of the pixel at (x, y) of a canvas, or null where it is transparent. */
export function pixelAt(ctx, x, y) {
  const [r, g, b, a] = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
  return a < 128 ? null : toHex([r / 255, g / 255, b / 255]);
}

