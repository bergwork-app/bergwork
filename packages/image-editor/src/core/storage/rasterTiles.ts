import { Raster, TILE, TileNotResidentError, type ArchivedSource, type RasterTileStorage } from '../raster';
import type { Rect } from '../geometry';
import { makePixelArray, type PixelArray, type RasterFormat } from '../pixel/format';
import { TileCache, type TileAsset, type TileEvictionClass } from './tileCache';

export interface StoredRasterTiles {
  readonly width: number;
  readonly height: number;
  readonly channels: 1 | 4;
  readonly format: RasterFormat;
  readonly id: string;
  readonly tiles: readonly (TileAsset | null)[];
}

export interface ResidentLease {
  readonly rasters: readonly Raster[];
  release(): void;
}

export interface RasterRegion {
  readonly raster: Raster;
  /** Raster-local pixel coordinates. Omit to hydrate the complete raster. */
  readonly rect?: Rect;
}

interface ManagedSlot {
  asset: TileAsset | null;
  value: PixelArray | null;
  readonly owner: object;
}

function arrayIndex(property: string | symbol): number | null {
  if (typeof property !== 'string' || !/^(0|[1-9]\d*)$/.test(property)) return null;
  const value = Number(property);
  return Number.isSafeInteger(value) ? value : null;
}

/** Array-compatible synchronous view which faults loudly instead of treating swapped data as zero. */
class ManagedRasterTileStorage implements RasterTileStorage {
  readonly tiles: ReadonlyArray<PixelArray | null>;

  constructor(readonly slots: ManagedSlot[], readonly format: RasterFormat) {
    // Do not proxy a real Array: React's development inspector eagerly walks arrays found on
    // component values, which would turn harmless inspection into a synchronous tile fault.
    const target = { length: slots.length };
    let proxy: ReadonlyArray<PixelArray | null>;
    proxy = new Proxy(target, {
      get: (object, property, receiver) => {
        const index = arrayIndex(property);
        if (index === null) {
          if (property === Symbol.iterator) return Array.prototype[Symbol.iterator].bind(proxy);
          const method = Reflect.get(Array.prototype, property);
          if (typeof method === 'function') return method.bind(proxy);
          return Reflect.get(object, property, receiver);
        }
        const slot = this.slots[index];
        if (!slot) return undefined;
        if (slot.asset && !slot.value) throw new TileNotResidentError(index);
        return slot.value;
      },
      has: (object, property) => {
        const index = arrayIndex(property);
        return index === null ? Reflect.has(object, property) : index < this.slots.length;
      },
      set: () => { throw new TypeError('Raster tiles are immutable'); },
    }) as unknown as ReadonlyArray<PixelArray | null>;
    this.tiles = proxy;
  }

  validateFormat(format: RasterFormat): void {
    if (format !== this.format) throw new RangeError(`Pixel format ${format} does not match tile storage ${this.format}`);
  }

  residency(index: number): 'zero' | 'resident' | 'swapped' {
    const slot = this.slots[index];
    // While a raster is being registered a tile has its pixels before it has its asset.
    if (slot?.value) return 'resident';
    return slot?.asset ? 'swapped' : 'zero';
  }
}

