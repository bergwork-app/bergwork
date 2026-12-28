// Pixel oracles for the bug-finding checks (PDF-T8): compare two screenshots of the same view in the page itself (no image
// library: the browser decodes the PNGs), e.g. "a new drawing is visible along its whole length" (PDF-F45).
import type { Page } from '@playwright/test';

export interface Point { x: number; y: number }

/**
 * Walks along the segment a-b (CSS pixels of the view the screenshots show) and, at every sample, looks at the pixels within
 * `band` px across the segment: the sample counts as seen when some pixel there differs between `before` and `after` by at
 * least `threshold` (sum of the absolute channel differences, 0 to 765; a 1 pt line drawn between two pixel rows shows at half strength, 50 keeps it). Returns the share of samples that were seen.
 * A line drawn in the colour of what is behind it (red on red) and without an edge or halo changes nothing: share 0.
 */
export async function seenAlong(page: Page, before: Buffer, after: Buffer, a: Point, b: Point, { band = 2, threshold = 50, samples = 48, margin = 6 } = {}) {
  return page.evaluate(async ({ before, after, a, b, band, threshold, samples, margin }) => {
    const decode = async (base64: string) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return { data: context.getImageData(0, 0, bitmap.width, bitmap.height), scale: bitmap.width / window.innerWidth };
    };
    const [one, two] = await Promise.all([decode(before), decode(after)]);
    const { width, height } = one.data;
    const scale = one.scale;
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
    let seen = 0, counted = 0;
    for (let i = 0; i <= samples; i += 1) {
      // Leave the end points out: grips, snapping markers and the caption sit there.
      const t = (margin + (length - 2 * margin) * i / samples) / length;
      const cx = a.x + (b.x - a.x) * t, cy = a.y + (b.y - a.y) * t;
      let best = 0;
      for (let o = -band; o <= band; o += 0.5) {
        const x = Math.round((cx + nx * o) * scale), y = Math.round((cy + ny * o) * scale);
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const k = (y * width + x) * 4;
        const d = Math.abs(one.data.data[k] - two.data.data[k]) + Math.abs(one.data.data[k + 1] - two.data.data[k + 1]) + Math.abs(one.data.data[k + 2] - two.data.data[k + 2]);
        if (d > best) best = d;
      }
      counted += 1;
      if (best >= threshold) seen += 1;
    }
    return { share: counted ? seen / counted : 0, counted };
  }, { before: before.toString('base64'), after: after.toString('base64'), a, b, band, threshold, samples, margin });
}

/**
 * The box (CSS pixels) of what changed between two screenshots inside `window`, ignoring pixels within `exclude` px of the
 * segment a-b: the drawn caption of a measurement without its line. Null when nothing changed there.
 */
export async function changedBox(page: Page, before: Buffer, after: Buffer, window_: { x: number; y: number; width: number; height: number },
  line: { a: Point; b: Point; exclude: number }, threshold = 90) {
  return page.evaluate(async ({ before, after, win, line, threshold }) => {
    const decode = async (base64: string) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return { data: context.getImageData(0, 0, bitmap.width, bitmap.height), scale: bitmap.width / window.innerWidth };
    };
    const [one, two] = await Promise.all([decode(before), decode(after)]);
    const scale = one.scale;
    const { a, b } = line;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let y = Math.floor(win.y * scale); y < Math.ceil((win.y + win.height) * scale); y += 1) {
      for (let x = Math.floor(win.x * scale); x < Math.ceil((win.x + win.width) * scale); x += 1) {
        if (x < 0 || y < 0 || x >= one.data.width || y >= one.data.height) continue;
        const px = x / scale, py = y / scale;
        const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
        if (Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t)) <= line.exclude) continue;
        const k = (y * one.data.width + x) * 4;
        const d = Math.abs(one.data.data[k] - two.data.data[k]) + Math.abs(one.data.data[k + 1] - two.data.data[k + 1]) + Math.abs(one.data.data[k + 2] - two.data.data[k + 2]);
        if (d < threshold) continue;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      }
    }
    return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
  }, { before: before.toString('base64'), after: after.toString('base64'), win: window_, line, threshold });
}

/**
 * The box of the "ink" inside `box` (CSS pixels) of a screenshot: the pixels that differ from the most common colour in the box by
 * more than `threshold` (sum of the channel differences). For a caption on its label plate this is the height and width of its
 * glyphs without the plate. Null when the box has no ink.
 */
export async function inkBox(page: Page, image: Buffer, box: { x: number; y: number; width: number; height: number }, threshold = 150, inset = 2) {
  return page.evaluate(async ({ image, box, threshold, inset }) => {
    const blob = await (await fetch(`data:image/png;base64,${image}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const scale = bitmap.width / window.innerWidth;
    const x0 = Math.round((box.x + inset) * scale), y0 = Math.round((box.y + inset) * scale);
    const x1 = Math.round((box.x + box.width - inset) * scale), y1 = Math.round((box.y + box.height - inset) * scale);
    const data = context.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    const counts = new Map<number, number>();
    for (let i = 0; i < data.data.length; i += 4) {
      const key = (data.data[i] << 16) | (data.data[i + 1] << 8) | data.data[i + 2];
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const [bg] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const br = (bg >> 16) & 255, bgc = (bg >> 8) & 255, bb = bg & 255;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let y = 0; y < data.height; y += 1) {
      for (let x = 0; x < data.width; x += 1) {
        const k = (y * data.width + x) * 4;
        if (Math.abs(data.data[k] - br) + Math.abs(data.data[k + 1] - bgc) + Math.abs(data.data[k + 2] - bb) > threshold) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    }
    return Number.isFinite(minX) ? { width: (maxX - minX + 1) / scale, height: (maxY - minY + 1) / scale } : null;
  }, { image: image.toString('base64'), box, threshold, inset });
}
