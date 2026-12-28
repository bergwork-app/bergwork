// Tile patches after a commit (PDF-A15 step 3, PDF-A1). A tile the commit's dirty rectangles cross keeps its pixels
// of the previous revision as a base; only the changed part is rendered at the new revision and written over the base.
// The crop starts at the tile's own origin and ends a few pixels past what it writes: with the same origin PDFium uses
// the same device matrix as for the whole tile (a crop with its own origin differed by up to 4/255 along edges on
// Lageplan-XYZ, float rounding of large device coordinates; now at most 1/255 along glyph edges), and the guard keeps
// the antialiasing that clipping at a bitmap edge changes out of the written part. A patch that would render most of
// the tile anyway is not worth it: the tile renders whole.
import { serializeRasterKey } from './revisions.js';

// Only native moves may start the tile patch before an atomic hold publishes its revision.
export function prefetchHeldMove(result, pageId) {
  const timing = result?.diagnostics?.timing;
  if (Number(timing?.transformOnlyPagesWritten) > 0) return true;
  // A clip can force a canonical write. Only a subsequent, adopted rewrite of one
  // top-level path has both the committed page and the worker's dirty bounds.
  if (timing?.writtenPageAdopted !== true || timing.transformOnlyContentResult !== 3 ||
      !result.dirtyRegions?.[pageId]?.length) return false;
  return singlePathMove(result, pageId);
}

// Transform rejected (unsupported target) and no canonical stream to splice.
// The whole-page writer can change distant pixels on this first rewrite.
export function firstPathRewrite(result) {
  const timing = result?.diagnostics?.timing;
  const pageId = result?.dirtyPages?.[0];
  return timing?.transformOnlyContentResult === 3 && timing.splicedContentResult === 3 &&
    timing.writtenPageAdopted === false && result.dirtyPages?.length === 1 &&
    !result.dirtyRegions?.[pageId]?.length && singlePathMove(result, pageId);
}

// A first rewrite already needs a full repaint. Start that same render on
// the worker's fresh parse. Publishing the revision re-registers the view,
// so compare its inputs, not its object identity, before caching the result.
export function firstPathOverviewRequest(runtime, result, page) {
  const pageId = page?.id;
  const pageIndex = page?.sourceIndex;
  const revision = result?.committedRevision;
  if (!pageId || !Number.isSafeInteger(pageIndex) || pageIndex < 0 ||
      !Number.isSafeInteger(revision) || runtime.engine?.revision !== revision ||
      !Array.isArray(result.editCommittedPageIndexes) || !result.editCommittedPageIndexes.includes(pageIndex) ||
      !firstPathRewrite(result) || result.dirtyPages[0] !== pageId) return null;
  const sessionId = runtime.engine.sessionId;
  const view = runtime.atomicOverviewViews?.get(pageId);
  if (view?.hiddenVisibilityKey !== '|' || view.rotation !== (page.rotation || 0) ||
      !(view.scale > 0) || !(view.zoom > 0) || view.zoomActive()) return null;
  return {
    pageId, pageIndex, scale: view.scale, tile: null,
    displayRotation: view.rotation, annotationMode: 'semantic-overlays',
    acceptOverview: () => {
      const current = runtime.atomicOverviewViews?.get(pageId);
      return runtime.engine?.sessionId === sessionId && runtime.engine?.revision === revision &&
        current?.hiddenVisibilityKey === view.hiddenVisibilityKey && current.rotation === view.rotation &&
        current.zoom === view.zoom && current.scale === view.scale && !current.zoomActive();
    },
  };
}

function singlePathMove(result, pageId) {
  if (!pageId || result.effects?.length !== 1) return false;
  const [effect] = result.effects;
  const binding = effect?.afterBinding;
  return effect?.action === 'object.transform' && binding?.pageId === pageId && binding.kind === 'path' &&
    !!binding.descriptor && !binding.descriptor.nested && !binding.descriptor.formPath?.length;
}

const EDGE_PX = 2;
const GUARD_PX = 8;
const MAX_TILE_FRACTION = 0.75;
const MAX_BASES = 24;
const MAX_BASE_BYTES = 48 * 1024 * 1024;

/**
 * The tile's pixels to rewrite and the crop to render for them, or null (render the tile whole).
 * @param {{ x: number, y: number, width: number, height: number }} tile display points
 * @param {{ x: number, y: number, w: number, h: number }[]} rects display points
 * @param {number} scale
 * @param {{ width: number, height: number }} base the previous revision's raster of the tile
 */
