import type { Layer, LayerMask } from './document';
import type { Rect } from './geometry';
import { Raster, TILE } from './raster';

/**
 * RasterSnapshot.expandMask: a mask without a placement of its own covers the layer's pixels. When a tool makes the layer
 * larger, the old mask stays where it was and new pixels are revealed. `old` is the previous layer in the new pixel grid.
 */
function expandMask(mask: LayerMask, width: number, height: number, old: Rect): LayerMask {
  const single = mask.raster.width === 1 && mask.raster.height === 1 ? mask.raster.pixel(0, 0)[0] : null;
  if (mask.placement || single === 255 || (width === old.width && height === old.height)) return mask;
  const cols = Math.ceil(width / TILE), rows = Math.ceil(height / TILE);
  const tiles: Uint8Array[] = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    const tw = Math.min(TILE, width - col * TILE), th = Math.min(TILE, height - row * TILE);
    const tile = new Uint8Array(tw * th).fill(255);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const gx = col * TILE + x, gy = row * TILE + y;
      if (gx < old.x || gy < old.y || gx >= old.x + old.width || gy >= old.y + old.height) continue;
      const sx = Math.floor((gx - old.x) * mask.raster.width / old.width);
      const sy = Math.floor((gy - old.y) * mask.raster.height / old.height);
      tile[y * tw + x] = single ?? mask.raster.pixel(sx, sy)[0] ?? 255;
    }
    tiles.push(tile);
  }
  return { ...mask, raster: new Raster(width, height, 1, tiles) };
}

/** Both masks that follow the layer's pixels: the layer mask and the mask of its smart filters. */
export function expandAttachedMasks(layer: Layer, width: number, height: number, old: Rect): Pick<Layer, 'mask' | 'filterMask'> {
  return { mask: layer.mask && expandMask(layer.mask, width, height, old),
    ...(layer.filterMask ? { filterMask: expandMask(layer.filterMask, width, height, old) } : {}) };
}
