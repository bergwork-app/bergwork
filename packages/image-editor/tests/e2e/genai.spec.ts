import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { encodePng } from '../../src/io/png';
import { lanczosRgba } from '../../src/core/genai/resample';
import { GENAI_MODELS } from '../../src/core/genai/models';
import { exportedPixels, importThroughMenu, manifest, mountForTest } from './helpers';

test.use({ viewport: { width: 1440, height: 900 } });
const MODEL_DIR = process.env.FERNWORK_GENAI_MODEL_DIR ?? '/tmp/fernwork-genai-models';
const hasX2 = existsSync(`${MODEL_DIR}/RealESRGAN_x2plus.onnx`);
const hasX4 = existsSync(`${MODEL_DIR}/RealESRGAN_x4plus.onnx`);

function scene(): Buffer {
  const width = 96, height = 80, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const object = x >= 42 && x < 54 && y >= 34 && y < 46;
    data.set(object ? [230, 25, 20, 255] : [25 + x % 9, 80 + y % 7, 175 + (x + y) % 11, 255], (y * width + x) * 4);
  }
  return Buffer.from(encodePng(data, width, height, 4));
}

async function selectObject(page: import('@playwright/test').Page): Promise<void> {
  await selectRect(page, 41, 33, 55, 47);
}

async function selectRect(page: import('@playwright/test').Page, x0: number, y0: number, x1: number, y1: number): Promise<void> {
  await page.getByTestId('tool-marquee').click();
  const points = await page.evaluate(([x0, y0, x1, y1]) => {
    const session = (window as any).__editorForTests.session;
    return [{ x: x0, y: y0 }, { x: x1, y: y1 }].map((point) => session.viewport.viewPoint(point, session.document));
  }, [x0, y0, x1, y1]);
  // View points start at the work area (canvas-pane); the canvas surface reaches under the floating chrome.
  const box = (await page.getByTestId('canvas-pane').boundingBox())!;
  await page.mouse.move(box.x + points[0]!.x, box.y + points[0]!.y); await page.mouse.down();
  await page.mouse.move(box.x + points[1]!.x, box.y + points[1]!.y, { steps: 4 }); await page.mouse.up();
}

test('Pro Remove works locally without offering a download or requesting any model', async ({ page }) => {
  const external: string[] = [];
  await page.route('https://**', route => { external.push(route.request().url()); return route.abort(); });
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('widthInput').fill('96'); await page.getByTestId('heightInput').fill('80'); await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'generated.png', mimeType: 'image/png', buffer: scene() }]);
  await selectObject(page);
  await page.getByTestId('compositor-editor').press('Shift+Backspace');
  await expect(page.getByTestId('remove-panel')).toBeVisible();
  await expect(page.getByTestId('download-remove-model')).toHaveCount(0);
  await expect(page.getByTestId('remove-panel')).not.toContainText(/download|AI model/i);
  await expect(page.getByTestId('remove-apply')).toBeEnabled({ timeout: 30_000 });
  expect(external).toEqual([]);
  const before = await manifest(page);
  await page.getByTestId('remove-apply').click();
  await expect(page.getByTestId('remove-panel')).toHaveCount(0);
  const after = await manifest(page);
  expect(after.layers).toHaveLength(before.layers.length + 1);
  expect(after.layers.at(-1).name).toBe('Removed');
  const pixels = await exportedPixels(page), center = (40 * pixels.width + 48) * 4;
  expect(pixels.data[center]).toBeLessThan(100);
  expect(pixels.data[center + 2]).toBeGreaterThan(100);

  await page.getByTestId('compositor-editor').press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await selectObject(page);
  await page.getByTestId('compositor-editor').press('Shift+Backspace');
  await expect(page.getByTestId('remove-apply')).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('remove-panel')).toHaveCount(0);
  expect(external).toEqual([]);
});