export function tileDirtyPatchCrop(tile, rects, scale, base) {
  if (!tile || !Array.isArray(rects) || !rects.length || !(scale > 0) || !base) return null;
  const width = Number(base.width);
  const height = Number(base.height);
  if (!(width > 0) || !(height > 0)) return null;
  // The worker's raster origin of this tile (`renderSessionPage`: startX = -round(tile.x * scale)).
  const originX = Math.round(Number(tile.x) * scale);
  const originY = Math.round(Number(tile.y) * scale);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const rect of rects) {
    if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return null;
    const l = Math.max(originX, Math.floor(rect.x * scale) - EDGE_PX);
    const t = Math.max(originY, Math.floor(rect.y * scale) - EDGE_PX);
    const r = Math.min(originX + width, Math.ceil((rect.x + rect.w) * scale) + EDGE_PX);
    const b = Math.min(originY + height, Math.ceil((rect.y + rect.h) * scale) + EDGE_PX);
    if (r <= l || b <= t) continue;
    left = Math.min(left, l); top = Math.min(top, t);
    right = Math.max(right, r); bottom = Math.max(bottom, b);
  }
  if (!(right > left) || !(bottom > top)) return { empty: true };
  const renderWidth = Math.min(width, right + GUARD_PX - originX);
  const renderHeight = Math.min(height, bottom + GUARD_PX - originY);
  if (renderWidth * renderHeight > width * height * MAX_TILE_FRACTION) return null;
  return {
    write: { x: left - originX, y: top - originY, width: right - left, height: bottom - top },
    offsetX: left - originX,
    offsetY: top - originY,
    // `x`, `y` are the tile's own, so the worker rounds them to the same origin.
    tile: { x: Number(tile.x), y: Number(tile.y), width: renderWidth / scale, height: renderHeight / scale },
  };
}

/**
 * The base's pixels with the crop's written over them, as a raster of the crop's revision; null when the rasters do
 * not fit together (then the tile renders whole).
 */
export function compositeTilePatch(base, crop, patch) {
  if (!base || !crop?.write || !patch) return null;
  if (base.format !== 'RGBA' || patch.format !== 'RGBA') return null;
  const width = Number(base.width);
  const height = Number(base.height);
  const stride = Number(base.stride);
  const patchStride = Number(patch.stride);
  const basePixels = base.pixels instanceof Uint8Array ? base.pixels : base.pixels ? new Uint8Array(base.pixels) : null;
  const patchPixels = patch.pixels instanceof Uint8Array ? patch.pixels : patch.pixels ? new Uint8Array(patch.pixels) : null;
  const { write, offsetX, offsetY } = crop;
  if (!basePixels || !patchPixels || stride !== width * 4 || basePixels.byteLength < stride * height ||
      patchStride < Number(patch.width) * 4 || patchPixels.byteLength < patchStride * Number(patch.height) ||
      offsetX + write.width > Number(patch.width) || offsetY + write.height > Number(patch.height) ||
      write.x < 0 || write.y < 0 || write.x + write.width > width || write.y + write.height > height) return null;
  const pixels = basePixels.slice(0, stride * height);
  const rowBytes = write.width * 4;
  for (let row = 0; row < write.height; row += 1) {
    const from = (offsetY + row) * patchStride + offsetX * 4;
    pixels.set(patchPixels.subarray(from, from + rowBytes), (write.y + row) * stride + write.x * 4);
  }
  return { ...base, revision: patch.revision, pixels, timing: patch.timing, patchWrite: { ...write },
    carriedFromRevision: undefined, patchedFromRevision: base.carriedFromRevision ?? base.revision };
}

/**
 * Previous-revision tiles waiting to be patched, keyed by their raster key at the new revision. Bounded: the oldest
 * base goes first (its tile then renders whole).
 */
export class TilePatchBases {
  /** @type {Map<string, { key: any, value: any, rects: any[], bytes: number }>} */
  #entries = new Map();
  #bytes = 0;

  get size() { return this.#entries.size; }

  /** A tile of `key.revision - n` becomes the base of `key` (at the commit's revision) for `rects`. */
  stash(key, value, rects) {
    const bytes = Number(value?.pixels?.byteLength || 0);
    if (!bytes || !Array.isArray(rects) || !rects.length) return false;
    const serialized = serializeRasterKey(key);
    this.#delete(serialized);
    this.#entries.set(serialized, { key, value, rects: [...rects], bytes });
    this.#bytes += bytes;
    while (this.#entries.size > MAX_BASES || this.#bytes > MAX_BASE_BYTES) {
      this.#delete(this.#entries.keys().next().value);
    }
    return true;
  }

  /**
   * Another commit on `pageId`: waiting bases stay valid for its revision when its dirty rectangles are known (they
   * add to what the patch must draw), otherwise they go.
   */
  advancePage(pageId, revision, rects) {
    for (const [serialized, entry] of [...this.#entries]) {
      if (!(entry.key.pageId === pageId || String(entry.key.pageId).startsWith(`${pageId}:rotation-`)) ||
          entry.key.revision >= revision) continue;
      this.#delete(serialized);
      if (rects) this.stash({ ...entry.key, revision }, entry.value, [...entry.rects, ...rects]);
    }
  }

  /** Keys waiting at `revision` for `pageId`, oldest stash first. */
  keysFor(pageId, revision) {
    return [...this.#entries.values()]
      .filter(entry => entry.key.revision === revision &&
        (entry.key.pageId === pageId || String(entry.key.pageId).startsWith(`${pageId}:rotation-`)))
      .map(entry => entry.key);
  }

  /** The base waiting for `key`; it stays until the patched tile is cached (`delete`). */
  get(key) {
    return this.#entries.get(serializeRasterKey(key)) || null;
  }

  delete(key) {
    this.#delete(serializeRasterKey(key));
  }

  clear() {
    this.#entries.clear();
    this.#bytes = 0;
  }

  #delete(serialized) {
    const entry = this.#entries.get(serialized);
    if (!entry) return;
    this.#entries.delete(serialized);
    this.#bytes -= entry.bytes;
  }
}
