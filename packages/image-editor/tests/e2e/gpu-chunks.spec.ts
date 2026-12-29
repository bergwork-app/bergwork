import { expect, test } from '@playwright/test';

test('large raster readback stays full resolution across chunks and the device texture limit', async ({ page }) => {
  await page.goto('/?harness=gpu');
  const result = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const [{ GpuCompositor }, { Raster }, { newLayer }, { makeTransform }, { compositeRegion }] = await Promise.all([
      load('/src/render/gpuCompositor.ts'), load('/src/core/raster.ts'), load('/src/core/document.ts'),
      load('/src/core/geometry.ts'), load('/src/core/composite.ts'),
    ]);
    const width = 10_000, height = 300;
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, value = (x + y) % 2 ? 255 : 0;
      pixels[o] = value; pixels[o + 1] = 255 - value; pixels[o + 2] = value; pixels[o + 3] = 255;
    }
    const raster = Raster.fromPixels(width, height, 4, pixels);
    const layer = newLayer({ id: 'large', name: 'large', raster,
      transform: makeTransform({ x: 0, y: 0 }, { width, height }) });
    const document = { id: 'd', width, height, resolution: 72, layers: [layer], selection: null };
    const canvas = globalThis.document.createElement('canvas'); globalThis.document.body.append(canvas);
    const gpu = await GpuCompositor.create(canvas, 4, 4);
    const rendered = gpu.readRegion(document, 0, 0, width, height);
    const samples = [0, 1, 1791, 1792, 1793, 3583, 3584, 8191, 8192, 9999].map((x) => {
      const o = (137 * width + x) * 4;
      return { x, actual: Array.from(rendered.slice(o, o + 4)), expected: Array.from(pixels.slice(o, o + 4)) };
    });

    // TiledLayerTests exercises transformed pieces; compare a transformed region near the far end.
    const transformed = { ...layer, transform: makeTransform({ x: 40, y: 50 }, { width: 11_500, height: 345 },
      { rotation: 2, sampling: 'Smooth' }) };
    const transformedDocument = { ...document, width: 12_000, height: 800, layers: [transformed] };
    const region = { x: 9_300, y: 330, width: 96, height: 64 };
    const gpuRegion = gpu.readRegion(transformedDocument, region.x, region.y, region.width, region.height);
    const cpuRegion = compositeRegion(transformedDocument, region).rgba;
    let maxDiff = 0, sumDiff = 0, compared = 0;
    for (let i = 0; i < gpuRegion.length; i++) {
      const p = i - i % 4;
      if (gpuRegion[p + 3] === 0 && cpuRegion[p + 3] === 0) continue;
      const difference = Math.abs(gpuRegion[i] - cpuRegion[i]);
      maxDiff = Math.max(maxDiff, difference); sumDiff += difference; compared++;
    }
    const info = { maxTextureSize: gpu.maxTextureSize, chunks: gpu.textureChunkCount, bytes: gpu.textureBytes };
    gpu.destroy();
    return { samples, transformed: { maxDiff, meanDiff: sumDiff / Math.max(1, compared) }, info };
  });
  for (const sample of result.samples) expect(sample.actual, `x=${sample.x}`).toEqual(sample.expected);
  expect(result.transformed.meanDiff).toBeLessThan(0.5);
  expect(result.transformed.maxDiff).toBeLessThanOrEqual(4);
  expect(result.info.chunks).toBeGreaterThan(1);
  console.log('large chunks', result.info, result.transformed);
});

test('blank 12000 square raster allocates only the touched chunk', async ({ page }) => {
  await page.goto('/?harness=gpu');
  const result = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const [{ GpuCompositor }, { Raster }, { newLayer }, { makeTransform }] = await Promise.all([
      load('/src/render/gpuCompositor.ts'), load('/src/core/raster.ts'), load('/src/core/document.ts'), load('/src/core/geometry.ts'),
    ]);
    const stroke = new Uint8Array(16 * 16 * 4); stroke.fill(255);
    const raster = Raster.blank(12_000, 12_000, 4).withRegion(100, 100, 16, 16, stroke);
    const layer = newLayer({ id: 'sparse', name: 'sparse', raster,
      transform: makeTransform({ x: 0, y: 0 }, { width: 12_000, height: 12_000 }) });
    const document = { id: 'd', width: 12_000, height: 12_000, resolution: 72, layers: [layer], selection: null };
    const canvas = globalThis.document.createElement('canvas'); globalThis.document.body.append(canvas);
    const gpu = await GpuCompositor.create(canvas, 4, 4);
    const pixel = Array.from(gpu.readRegion(document, 100, 100, 1, 1));
    const result = { pixel, chunks: gpu.textureChunkCount, bytes: gpu.textureBytes };
    gpu.destroy();
    return result;
  });
  expect(result.pixel).toEqual([255, 255, 255, 255]);
  expect(result.chunks).toBe(1);
  expect(result.bytes).toBeLessThan(100 * 1024 * 1024);
  console.log('sparse chunk', result);
});

