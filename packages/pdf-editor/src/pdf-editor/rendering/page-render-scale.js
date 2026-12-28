// Umbau U5b3: the scale a page canvas and its tiles render at (device pixel ratio, coarse pointer, pixel budgets), moved
// verbatim out of pdf-tools-shell.jsx for the text line (ui/text-item.jsx) and the page.
import { PDF_MAX_RENDER_DEVICE_PIXEL_RATIO, PDF_MAX_RENDER_SCALE } from './render-limits.js';

const PAGE_RENDER_MIN_SCALE = 1.35;

const PAGE_RENDER_SCALE_STEP = 0.125;

export const PAGE_RENDER_MAX_PIXELS = 16_000_000;

const PAGE_RENDER_BASE_MAX_PIXELS = 6_000_000;

export const PAGE_RENDER_OVERVIEW_MAX_PIXELS = 3_000_000;

const PAGE_TILE_RENDER_SCALE_STEP = 0.125;

const PAGE_TILE_MAX_DEVICE_PIXEL_RATIO = PDF_MAX_RENDER_DEVICE_PIXEL_RATIO;

const PAGE_TILE_MAX_RENDER_SCALE = PDF_MAX_RENDER_SCALE;

export function effectivePdfRenderDpr() {
  return Math.min(PAGE_TILE_MAX_DEVICE_PIXEL_RATIO, window.devicePixelRatio || 1);
}

export function isCoarsePdfPointer() {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
}

export function pageCanvasRenderScale(width, height, zoom) {
  const dpr = effectivePdfRenderDpr();
  const pagePixels = Math.max(1, width * height);
  // Ordinary pages benefit from the 1.35x floor. Applying that floor to a
  // technical plan, however, created a 16 MP overview even at fit-to-window.
  // Keep a crisp bounded overview and let viewport tiles provide fine detail.
  const overviewMinScale = Math.min(
    PAGE_RENDER_MIN_SCALE,
    Math.sqrt(PAGE_RENDER_OVERVIEW_MAX_PIXELS / pagePixels),
  );
  const desired = Math.max(overviewMinScale, zoom * dpr);
  const lowMemoryDevice = typeof navigator !== 'undefined' && Number(navigator.deviceMemory || 8) <= 4;
  const pixelBudget = isCoarsePdfPointer() || lowMemoryDevice
    ? PAGE_RENDER_BASE_MAX_PIXELS
    : PAGE_RENDER_MAX_PIXELS;
  const maxScale = Math.max(1, Math.sqrt(pixelBudget / pagePixels));
  const stepped = Math.ceil(Math.min(desired, maxScale) / PAGE_RENDER_SCALE_STEP) * PAGE_RENDER_SCALE_STEP;
  return Math.min(maxScale, stepped);
}

export function pageTileRenderScale(zoom) {
  const dpr = effectivePdfRenderDpr();
  const desired = Math.max(PAGE_RENDER_MIN_SCALE, zoom * dpr);
  const stepped = Math.ceil(desired / PAGE_TILE_RENDER_SCALE_STEP) * PAGE_TILE_RENDER_SCALE_STEP;
  return Math.min(PAGE_TILE_MAX_RENDER_SCALE, stepped);
}