function tileIndices(raster: Raster, rect?: Rect): number[] {
  if (!rect) return Array.from({ length: raster.cols * raster.rows }, (_, index) => index);
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(raster.width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(raster.height, Math.ceil(rect.y + rect.height));
  if (right <= left || bottom <= top) return [];
  const indices: number[] = [];
  for (let row = Math.floor(top / TILE); row <= Math.floor((bottom - 1) / TILE); row++) {
    for (let col = Math.floor(left / TILE); col <= Math.floor((right - 1) / TILE); col++) indices.push(row * raster.cols + col);
  }
  return indices;
}

/**
 * Match Raster.makeReducedCopy's 1:8 grid. Each edited tile covers a 32 × 32 patch of one
 * preview tile. Clone that tile once, leaving undo snapshots and swapped neighbours alone.
 */
function overlayPreview(source: Raster, preview: Raster, updates: ReadonlyMap<number, PixelArray | null>): Raster {
  const tiles = preview.tiles.slice(), ch = source.channels;
  for (const [index, edit] of updates) {
    const col = index % source.cols, row = Math.floor(index / source.cols);
    const x = col * TILE / 8, y = row * TILE / 8;
    const px = Math.floor(x / TILE), py = Math.floor(y / TILE), at = py * preview.cols + px;
    const stride = preview.tileWidth(px);
    let tile = tiles[at];
    if (!tile && !edit) continue;
    if (!tile || tile === preview.tiles[at]) {
      tile = tiles[at] = tile?.slice() ?? makePixelArray(source.format, stride * preview.tileHeight(py) * ch);
    }
    const width = source.tileWidth(col), height = source.tileHeight(row);
    for (let sy = 0; sy < height; sy += 8) {
      let dst = ((y % TILE + sy / 8) * stride + x % TILE) * ch;
      for (let sx = 0; sx < width; sx += 8) {
        const src = (sy * width + sx) * ch;
        for (let c = 0; c < ch; c++) tile[dst++] = edit?.[src + c] ?? 0;
      }
    }
  }
  return new Raster(preview.width, preview.height, ch, tiles, { format: source.format });
}

/** Lets the page draw and react between two tiles once a longer job has held it for `SLICE_MS`. */
const SLICE_MS = 10;
function pacer(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return undefined;
    return new Promise((resolve) => setTimeout(() => { since = performance.now(); resolve(); }, 0));
  };
}

/** Owns the asynchronous boundary between synchronous kernels and ScratchHost-backed rasters. */
export class RasterResidency {
  private readonly managed = new WeakMap<Raster, ManagedRasterTileStorage>();
  private readonly pending = new WeakMap<Raster, Promise<StoredRasterTiles>>();

  constructor(readonly cache: TileCache) {}

  async manage(raster: Raster, evictionClass: TileEvictionClass = 'offscreen'): Promise<StoredRasterTiles> {
    const existing = this.managed.get(raster);
    if (existing) {
      this.setEvictionClass(raster, evictionClass);
      return this.describe(raster);
    }
    const pending = this.pending.get(raster);
    if (pending) {
      const stored = await pending;
      this.setEvictionClass(raster, evictionClass);
      return stored;
    }
    const work = this.register(raster, evictionClass);
    this.pending.set(raster, work);
    try { return await work; }
    finally { this.pending.delete(raster); }
  }

  private async register(raster: Raster, evictionClass: TileEvictionClass): Promise<StoredRasterTiles> {
    const overlay = raster.tileOverlay;
    if (overlay) return this.registerOverlay(raster, overlay.source, overlay.updates, evictionClass);
    // The preview must be complete before any registration can trigger an eviction.
    raster.makeReducedCopy();
    const source = raster.tiles.slice();
    const slots: ManagedSlot[] = source.map((value) => ({ asset: null, value, owner: {} }));
    const storage = new ManagedRasterTileStorage(slots, raster.format);
    let adopted = false;
    const early = new Set<ManagedSlot>(), pause = pacer();
    const evict = (slot: ManagedSlot) => {
      // Swapped out while it was still being stored: without its asset the tile would pass for an empty one.
      if (!slot.asset) { early.add(slot); return; }
      // Keep an already-resident raster on its plain array until it really swaps. Besides avoiding
      // proxy traffic in hot render loops, this keeps WebKit's WebGL readback stable during export.
      if (!adopted) { raster.adoptTileStorage(storage); adopted = true; }
      slot.value = null;
    };
    for (let index = 0; index < slots.length; index++) {
      const slot = slots[index]!;
      const tile = source[index];
      if (!tile) continue;
      slot.asset = await this.cache.store(tile, raster.format, {
        owner: slot.owner, evictionClass, evicted: () => evict(slot),
      });
      if (early.has(slot) && !this.cache.residentTile(slot.asset)) evict(slot);
      await pause();
    }
    // Keep the immutable source tile array visible until every content-addressed reference exists.
    // A document observer may start this work while the brush queue is capturing the next stroke's
    // base tiles; exposing half-registered storage there loses the preceding committed stroke.
    this.managed.set(raster, storage);
    return this.describe(raster);
  }