test('chunk seams match CPU bilinear sampling at 150 and 37 percent', async ({ page }) => {
  await page.goto('/?harness=gpu');
  const results = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const [{ GpuCompositor }, { Raster }, { newLayer }, { makeTransform }, { compositeRegion }] = await Promise.all([
      load('/src/render/gpuCompositor.ts'), load('/src/core/raster.ts'), load('/src/core/document.ts'),
      load('/src/core/geometry.ts'), load('/src/core/composite.ts'),
    ]);
    const width = 10_000, height = 8, pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      pixels[o] = (x * 17 + y * 11) & 255; pixels[o + 1] = (x * 29 + 31) & 255;
      pixels[o + 2] = (x * 7 + y * 43) & 255; pixels[o + 3] = 80 + ((x * 13 + y * 5) % 176);
    }
    const raster = Raster.fromPixels(width, height, 4, pixels);
    const canvas = globalThis.document.createElement('canvas'); globalThis.document.body.append(canvas);
    const gpu = await GpuCompositor.create(canvas, 4, 4);
    const results: Array<{ zoom: number; maxDiff: number; meanDiff: number; over3: number; total: number }> = [];
    for (const zoom of [1.5, 0.37]) {
      const transformedWidth = width * zoom, transformedHeight = height * zoom;
      const layer = newLayer({ id: `seam-${zoom}`, name: 'seam', raster,
        transform: makeTransform({ x: 0, y: 2 }, { width: transformedWidth, height: transformedHeight }, { sampling: 'Smooth' }) });
      const seam = gpu.textureChunkSize * zoom;
      const region = { x: Math.floor(seam) - 20, y: 0, width: 48, height: Math.ceil(transformedHeight) + 4 };
      const document = { id: 'd', width: Math.ceil(transformedWidth), height: region.height, resolution: 72, layers: [layer], selection: null };
      const actual = gpu.readRegion(document, region.x, region.y, region.width, region.height);
      const expected = compositeRegion(document, region).rgba;
      let maxDiff = 0, sumDiff = 0, over3 = 0, total = 0;
      for (let i = 0; i < actual.length; i++) {
        const p = i - i % 4;
        if (actual[p + 3] === 0 && expected[p + 3] === 0) continue;
        const difference = Math.abs(actual[i] - expected[i]);
        maxDiff = Math.max(maxDiff, difference); sumDiff += difference; total++;
        if (difference > 3) over3++;
      }
      results.push({ zoom, maxDiff, meanDiff: sumDiff / Math.max(1, total), over3, total });
    }
    gpu.destroy();
    return results;
  });
  console.log('chunk seams', results);
  for (const result of results) {
    expect(result.maxDiff, `${result.zoom}x`).toBeLessThanOrEqual(3);
    expect(result.over3, `${result.zoom}x`).toBe(0);
  }
});

test('a texture updated in place has the same edges as a new one (stretched pictures and one-pixel masks)', async ({ page }) => {
  await page.goto('/?harness=gpu');
  const result = await page.evaluate(async () => {
    const load = (module: string): Promise<any> => import(/* @vite-ignore */ module);
    const { GpuCompositor } = await load('/src/render/gpuCompositor.ts'), { newLayer } = await load('/src/core/document.ts');
    const { makeTransform } = await load('/src/core/geometry.ts'), { Raster } = await load('/src/core/raster.ts');
    const place = makeTransform({ x: 10, y: 20 }, { width: 100, height: 60 });
    const make = async () => { const canvas = document.createElement('canvas'); document.body.append(canvas); return GpuCompositor.create(canvas, 120, 100); };
    const picture = (format: string, value: number) => Raster.fromPixels(2, 3, 4, format === 'rgba16'
      ? new Uint16Array(24).fill(65535).fill(value * 257, 0, 3) : new Uint8Array(24).fill(255).fill(value, 0, 3), { format });
    const show = (raster: unknown, mask: unknown) => ({ id: 'edges', width: 120, height: 100, resolution: 72, selection: null, layers: [
      newLayer({ id: 'folder', name: 'Folder', kind: 'group', transform: place,
        mask: mask ? { raster: mask, enabled: true, linked: true, placement: null } : null }),
      newLayer({ id: 'picture', name: 'Picture', parentId: 'folder', raster, transform: place })] });
    const versions: Record<string, [unknown, unknown]> = {
      'rgba8 picture': [show(picture('rgba8', 40), null), show(picture('rgba8', 200), null)],
      'rgba16 picture': [show(picture('rgba16', 40), null), show(picture('rgba16', 200), null)],
      'folder mask': [show(picture('rgba8', 40), Raster.solidMask(true)), show(picture('rgba8', 40), Raster.solidMask(true))],
    };
    const out: Record<string, { largest: number; edge: number }> = {};
    for (const [name, [first, second]] of Object.entries(versions)) {
      const updated = await make(), fresh = await make();
      updated.readRegion(first, 0, 0, 120, 100);
      const a = updated.readRegion(second, 0, 0, 120, 100), b = fresh.readRegion(second, 0, 0, 120, 100);
      let largest = 0; for (let i = 0; i < a.length; i++) largest = Math.max(largest, Math.abs(a[i] - b[i]));
      out[name] = { largest, edge: a[(50 * 120 + 11) * 4 + 3] };
      updated.destroy(); fresh.destroy();
    }
    return out;
  });
  const same = { largest: 0, edge: 255 };
  expect(result).toEqual({ 'rgba8 picture': same, 'rgba16 picture': same, 'folder mask': same });
});

