import type { PixelGate, Raster } from '../core/raster';

/** The gate of one frame on screen. Everything one style or filter reads is requested together, so it is resident together. */
export function pixelGate(request: (rasters: readonly Raster[]) => void, missing: () => void): PixelGate {
  return (rasters) => {
    const needed = rasters.filter((raster): raster is Raster => !!raster);
    if (!needed.some((raster) => raster.hasSwappedTiles)) return true;
    missing();
    request(needed);
    return false;
  };
}