  private async registerOverlay(raster: Raster, source: Raster, updates: ReadonlyMap<number, PixelArray | null>,
    evictionClass: TileEvictionClass): Promise<StoredRasterTiles> {
    await this.manage(source, evictionClass);
    const sourceStorage = this.managed.get(source)!;
    if (source.reducedCopy) raster.installReducedCopy(overlayPreview(source, source.reducedCopy, updates));
    // Changed tiles show their own pixels from the start, never those of the source.
    const slots: ManagedSlot[] = sourceStorage.slots.map((slot, index) => updates.has(index)
      ? { asset: null, value: updates.get(index) ?? null, owner: {} } : { asset: slot.asset, value: slot.value, owner: {} });
    const storage = new ManagedRasterTileStorage(slots, raster.format);
    // Hydration fills these slots, not the source's. Untouched tiles may already be
    // swapped after recovery, before this version has ever evicted a tile of its own.
    raster.adoptTileStorage(storage);
    const evict = (slot: ManagedSlot) => {
      // A tile just painted stays, even when there was no room for it: the canvas shows it next.
      if (slot.asset) slot.value = null;
    };
    for (let index = 0; index < slots.length; index++) {
      if (updates.has(index)) continue;
      const slot = slots[index]!;
      if (slot.asset) this.cache.bind(slot.asset, { owner: slot.owner, evictionClass,
        evicted: () => evict(slot) });
    }
    for (const [index, tile] of updates) {
      const slot = slots[index]!;
      slot.asset = tile ? await this.cache.store(tile, raster.format, {
        owner: slot.owner, evictionClass, evicted: () => evict(slot),
      }) : null;
    }
    this.managed.set(raster, storage);
    return this.describe(raster);
  }

  /**
   * Rebuilds a raster from tile references; no scratch bytes are read. Opening a project has just decoded its tiles, so
   * they are usually still in memory. Such a raster behaves like any other until memory runs short, as in `register`.
   */
  restore(stored: StoredRasterTiles, reduced?: Raster, archivedSource?: ArchivedSource): Raster {
    const slots: ManagedSlot[] = stored.tiles.map((asset) => ({ asset, value: asset && this.cache.residentTile(asset), owner: {} }));
    const storage = new ManagedRasterTileStorage(slots, stored.format);
    let adopted = slots.some((slot) => slot.asset && !slot.value);
    const raster = new Raster(stored.width, stored.height, stored.channels, adopted ? storage : slots.map((slot) => slot.value),
      { id: stored.id, format: stored.format, archivedSource });
    if (reduced) raster.installReducedCopy(reduced);
    this.managed.set(raster, storage);
    for (const slot of slots) if (slot.asset) {
      this.cache.bind(slot.asset, { owner: slot.owner, evictionClass: 'history', evicted: () => {
        if (!adopted) { raster.adoptTileStorage(storage); adopted = true; }
        slot.value = null;
      } });
    }
    return raster;
  }

  isManaged(raster: Raster): boolean { return this.managed.has(raster); }

  /** Durable content keys referenced by the supplied live/history rasters. */
  referencedKeys(rasters: Iterable<Raster>): Set<string> {
    const keys = new Set<string>();
    for (const raster of rasters) {
      const storage = this.managed.get(raster);
      if (storage) for (const slot of storage.slots) if (slot.asset) keys.add(slot.asset.key);
    }
    return keys;
  }

  describe(raster: Raster): StoredRasterTiles {
    const storage = this.managed.get(raster);
    if (!storage) throw new Error(`Raster ${raster.id} is not managed by this residency store`);
    return { width: raster.width, height: raster.height, channels: raster.channels, format: raster.format,
      id: raster.id, tiles: storage.slots.map((slot) => slot.asset) };
  }

