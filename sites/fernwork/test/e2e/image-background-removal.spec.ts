import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resetAppState } from './util';
import { buildTinyBackgroundModel } from '../fixtures/background-removal/tiny-model.mjs';
import { closeImagePanel, imagePanel, openImageAction } from './image-tools-ui';

// End-to-end check of the background-removal pipeline with the vendored
// ONNX Runtime (WASM backend in headless Chromium) and tiny stand-in models
// that have the real models' I/O contract: bright pixels -> foreground.
// They replace the real ones through window.FERNWORK_BACKGROUND_MODELS.
//
// Opt-in smoke test with the real models (the best one downloads 200 MB):
// BG_REMOVAL_REAL_MODEL=1 npx playwright test image-background-removal

const FAST_URL = 'https://models.fernwork.test/tiny-fast.onnx';
const OWN_URL = 'https://models.fernwork.test/tiny-best.onnx';
const FALLBACK_URL = 'https://fallback.fernwork.test/tiny-best.onnx';

function tiny(inputSize: number, urls: string[]) {
  const body = Buffer.from(buildTinyBackgroundModel(inputSize));
  return { body, model: { urls, sha256: createHash('sha256').update(body).digest('hex'), byteLength: body.length } };
}
const fast = tiny(320, [FAST_URL]);
const best = tiny(1024, [OWN_URL, FALLBACK_URL]);

// Left half white (foreground for the tiny model), right half black.
const svg = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
    <rect width="100" height="100" fill="#ffffff"/>
    <rect x="100" width="100" height="100" fill="#000000"/>
  </svg>
