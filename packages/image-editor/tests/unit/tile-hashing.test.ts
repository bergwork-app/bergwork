import { afterEach, expect, it, vi } from 'vitest';
import { Raster } from '../../src/core/raster';
import { RasterResidency, TileCache } from '../../src/core/storage';
import * as sha from '../../src/io/sha256';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';

const { hashes } = vi.hoisted(() => ({ hashes: { count: 0, asynchronous: 0 } }));
vi.mock('../../src/io/sha256', async (load) => {
  const real = await load<typeof sha>();
  return { ...real,
    sha256Hex: (bytes: Uint8Array) => { hashes.count++; return real.sha256Hex(bytes); },
    digestSha256: (bytes: Uint8Array) => { hashes.count++; hashes.asynchronous++; return real.digestSha256(bytes); },
  };
});
afterEach(() => { hashes.count = 0; hashes.asynchronous = 0; });

/** Every tile different, so no two share a stored file. */
function photo(width: number, height: number): Raster {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 31 + (i >> 9)) & 255;
  return Raster.fromPixels(width, height, 4, pixels);
}

it('registers an edited photo by hashing only the tiles the edit replaced', async () => {
  const residency = new RasterResidency(new TileCache(new MemoryScratchHost()));
  const before = photo(1024, 768);
  const first = await residency.manage(before);
  expect(hashes.count).toBe(12);
  const after = before.withRegion(300, 300, 20, 20, new Uint8Array(1600).fill(7));
  const second = await residency.manage(after);
  expect(hashes.count).toBe(13);
  expect(second.tiles.filter((tile, index) => tile!.key !== first.tiles[index]!.key)).toHaveLength(1);
  // The stored names still are the real hashes of the bytes.
  for (const [index, asset] of second.tiles.entries()) {
    const tile = after.tiles[index]!;
    expect(asset!.key).toBe(`tiles/rgba8-${sha.sha256Hex(new Uint8Array(tile.buffer, tile.byteOffset, tile.byteLength))}.bin`);
  }
});

it('lets the page react while a large photo is registered', async () => {
  const residency = new RasterResidency(new TileCache(new MemoryScratchHost()));
  let turns = 0, running = true;
  const page = (): void => { if (running) { turns++; setTimeout(page, 0); } };
  setTimeout(page, 0);
  await residency.manage(photo(3072, 2048));
  running = false;
  expect(turns).toBeGreaterThan(3);
});

it('pins only the tiles under a stroke until commit, even if the whole photo gets registered meanwhile', async () => {
  const residency = new RasterResidency(new TileCache(new MemoryScratchHost(), 1));
  const raster = photo(1024, 768);
  const rect = { x: 290, y: 310, width: 20, height: 10 };
  const expected = raster.pixel(rect.x, rect.y);
  const lease = await residency.ensureResidentRegions([{ raster, rect }], 'interactive');
  try {
    expect(hashes.count).toBe(1);
    await residency.manage(raster);
    expect(raster.hasSwappedTiles).toBe(true);
    expect(raster.pixel(rect.x, rect.y)).toEqual(expected);
  } finally { lease.release(); }
  await residency.cache.trim();
  expect(raster.hasSwappedTilesIn(rect)).toBe(true);
});

it('shares the pending digest when two registrations reach the same photo tile', async () => {
  const tile = photo(256, 256).tiles[0]!;
  const cache = new TileCache(new MemoryScratchHost());
  const [a, b] = await Promise.all([cache.store(tile, 'rgba8'), cache.store(tile, 'rgba8')]);
  expect(hashes.count).toBe(1);
  expect(hashes.asynchronous).toBe(1);
  expect(a.key).toBe(b.key);
});
