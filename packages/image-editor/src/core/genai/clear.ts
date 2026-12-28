/** Fully transparent pixels in a layer handed to a model that knows only colour. */
import { alphaBounds, type Raster } from '../raster';

/**
 * Gives every fully transparent pixel the colour of the nearest visible one in its row (or of the nearest row that has
 * one), in place. Left black, they would darken the edge of what is visible. False when there is nothing to do.
 */
export function colourClearPixels(rgba: Uint8Array, width: number, height: number): boolean {
  let clear = false;
  for (let i = 3; i < rgba.length && !clear; i += 4) clear = rgba[i] === 0;
  if (!clear) return false;
  const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height), colour = new Uint32Array(new Uint8Array([255, 255, 255, 0]).buffer)[0]!;
  const filled: number[] = [];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -1;
    for (let x = 0; x <= width; x++) {
      if (x < width && !rgba[(row + x) * 4 + 3]) continue;
      if (x === width && last < 0) break;
      for (let gap = last + 1; gap < x; gap++) {
        const from = last < 0 || (x < width && x - gap < gap - last) ? x : last;
        pixels[row + gap] = (pixels[row + from]! & colour) >>> 0;
      }
      last = x;
    }
    if (last >= 0) filled.push(y);
  }
  for (let y = 0, next = 0; y < height && filled.length; y++) {
    while (next < filled.length - 1 && Math.abs(filled[next + 1]! - y) <= Math.abs(filled[next]! - y)) next++;
    const from = filled[next]! * width;
    if (filled[next] !== y) for (let x = 0; x < width; x++) pixels[y * width + x] = (pixels[from + x]! & colour) >>> 0;
  }
  return true;
}

/** Whether a layer shows only part of its own rectangle, like the result of "Remove". */
export function coversOnlyPart(raster: Raster): boolean {
  try {
    const bounds = alphaBounds(raster);
    return !!bounds && (bounds.width < raster.width || bounds.height < raster.height);
  } catch { return false; } // Pixels not in memory right now: no hint rather than an error.
}