`);

async function setup(page: Page, { sha256 = fast.model.sha256, delayMs = 0, ownServer = true, fallback = true } = {}) {
  const requests: string[] = [];
  await resetAppState(page);
  await page.addInitScript((models) => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    (window as any).FERNWORK_BACKGROUND_MODELS = models;
  }, { fast: { ...fast.model, sha256 }, best: best.model });
  await page.context().route(/^https:\/\/(models|fallback)\.fernwork\.test\//, async (route) => {
    const url = route.request().url();
    requests.push(url);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({
      status: (url === OWN_URL && !ownServer) || (url === FALLBACK_URL && !fallback) ? 503 : 200,
      body: url === FAST_URL ? fast.body : best.body,
      headers: {
        'content-type': 'application/octet-stream',
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
      },
    });
  });
  return requests;
}

async function openImage(page: Page) {
  await page.goto('/tools/image-tools');
  await expect(page.locator('.oo-img-workbench')).toBeVisible();
  await page.locator('.oo-img-workbench input[type="file"]').first().setInputFiles({
    name: 'split.svg',
    mimeType: 'image/svg+xml',
    buffer: svg,
  });
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('200x100');
}

async function openBackgroundPanel(page: Page) {
  await openImageAction(page, 'Background');
  await expect(page.getByText(/Best quality handles hair/)).toBeVisible();
}

async function downloadAlpha(page: Page) {
  if (await imagePanel(page).isVisible()) await closeImagePanel(page);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download current image' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('split.png');
  const png = readFileSync((await download.path())!).toString('base64');
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const alphaAt = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3];
    const colorAt = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
    return {
      width: bitmap.width,
      height: bitmap.height,
      left: alphaAt(25, 50),
      right: alphaAt(175, 50),
      leftColor: colorAt(25, 50),
    };
  }, png);
}

test.describe('Image Tools background removal', () => {
  test.setTimeout(120_000);

  test('removes the background locally, verifies and caches the model', async ({ page }) => {
    const requests = await setup(page);
    await openImage(page);
    await openBackgroundPanel(page);

    await page.getByRole('button', { name: 'Remove background' }).click();
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(page.locator('.oo-img-progress span')).toHaveText('Background removed', { timeout: 90_000 });
    expect(requests).toEqual([FAST_URL]);

    const result = await downloadAlpha(page);
    expect(result).toMatchObject({ width: 200, height: 100 });
    expect(result.left).toBeGreaterThan(250);
    expect(result.right).toBeLessThan(5);
    expect(result.leftColor).toEqual([255, 255, 255]);

    // Second page load (fresh worker): model comes from the browser cache,
    // not the network. The edited image is restored from the image store.
    await page.reload();
    await expect(page.locator('.oo-img-tab-meta').first()).toHaveText('200x100');
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); // back to the picture with its background
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: 'Remove background' }).click();
    await expect(page.locator('.oo-img-progress span')).toHaveText('Background removed', { timeout: 90_000 });
    expect(requests).toEqual([FAST_URL]);
  });

  test('best quality starts from the original picture and falls back to the second source', async ({ page }) => {
    const requests = await setup(page, { ownServer: false });
    await openImage(page);
    await openBackgroundPanel(page);
    const label = page.locator('.oo-img-progress span');
    await page.getByRole('button', { name: 'Remove background' }).click();
    await expect(label).toHaveText('Background removed', { timeout: 90_000 });
    await expect(label).toBeHidden(); // the first run's message is gone, so the next one is the second run's
    // The offer stands right where the fast result was made, and names the download.
    await expect(page.getByText(/^Something missing or a rough edge\? .*\(one-time \d+ MB download, about 20 seconds\)\.$/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove background' })).toBeHidden();
    await page.getByRole('button', { name: 'Best quality' }).click();
    await expect(label).toHaveText('Background removed', { timeout: 90_000 });
    expect(requests).toEqual([FAST_URL, OWN_URL, FALLBACK_URL]);

    // The model is here now: no more talk of a download.
    await expect(page.getByText(/much better \(about 20 seconds\)\.$/)).toBeVisible();

    const result = await downloadAlpha(page);
    expect(result.left).toBeGreaterThan(250);
    expect(result.right).toBeLessThan(5);

    // Undoing both removals brings the untouched picture back.
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await undo.click();
    await undo.click();
    expect((await downloadAlpha(page)).right).toBe(255);
  });

  test('the fast result stays when best quality fails', async ({ page }) => {
    await setup(page, { ownServer: false, fallback: false });
    await openImage(page);
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: 'Remove background' }).click();
    await expect(page.getByText(/^Something missing or a rough edge\?/)).toBeVisible({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Best quality' }).click();
    await expect(page.locator('.oo-img-progress span')).toHaveText('Background removal failed', { timeout: 90_000 });
    await expect(page.getByText(/^Something missing or a rough edge\?/)).toBeVisible();

    const result = await downloadAlpha(page);
    expect(result.left).toBeGreaterThan(250);
    expect(result.right).toBeLessThan(5);
  });

  for (const [memory, warned] of [[2, true], [8, false]] as const) test(`a device with ${memory} GB is ${warned ? '' : 'not '}warned about the memory`, async ({ page }) => {
    await setup(page);
    await page.addInitScript((value) => Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value }), memory);
    await openImage(page);
    await openBackgroundPanel(page);
    await expect(page.getByText(/needs about 2.5 GB of free memory/)).toHaveCount(warned ? 1 : 0);
  });

  test('can be cancelled while the model downloads', async ({ page }) => {
    await setup(page, { delayMs: 4_000 });
    await openImage(page);
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: 'Remove background' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.oo-img-progress span')).toHaveText('Background removal cancelled');
    await expect(page.getByRole('button', { name: 'Remove background' })).toBeEnabled();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('200x100');
  });

  test('rejects a model whose SHA-256 does not match', async ({ page }) => {
    await setup(page, { sha256: '0'.repeat(64) });
    await openImage(page);
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: 'Remove background' }).click();
    await expect(page.locator('.oo-img-progress span')).toHaveText('Background removal failed', { timeout: 90_000 });
    await expect(page.getByText(/Could not download the model/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove background' })).toBeEnabled();
  });

  for (const button of [/^Remove background/, /^Best quality/]) test(`real model smoke test (opt-in): ${button}`, async ({ page }) => {
    test.skip(!process.env.BG_REMOVAL_REAL_MODEL, 'set BG_REMOVAL_REAL_MODEL=1 to run the real models');
    test.setTimeout(600_000);
    await resetAppState(page);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    });
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').first().setInputFiles({
      name: 'split.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(`
        <svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
          <rect width="200" height="100" fill="#ffffff"/>
          <circle cx="100" cy="50" r="30" fill="#d02020"/>
        </svg>
      `),
    });
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('200x100');
    await openBackgroundPanel(page);
    await page.getByRole('button', { name: button }).click();
    await expect(page.locator('.oo-img-progress span')).toHaveText('Background removed', { timeout: 540_000 });
    const result = await downloadAlpha(page);
    expect(result).toMatchObject({ width: 200, height: 100 });
    expect(result.left).toBeLessThan(30); // x=25: white background
  });
});
