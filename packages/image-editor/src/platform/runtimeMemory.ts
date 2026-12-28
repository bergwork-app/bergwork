export interface RuntimeMemoryBudgets {
  readonly tileBudgetBytes: number;
  readonly gpuTextureBudgetBytes: number;
  readonly gpuTextureChunkSize: number;
}

export const WEBKITGTK_TILE_BUDGET = 512 * 1024 * 1024;
export const WEBKITGTK_GPU_TEXTURE_BUDGET = 512 * 1024 * 1024;
export const WEBKITGTK_GPU_TEXTURE_CHUNK_SIZE = 1024;

export function isWebKitGtk(userAgent: string): boolean {
  const webKit = /AppleWebKit\//.test(userAgent);
  const chromium = /(?:Chrome|Chromium|Edg)\//.test(userAgent);
  return /Linux/.test(userAgent) && webKit && !chromium;
}

/**
 * WebKitGTK 2.52 keeps large JSC ArrayBuffer allocations much longer than Chromium. Keep the
 * Linux desktop host's explicit caches below that collector's process-pressure threshold; other
 * Tauri engines retain the normal Pro defaults.
 */
export function webKitGtkMemoryBudgets(userAgent: string): RuntimeMemoryBudgets | null {
  return isWebKitGtk(userAgent)
    ? { tileBudgetBytes: WEBKITGTK_TILE_BUDGET, gpuTextureBudgetBytes: WEBKITGTK_GPU_TEXTURE_BUDGET,
      gpuTextureChunkSize: WEBKITGTK_GPU_TEXTURE_CHUNK_SIZE }
    : null;
}

/** Peak increase above the open document, plus 0.5 GB headroom. Keep the existing Upscale estimate. */
export function localAiMemoryBytes(job: 'upscale' | 'best' | 'selection', pixels: number): number {
  if (job === 'upscale') return Math.ceil((1_750_000_000 + 48 * pixels) / 1_000_000_000) * 1_000_000_000;
  const webKit = isWebKitGtk(globalThis.navigator?.userAgent ?? '');
  // Selection was measured on a 12 MP layer and Best quality on a 1600 × 1067 layer.
  const peak = job === 'selection' ? (webKit ? 2_650_000_000 : 1_940_000_000) : (webKit ? 2_500_000_000 : 2_232_000_000);
  const larger = Math.max(0, pixels - (job === 'selection' ? 4032 * 3024 : 1600 * 1067));
  return Math.ceil((peak + 500_000_000 + 32 * larger) / 100_000_000) * 100_000_000;
}