test('Remove takes a second object away while the first result is the active layer', async ({ page }) => {
  const width = 96, height = 80, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const object = y >= 34 && y < 46 && ((x >= 22 && x < 34) || (x >= 62 && x < 74));
    data.set(object ? [230, 25, 20, 255] : x < 48 ? [25 + x % 9, 80 + y % 7, 175 + (x + y) % 11, 255] : [25 + x % 9, 170 + y % 7, 40 + (x + y) % 11, 255], (y * width + x) * 4);
  }
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('widthInput').fill('96'); await page.getByTestId('heightInput').fill('80'); await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'two.png', mimeType: 'image/png', buffer: Buffer.from(encodePng(data, width, height, 4)) }]);
  // The chooser returns before decoding finishes. Count the imported photo before the first removal.
  await expect.poll(async () => (await manifest(page)).layers.map((layer: any) => layer.name)).toContain('two');
  const layers = (await manifest(page)).layers.length;
  for (const [index, x] of [28, 68].entries()) {
    await selectRect(page, x - 7, 33, x + 7, 47);
    await page.getByTestId('compositor-editor').press('Shift+Backspace');
    await expect(page.getByTestId('remove-apply')).toBeEnabled({ timeout: 30_000 });
    await page.getByTestId('remove-apply').click();
    await expect(page.getByTestId('remove-panel')).toHaveCount(0);
    expect((await manifest(page)).layers).toHaveLength(layers + index + 1);
    const pixels = await exportedPixels(page);
    const at = (column: number) => Array.from(pixels.data.slice((40 * pixels.width + column) * 4, (40 * pixels.width + column) * 4 + 3));
    // Each place takes the colour around it: blue on the left, green on the right. The first result alone has only blue.
    const [red, green, blue] = at(28); expect(red).toBeLessThan(100); expect(green).toBeLessThan(120); expect(blue).toBeGreaterThan(140);
    if (index === 0) expect(at(68)[0]).toBeGreaterThan(200);
    else { const [r, g, b] = at(68); expect(r).toBeLessThan(100); expect(g).toBeGreaterThan(140); expect(b).toBeLessThan(100); }
  }
  // The small result is the active layer now: Upscale names it and says that the photo stays as it is.
  await page.getByTestId('menu-Image').click(); await page.getByRole('menuitem', { name: 'Upscale…' }).click();
  await expect(page.getByTestId('upscale-layer')).toHaveText('Layer: Removed');
  await expect(page.getByTestId('upscale-only-layer')).toHaveText('Only this layer is upscaled. For the whole photo, choose the picture layer first.');
  await expect(page.getByTestId('upscale-slow')).toHaveCount(0);
});

test('Remove ignores even a previously cached model', async ({ page }) => {
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('widthInput').fill('96'); await page.getByTestId('heightInput').fill('80'); await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'generated.png', mimeType: 'image/png', buffer: scene() }]);
  await page.evaluate(() => {
    const app = window as any;
    app.lookups = 0;
    app.__editorForTests.capabilities.models.resolveModel = async () => {
      app.lookups++;
      return { bytes: new Uint8Array(4), cacheHit: true };
    };
  });
  await selectObject(page);
  await page.getByTestId('compositor-editor').press('Shift+Backspace');
  await expect(page.getByTestId('remove-apply')).toBeEnabled({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).lookups)).toBe(0);
});

test('Upscale takes a 12 megapixel photo and built-in removal also works above that limit', async ({ page }) => {
  test.setTimeout(180_000);
  await mountForTest(page, { profile: 'pro' });
  const photo = async (width: number, height: number) => {
    await page.evaluate(async ([width, height]) => {
      const { Raster } = await import(/* @vite-ignore */ '/src/core/raster.ts' as string), { rectangleSelection } = await import(/* @vite-ignore */ '/src/core/selectionOps.ts' as string);
      const session = (window as any).__editorForTests.session;
      session.createDocument(width, height);
      session.insertRaster(Raster.fromPixels(width, height, 4, new Uint8Array(width! * height! * 4).fill(200).map((value, i) => (i % 4 === 3 ? 255 : value))), 'Photo', { x: width! / 2, y: height! / 2 });
      session.replaceDocument({ ...session.document, selection: rectangleSelection({ x: 400, y: 400, width: 40, height: 40 }, session.document, false) });
      session.notify('document');
    }, [width, height]);
  };
  const upscale = async () => { await page.getByTestId('menu-Image').click(); await page.getByRole('menuitem', { name: 'Upscale…' }).click(); };
  await photo(4032, 3024);
  await upscale();
  await expect(page.getByTestId('upscale-run')).toBeEnabled();
  await expect(page.getByTestId('upscale-slow')).toHaveText('Upscaling a picture this size can take hours. You can cancel at any time.');
  await expect(page.getByTestId('upscale-only-layer')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('upscale-panel')).toHaveCount(0);
  await page.getByTestId('compositor-editor').press('Shift+Backspace');
  await expect(page.getByTestId('remove-panel')).toBeVisible();
  await expect(page.getByTestId('download-remove-model')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('remove-panel')).toHaveCount(0);

  await photo(4200, 3200);
  await upscale();
  // The command waits for the pixels, and the cancelled fill above may still be running.
  await expect(page.getByTestId('upscale-panel')).toContainText('AI Upscale works up to 13 megapixels. This picture is larger.', { timeout: 60_000 });
  await expect(page.getByTestId('upscale-run')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('upscale-panel')).toHaveCount(0);
  await page.getByTestId('compositor-editor').press('Shift+Backspace');
  await expect(page.getByTestId('remove-panel')).toBeVisible();
  await expect(page.getByTestId('download-remove-model')).toHaveCount(0);
  await expect(page.getByTestId('remove-apply')).toBeEnabled({ timeout: 90_000 });
  await page.getByTestId('remove-apply').click();
  await expect(page.getByTestId('remove-panel')).toHaveCount(0);
  expect((await manifest(page)).layers.at(-1).name).toBe('Removed');
});

