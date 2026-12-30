import type { PixelArray, RasterFormat } from '../pixel/format';
import { digestSha256, sha256Hex } from '../../io/sha256';

/** Engine-side storage contract; browser and native hosts implement it outside the engine package. */
export interface TileScratchHost {
  readonly kind: 'memory' | 'opfs' | 'indexeddb' | 'tauri';
  read(key: string): Promise<Uint8Array | null>;
  write(key: string, bytes: Uint8Array, options?: { append?: boolean }): Promise<void>;
  remove(key: string): Promise<void>;
  list(prefix?: string): Promise<readonly string[]>;
  /** Makes everything written so far findable after an abrupt end of the program, without waiting for the disk. */
  publish?(): Promise<void>;
  /** Waits until everything written so far has reached the disk. */
  flush(): Promise<void>;
  close(): Promise<void>;
}

export const LITE_TILE_BUDGET = 1536 * 1024 * 1024;
export const PRO_TILE_BUDGET = 4 * 1024 * 1024 * 1024;

export interface TileAsset {
  readonly key: string;
  readonly format: RasterFormat;
  readonly byteLength: number;
}

/** Larger values are deliberately evicted first. */
export type TileEvictionClass = 'visible' | 'offscreen' | 'hidden' | 'history';

const PRIORITY: Record<TileEvictionClass, number> = {
  visible: 0, offscreen: 1, hidden: 2, history: 3,
};

export interface TileBinding {
  readonly owner: object;
  readonly evictionClass: TileEvictionClass;
  evicted(): void;
}

interface Entry extends TileAsset {
  value: PixelArray | null;
  persisted: boolean;
  persisting: Promise<void> | null;
  lastUsed: number;
  pins: number;
  readonly bindings: Map<object, TileBinding>;
}

/**
 * Hash of every tile seen so far. Tiles never change and an edited raster shares all untouched ones, so registering it
 * hashes only what the edit replaced: hashing a whole 24-megapixel photo again took 1.6 s after each stroke.
 */
const tileHashes = new WeakMap<PixelArray, string>();
const hashing = new WeakMap<PixelArray, Promise<string>>();

function hashOf(tile: PixelArray): string {
  let hash = tileHashes.get(tile);
  if (!hash) { hash = sha256Hex(bytesOf(tile)); tileHashes.set(tile, hash); }
  return hash;
}

function bytesOf(tile: PixelArray): Uint8Array {
  return new Uint8Array(tile.buffer, tile.byteOffset, tile.byteLength);
}

/**
 * Content-addressed LRU for immutable decoded tiles. Cache entries are shared by every raster and
 * history snapshot with the same bytes. Eviction invalidates those bindings atomically; there is
 * no dirty/write-back state because a tile is persisted before its first eviction.
 */
export class TileCache {
  private readonly entries = new Map<string, Entry>();
  private readonly ownerEntries = new WeakMap<object, Set<Entry>>();
  private residentBytesValue = 0;
  private clock = 0;

  constructor(readonly host: TileScratchHost, readonly byteBudget = LITE_TILE_BUDGET) {
    if (!Number.isSafeInteger(byteBudget) || byteBudget < 0) throw new RangeError('Invalid tile-cache budget');
  }

  get residentBytes(): number { return this.residentBytesValue; }
  get persistedBytes(): number {
    let bytes = 0;
    for (const entry of this.entries.values()) if (entry.persisted) bytes += entry.byteLength;
    return bytes;
  }
  get size(): number { return this.entries.size; }

  /** Registers immutable tile bytes and returns their content-addressed storage identity. */
  async store(tile: PixelArray, format: RasterFormat, binding?: TileBinding): Promise<TileAsset> {
    // Background registration should leave the main thread free for painting. Small edge
    // tiles cost less to hash in place than to send through the asynchronous API.
    if (tile.byteLength >= 64 * 1024 && !tileHashes.has(tile) && globalThis.crypto?.subtle) {
      let pending = hashing.get(tile);
      if (!pending) {
        pending = digestSha256(bytesOf(tile)).catch(() => hashOf(tile));
        hashing.set(tile, pending);
      }
      try { tileHashes.set(tile, await pending); }
      finally { hashing.delete(tile); }
    }
    const { key } = this.register(tile, format, binding);
    await this.evict();
    return { key, format, byteLength: tile.byteLength };
  }

  /** A brush can reach a tile before the background scan. Share its pin with that future binding. */
  pinPixels(tile: PixelArray, format: RasterFormat): () => void {
    return this.hold(this.register(tile, format));
  }

  private hold(entry: Entry): () => void {
    entry.pins++;
    let released = false;
    return () => { if (!released) { released = true; entry.pins--; } };
  }