test('reading a tile during save leaves its still swapped neighbour visible', async ({ page }) => {
  await page.goto('/?harness=gpu');
  const result = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const [{ GpuCompositor }, { Raster }, { newLayer }, { makeTransform }, { RasterResidency, TileCache }, { MemoryScratchHost }] =
      await Promise.all(['render/gpuCompositor', 'core/raster', 'core/document', 'core/geometry', 'core/storage/index',
        'platform/memoryScratchHost'].map((name) => load('/src/' + name + '.ts')));
    const gpu = await GpuCompositor.create(document.createElement('canvas'), 64, 32);
    gpu.configureResidency({ textureChunkSize: 1024 });
    const check = async (asMask: boolean, deep = false, rotation = 0) => {
      const white = deep
        ? Raster.fromPixels(512, 256, 4, new Uint16Array(512 * 256 * 4).fill(65535), { format: 'rgba16' })
        : Raster.fromPixels(512, 256, 4, new Uint8Array(512 * 256 * 4).fill(255));
      const target = asMask ? Raster.fromPixels(512, 256, 1, new Uint8Array(512 * 256).fill(255)) : white;
      const residency = new RasterResidency(new TileCache(new MemoryScratchHost(), 0));
      await residency.manage(target);
      const layer = newLayer({ id: asMask ? 'masked' : 'picture', name: 'Large', raster: white,
        mask: asMask ? { raster: target, enabled: true, linked: true, placement: null } : null,
        transform: makeTransform({ x: 0, y: 0 }, { width: 512, height: 256 }, { rotation }) });
      const doc = { id: 'image', width: 512, height: 256, resolution: 72, layers: [layer], selection: null };
      const alpha = () => gpu.readView(doc, 64, 32, { a: 8, d: 8, b: 0, c: 0, tx: 0, ty: 0 }, 1 / 8)[(16 * 64 + 48) * 4 + 3];
      const before = alpha();
      const lease = await residency.ensureResident([target], { x: 0, y: 0, width: 256, height: 256 });
      const during = alpha();
      lease.release();
      return { before, during };
    };
    const picture = await check(false), mask = await check(true);
    const rotated = await check(false, false, 25), deep = await check(false, true, 25);
    gpu.destroy();
    return { picture, mask, rotated, deep };
  });
  const opaque = { before: 255, during: 255 };
  expect(result).toEqual({ picture: opaque, mask: opaque, rotated: opaque, deep: opaque });
});

test('a loaded tile samples the preview across a still loading edge', async ({ page }) => {
  await page.goto('/?harness=gpu');
  const results = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const [{ GpuCompositor }, { Raster }, { newLayer }, { makeTransform }] = await Promise.all([
      load('/src/render/gpuCompositor.ts'), load('/src/core/raster.ts'), load('/src/core/document.ts'), load('/src/core/geometry.ts'),
    ]);
    const width = 512, height = 256;
    const raster = Raster.fromPixels(width, height, 4, new Uint8Array(width * height * 4).fill(255));
    raster.makeReducedCopy();
    raster.adoptTileStorage({ tiles: [raster.tiles[0], null], residency: (i: number) => i ? 'swapped' : 'resident' });
    const gpu = await GpuCompositor.create(document.createElement('canvas'));
    const layer = newLayer({ id: 'plain', name: 'White', raster,
      transform: makeTransform({ x: 0, y: 0 }, { width, height }, { sampling: 'Smooth' }) });
    const doc = { id: 'white', width, height, resolution: 72, layers: [layer], selection: null };
    const alpha = [];
    for (const zoom of [1.5, 0.37, 2.25]) {
      const view = { a: 1 / zoom, b: 0, c: 0, d: 1 / zoom, tx: 255.9 - 8.5 / zoom, ty: 90 };
      const pixels = gpu.readView(doc, 16, 8, view, zoom);
      alpha.push(Math.min(...pixels.filter((_: number, i: number) => i % 4 === 3)));
    }
    gpu.destroy();
    return alpha;
  });
  expect(results).toEqual([255, 255, 255]);
});