test('Image Upscale exposes 2×/4× and strength, with no model request before Download and Upscale', async ({ page }) => {
  const external: string[] = [];
  let release!: () => void;
  page.on('request', (request) => { if (request.url().startsWith('https://huggingface.co/')) external.push(request.url()); });
  await page.route('https://huggingface.co/**', async (route) => { await new Promise<void>((resolve) => { release = resolve; }); await route.abort().catch(() => {}); });
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('widthInput').fill('96'); await page.getByTestId('heightInput').fill('80'); await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'generated.png', mimeType: 'image/png', buffer: scene() }]);
  await page.getByTestId('menu-Image').click();
  await page.getByRole('menuitem', { name: 'Upscale…' }).click();
  await expect(page.getByTestId('upscale-panel')).toBeVisible();
  await expect(page.getByRole('radio', { name: '2×' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: '4×' }).click();
  await expect(page.getByTestId('upscale-strength')).toHaveValue('75');
  expect(external).toEqual([]);
  await expect(page.getByTestId('upscale-run')).toBeEnabled();
  await page.getByTestId('upscale-run').click();
  await expect.poll(() => external.length).toBe(1);
  await expect(page.getByTestId('upscale-model-progress')).toBeVisible();
  // The model for 4× is loading: a second click must not start it again.
  await expect(page.getByTestId('upscale-run')).toBeDisabled();
  await expect(page.getByTestId('upscale-panel')).toContainText('The picture keeps its size on the canvas and gains detail. For a larger file, choose 4x under “Size” when you export.');
  const panel = page.getByTestId('upscale-panel'), cancel = panel.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toHaveCount(1);
  await cancel.click();
  release();
  await expect(page.getByTestId('upscale-model-progress')).toHaveCount(0);
  await expect(panel).toBeVisible();

  // The same for the calculation itself, by button and by Escape.
  await page.evaluate(async () => {
    const { genAiInference } = await import(/* @vite-ignore */ '/src/workers/genAiClient.ts' as string), editor = (window as any).__editorForTests;
    editor.capabilities.models.resolveModel = async () => ({ bytes: new Uint8Array(4), cacheHit: true });
    genAiInference.upscale = (...args: unknown[]) => new Promise((_, reject) => {
      (args.at(-1) as AbortSignal).addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
    });
  });
  for (const stop of [() => cancel.click(), () => page.keyboard.press('Escape')]) {
    await page.getByTestId('upscale-run').click();
    await expect(page.getByTestId('upscale-status')).toBeVisible();
    await stop();
    await expect(page.getByTestId('upscale-status')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('upscale-run')).toBeEnabled();
  }
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('optional local Real-ESRGAN fixture produces 2× layer pixels and reports generated-scene PSNR/SSIM vs Lanczos', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Model inference is covered in Chromium; command/download policy runs cross-browser.');
  test.skip(!hasX2, `Real-ESRGAN x2 is not available in ${MODEL_DIR}`);
  const highWidth = 64, highHeight = 48, high = detailScene(highWidth, highHeight);
  const low = lanczosRgba(high, highWidth, highHeight, highWidth / 2, highHeight / 2);
  const model = readFileSync(`${MODEL_DIR}/RealESRGAN_x2plus.onnx`);
  await page.route('https://huggingface.co/**', (route) => route.fulfill({ status: 200, body: model,
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(model.length) } }));
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('widthInput').fill('32'); await page.getByTestId('heightInput').fill('24'); await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'low.png', mimeType: 'image/png', buffer: Buffer.from(encodePng(low, 32, 24, 4)) }]);
  await page.getByTestId('menu-Image').click(); await page.getByRole('menuitem', { name: 'Upscale…' }).click();
  await expect(page.getByTestId('upscale-run')).toBeEnabled(); await page.getByTestId('upscale-run').click();
  await expect(page.getByTestId('upscale-panel')).toHaveCount(0, { timeout: 80_000 });
  const actual = await page.evaluate(() => {
    const raster = (window as any).__editorForTests.session.activeLayer.raster;
    return { width: raster.width, height: raster.height, pixels: Array.from(raster.toPixels()) as number[] };
  });
  expect([actual.width, actual.height]).toEqual([64, 48]);
  const ai = Uint8Array.from(actual.pixels), baseline = lanczosRgba(low, 32, 24, 64, 48);
  const timing = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const module = await load('/src/app/genaiFeature.tsx');
    return module.genAiTiming((window as any).__editorForTests.session).upscale;
  });
  if (process.env.FERNWORK_REQUIRE_WEBGPU) expect(timing.backend).toBe('webgpu');
  const result = { aiPsnr: psnr(ai, high), lanczosPsnr: psnr(baseline, high), aiSsim: ssim(ai, high), lanczosSsim: ssim(baseline, high), timing };
  expect(ai).not.toEqual(baseline);
  expect(result.aiPsnr).toBeGreaterThan(10);
  console.log(`GENAI GENERATED SCENE ${JSON.stringify(result)}`);
  await context.setOffline(true);
  const cachedBytes = await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const { cachedGenAiModel } = await load('/src/core/genai/models.ts');
    return (await cachedGenAiModel((window as any).__editorForTests.capabilities.models, 'realesrgan-x2plus'))?.bytes.byteLength ?? 0;
  });
  expect(cachedBytes).toBe(GENAI_MODELS['realesrgan-x2plus'].byteLength);
});