  private register(tile: PixelArray, format: RasterFormat, binding?: TileBinding): Entry {
    const key = `tiles/${format}-${hashOf(tile)}.bin`;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, format, byteLength: tile.byteLength, value: tile, persisted: false, persisting: null,
        lastUsed: ++this.clock, pins: 0, bindings: new Map() };
      this.entries.set(key, entry);
      this.residentBytesValue += tile.byteLength;
    } else {
      if (entry.format !== format || entry.byteLength !== tile.byteLength) throw new Error(`Tile hash collision: ${key}`);
      if (!entry.value) { entry.value = tile; this.residentBytesValue += tile.byteLength; }
      entry.lastUsed = ++this.clock;
    }
    if (binding) {
      entry.bindings.set(binding.owner, binding);
      let owned = this.ownerEntries.get(binding.owner);
      if (!owned) { owned = new Set(); this.ownerEntries.set(binding.owner, owned); }
      owned.add(entry);
    }
    return entry;
  }

  /** The bytes of a tile if they are in memory right now; never reads the scratch storage. */
  residentTile(asset: TileAsset): PixelArray | null {
    const entry = this.entries.get(asset.key);
    return entry && entry.format === asset.format && entry.byteLength === asset.byteLength ? entry.value : null;
  }

  /** Registers a recovered/swapped reference without reading its bytes. */
  bind(asset: TileAsset, binding: TileBinding): void {
    let entry = this.entries.get(asset.key);
    if (!entry) {
      entry = { ...asset, value: null, persisted: true, persisting: null, lastUsed: 0, pins: 0, bindings: new Map() };
      this.entries.set(asset.key, entry);
    }
    entry.bindings.set(binding.owner, binding);
    let owned = this.ownerEntries.get(binding.owner);
    if (!owned) { owned = new Set(); this.ownerEntries.set(binding.owner, owned); }
    owned.add(entry);
  }

  setEvictionClass(owner: object, evictionClass: TileEvictionClass): void {
    for (const entry of this.ownerEntries.get(owner) ?? []) {
      const binding = entry.bindings.get(owner);
      if (binding) entry.bindings.set(owner, { ...binding, evictionClass });
    }
  }

  async persist(asset: TileAsset): Promise<void> {
    const entry = this.entries.get(asset.key);
    if (!entry) throw new Error(`Unknown tile asset: ${asset.key}`);
    if (entry.persisted) return;
    if (entry.persisting) return entry.persisting;
    if (!entry.value) throw new Error(`Tile bytes are unavailable: ${asset.key}`);
    const value = bytesOf(entry.value);
    const work = this.host.write(entry.key, value).then(() => { entry.persisted = true; });
    entry.persisting = work;
    try { await work; }
    finally { if (entry.persisting === work) entry.persisting = null; }
  }

  async load(asset: TileAsset): Promise<PixelArray> {
    let entry = this.entries.get(asset.key);
    if (entry?.value) { entry.lastUsed = ++this.clock; return entry.value; }
    const bytes = await this.host.read(asset.key);
    if (!bytes || bytes.byteLength !== asset.byteLength) {
      const actual = bytes ? `${bytes.byteLength} bytes` : 'missing';
      throw new Error(`Scratch tile is missing or truncated: ${asset.key} (expected ${asset.byteLength} bytes, got ${actual})`);
    }
    const value = asset.format === 'rgba16' ? new Uint16Array(bytes.slice().buffer) : bytes.slice();
    entry ??= { ...asset, value: null, persisted: true, persisting: null, lastUsed: 0, pins: 0, bindings: new Map() };
    entry.value = value;
    entry.persisted = true;
    entry.lastUsed = ++this.clock;
    this.entries.set(asset.key, entry);
    this.residentBytesValue += value.byteLength;
    await this.evict(asset.key);
    return value;
  }

  /** Prevents eviction while a synchronous renderer/kernel uses the returned typed array. */
  async pin(asset: TileAsset): Promise<{ readonly tile: PixelArray; release(): void }> {
    const tile = await this.load(asset);
    return { tile, release: this.hold(this.entries.get(asset.key)!) };
  }

  async trim(): Promise<void> { await this.evict(); }

  private evictionPriority(entry: Entry): number {
    if (!entry.bindings.size) return PRIORITY.offscreen;
    // A tile shared with visible content inherits the most protected use.
    let priority = PRIORITY.history;
    for (const binding of entry.bindings.values()) priority = Math.min(priority, PRIORITY[binding.evictionClass]);
    return priority;
  }

  private async evict(except?: string): Promise<void> {
    while (this.residentBytesValue > this.byteBudget) {
      let cold: Entry | null = null;
      for (const entry of this.entries.values()) {
        if (!entry.value || entry.pins || entry.key === except) continue;
        if (!cold || this.evictionPriority(entry) > this.evictionPriority(cold)
          || (this.evictionPriority(entry) === this.evictionPriority(cold) && entry.lastUsed < cold.lastUsed)) cold = entry;
      }
      if (!cold?.value) return;
      const value = cold.value;
      await this.persist(cold);
      // A brush or renderer may have pinned this tile while the write was in flight.
      if (cold.pins || cold.value !== value) continue;
      this.residentBytesValue -= value.byteLength;
      cold.value = null;
      for (const binding of cold.bindings.values()) binding.evicted();
    }
  }
}

export function defaultTileBudget(profile: 'lite' | 'pro'): number {
  return profile === 'pro' ? PRO_TILE_BUDGET : LITE_TILE_BUDGET;
}