  setEvictionClass(raster: Raster, evictionClass: TileEvictionClass): void {
    const storage = this.managed.get(raster);
    if (!storage) return;
    for (const slot of storage.slots) if (slot.asset) this.cache.setEvictionClass(slot.owner, evictionClass);
  }

  /** Hydrates and pins only the requested tile rectangle until the synchronous operation finishes. */
  async ensureResident(rasters: Iterable<Raster>, rect?: Rect): Promise<ResidentLease> {
    return this.ensureResidentRegions([...new Set(rasters)].map((raster) => ({ raster, ...(rect ? { rect } : {}) })));
  }

  /** Hydrates independently transformed raster-local regions and pins their union for the lease. */
  async ensureResidentRegions(regions: Iterable<RasterRegion>, mode: 'normal' | 'interactive' = 'normal'): Promise<ResidentLease> {
    const requested = [...regions];
    const unique = [...new Set(requested.map((item) => item.raster))];
    const indices = new Map<Raster, Set<number>>();
    for (const item of requested) {
      let set = indices.get(item.raster);
      if (!set) { set = new Set(); indices.set(item.raster, set); }
      for (const index of tileIndices(item.raster, item.rect)) set.add(index);
    }
    const releases: (() => void)[] = [];
    try {
      for (const raster of unique) {
        const wanted = indices.get(raster)!;
        // A newly opened photo can still be registering in the background. Pin the
        // actual pixels synchronously, before any of them can be swapped underneath us.
        if (mode === 'interactive' && !this.managed.has(raster) &&
          [...wanted].every(index => raster.tileResidency(index) !== 'swapped')) {
          for (const index of wanted) {
            const tile = raster.tiles[index];
            if (tile) releases.push(this.cache.pinPixels(tile, raster.format));
          }
          continue;
        }
        if (!this.managed.has(raster)) await this.manage(raster, 'visible');
        const storage = this.managed.get(raster)!;
        for (const index of wanted) {
          const slot = storage.slots[index]!;
          if (!slot.asset) continue;
          const lease = await this.cache.pin(slot.asset);
          slot.value = lease.tile;
          releases.push(lease.release);
        }
      }
    } catch (error) {
      for (const release of releases) release();
      await this.cache.trim();
      throw error;
    }
    let released = false;
    return { rasters: unique, release: () => {
      if (released) return;
      released = true;
      for (const release of releases) release();
      void this.cache.trim();
    } };
  }

  /** Writes every tile that is not stored yet. The caller decides when to wait for the disk (`host.flush`). */
  async persist(rasters: Iterable<Raster>): Promise<void> {
    for (const raster of new Set(rasters)) {
      if (!this.managed.has(raster)) await this.manage(raster);
      for (const asset of this.describe(raster).tiles) if (asset) await this.cache.persist(asset);
    }
  }
}

/** Stores each non-zero immutable tile without ever materialising a full contiguous raster. */
export async function storeRasterTiles(raster: Raster, cache: TileCache): Promise<StoredRasterTiles> {
  const residency = new RasterResidency(cache);
  return residency.manage(raster);
}

/** Compatibility loader. New recovery code uses `RasterResidency.restore` for lazy hydration. */
export async function loadRasterTiles(stored: StoredRasterTiles, cache: TileCache): Promise<Raster> {
  const tiles: (PixelArray | null)[] = new Array(stored.tiles.length).fill(null);
  for (let index = 0; index < stored.tiles.length; index++) {
    const asset = stored.tiles[index];
    if (asset) tiles[index] = await cache.load(asset);
  }
  return new Raster(stored.width, stored.height, stored.channels, tiles,
    { id: stored.id, format: stored.format });
}

export async function ensureResident(residency: RasterResidency, rasters: Iterable<Raster>, rect?: Rect): Promise<ResidentLease> {
  return residency.ensureResident(rasters, rect);
}