test('optional local Real-ESRGAN x4 fixture produces exact 4× layer dimensions', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Model inference is covered in Chromium; command/download policy runs cross-browser.');
  test.skip(!hasX4, `Real-ESRGAN x4 is not available in ${MODEL_DIR}`);
  const source = detailScene(16, 12), model = readFileSync(`${MODEL_DIR}/RealESRGAN_x4plus.onnx`);
  await page.route('https://huggingface.co/**', (route) => route.fulfill({ status: 200, body: model,
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(model.length) } }));
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('widthInput').fill('16'); await page.getByTestId('heightInput').fill('12'); await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'small.png', mimeType: 'image/png', buffer: Buffer.from(encodePng(source, 16, 12, 4)) }]);
  await page.getByTestId('menu-Image').click(); await page.getByRole('menuitem', { name: 'Upscale…' }).click();
  await page.getByRole('radio', { name: '4×' }).click(); await expect(page.getByTestId('upscale-run')).toBeEnabled();
  await page.getByTestId('upscale-run').click(); await expect(page.getByTestId('upscale-panel')).toHaveCount(0, { timeout: 80_000 });
  const value = await page.evaluate(async () => {
    const raster = (window as any).__editorForTests.session.activeLayer.raster;
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const timing = (await load('/src/app/genaiFeature.tsx')).genAiTiming((window as any).__editorForTests.session).upscale;
    return { width: raster.width, height: raster.height, timing };
  });
  expect([value.width, value.height]).toEqual([64, 48]);
  if (process.env.FERNWORK_REQUIRE_WEBGPU) expect(value.timing.backend).toBe('webgpu');
  console.log(`REALESRGAN X4 ${JSON.stringify(value.timing)}`);
});

function detailScene(width: number, height: number): Uint8Array {
  const output = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const edge = x > 7 + Math.sin(y / 4) * 3 && x < 50 && y > 8 && y < 39;
    const checker = ((x >> 2) + (y >> 2)) & 1;
    output.set(edge ? [45 + checker * 150, 160 - checker * 90, 55 + (x * 3) % 80, 255]
      : [28 + (x * 5 + y * 2) % 70, 52 + (y * 7) % 100, 120 + (x + y) % 80, 255], (y * width + x) * 4);
  }
  return output;
}

function removalScene(width: number, height: number): Uint8Array {
  const output = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const object = x >= 232 && x < 280 && y >= 238 && y < 274;
    output.set(object ? [230, 25, 20, 255] : [35 + x % 11, 90 + y % 7, 160 + (x + y) % 13, 255], (y * width + x) * 4);
  }
  return output;
}

function psnr(actual: Uint8Array, expected: Uint8Array): number {
  let squared = 0, count = 0;
  for (let i = 0; i < actual.length; i += 4) for (let c = 0; c < 3; c++) { const d = actual[i + c]! - expected[i + c]!; squared += d * d; count++; }
  return 10 * Math.log10(255 * 255 / (squared / count));
}

function ssim(actual: Uint8Array, expected: Uint8Array): number {
  const a: number[] = [], b: number[] = [];
  for (let i = 0; i < actual.length; i += 4) { a.push(actual[i]! * .2126 + actual[i + 1]! * .7152 + actual[i + 2]! * .0722); b.push(expected[i]! * .2126 + expected[i + 1]! * .7152 + expected[i + 2]! * .0722); }
  const ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length;
  let va = 0, vb = 0, covariance = 0;
  for (let i = 0; i < a.length; i++) { const da = a[i]! - ma, db = b[i]! - mb; va += da * da; vb += db * db; covariance += da * db; }
  va /= a.length - 1; vb /= b.length - 1; covariance /= a.length - 1;
  const c1 = (0.01 * 255) ** 2, c2 = (0.03 * 255) ** 2;
  return (2 * ma * mb + c1) * (2 * covariance + c2) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
}
