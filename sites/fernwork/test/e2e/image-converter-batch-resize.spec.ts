import { test, expect, Page } from '@playwright/test';
import JSZip from 'jszip';
import { clickAndDownload, resetAppState } from './util';

/** The converter settings sit behind "More options" (an inline disclosure); open it once. */
async function openMoreOptions(page: Page, id: string) {
  const button = page.locator(`#${id}-more`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}


function svgImage(width: number, height: number, colors: [string, string]) {
  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <defs>
        <linearGradient id="background" x2="1" y2="1">
          <stop stop-color="${colors[0]}"/>
          <stop offset="1" stop-color="${colors[1]}"/>
        </linearGradient>
        <pattern id="grid" width="71" height="53" patternUnits="userSpaceOnUse">
          <path d="M0 0L71 53M71 0L0 53" stroke="#fff" stroke-opacity=".34" stroke-width="7"/>
          <circle cx="35" cy="26" r="12" fill="#111" fill-opacity=".42"/>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#background)"/>
      <rect width="100%" height="100%" fill="url(#grid)"/>
    </svg>
  `);
}

const FILES = [
  { name: 'landscape.png', mimeType: 'image/svg+xml', buffer: svgImage(4000, 3000, ['#ff4d67', '#155eef']) },
  { name: 'portrait.png', mimeType: 'image/svg+xml', buffer: svgImage(3000, 4000, ['#0aa174', '#f7b731']) },
  { name: 'small.png', mimeType: 'image/svg+xml', buffer: svgImage(800, 600, ['#673de6', '#ff8a00']) },
];

async function decodedSize(page: Page, bytes: Uint8Array) {
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data)], { type: 'image/jpeg' }));
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  }, [...bytes]);
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/converters#image');
});

test('resizes an image batch, preserves manual edits until the batch size changes, and names ZIP outputs', async ({ page }) => {
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles(FILES);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(3);

  await openMoreOptions(page, 'img');
  await page.selectOption('#img-size-mode', 'long-edge');
  await expect(page.locator('#img-size-value')).toHaveValue('1920');

  const landscape = page.locator('#img-file-list .file-item').filter({ hasText: 'landscape.png' });
  const portrait = page.locator('#img-file-list .file-item').filter({ hasText: 'portrait.png' });
  const small = page.locator('#img-file-list .file-item').filter({ hasText: 'small.png' });
  await expect(landscape.locator('.image-size-summary')).toHaveText('4000×3000 → 1920×1440');
  await expect(portrait.locator('.image-size-summary')).toHaveText('3000×4000 → 1440×1920');
  await expect(small.locator('.image-size-summary')).toHaveText('original size');

  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({
    name: 'added-later.png',
    mimeType: 'image/svg+xml',
    buffer: svgImage(4000, 3000, ['#c026d3', '#0891b2']),
  });
  const addedLater = page.locator('#img-file-list .file-item').filter({ hasText: 'added-later.png' });
  await expect(addedLater.locator('.image-size-summary')).toHaveText('4000×3000 → 1920×1440');
  await addedLater.locator('.remove-file').click();
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(3);

  await landscape.locator('.cv-edit').click();
  await landscape.locator('.resize-w').fill('1600');
  await expect(landscape.locator('.resize-h')).toHaveValue('1200');
  await expect(landscape.locator('.image-size-summary')).toHaveText('4000×3000 → 1600×1200');
  await page.locator('#img-quality-all').fill('90');
  await expect(landscape.locator('.resize-w')).toHaveValue('1600');

  await page.locator('#img-size-value').fill('1280');
  await expect(landscape.locator('.resize-w')).toHaveValue('1280');
  await page.locator('#img-size-value').fill('1920');
  await expect(landscape.locator('.resize-w')).toHaveValue('1920');

  const convertAll = page.locator('#img-convert-all');
  await page.evaluate(() => {
    const button = document.querySelector('#img-convert-all')!;
    const labels: string[] = [];
    (window as typeof window & { __imageBatchProgress?: string[] }).__imageBatchProgress = labels;
    new MutationObserver(() => labels.push(button.textContent || '')).observe(button, { childList: true });
  });
  await convertAll.click();
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(3, { timeout: 30_000 });
  expect(await page.evaluate(() => (
    (window as typeof window & { __imageBatchProgress?: string[] }).__imageBatchProgress
  ))).toEqual(expect.arrayContaining(['Converting 1 / 3…', 'Converting 3 / 3…']));
  const highQuality = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Download ZIP' }).click(),
    'converter-resize-high',
  );
  expect(highQuality.name).toBe('resized-images.zip');
  const highZip = await JSZip.loadAsync(highQuality.bytes);
  expect(Object.keys(highZip.files).sort()).toEqual([
    'landscape-1920x1440.jpg',
    'portrait-1440x1920.jpg',
    'small.jpg',
  ]);
  expect(await decodedSize(page, await highZip.file('landscape-1920x1440.jpg')!.async('uint8array')))
    .toEqual({ width: 1920, height: 1440 });
  expect(await decodedSize(page, await highZip.file('portrait-1440x1920.jpg')!.async('uint8array')))
    .toEqual({ width: 1440, height: 1920 });
  expect(await decodedSize(page, await highZip.file('small.jpg')!.async('uint8array')))
    .toEqual({ width: 800, height: 600 });

  const highLandscapeBytes = (await highZip.file('landscape-1920x1440.jpg')!.async('uint8array')).byteLength;
  await page.locator('#img-quality-all').fill('20');
  await convertAll.click();
  await expect(convertAll).toBeEnabled({ timeout: 30_000 });
  await expect(convertAll).toHaveText('Convert all');
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(3, { timeout: 30_000 });
  const lowQuality = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Download ZIP' }).click(),
    'converter-resize-low',
  );
  const lowZip = await JSZip.loadAsync(lowQuality.bytes);
  const lowLandscapeBytes = (await lowZip.file('landscape-1920x1440.jpg')!.async('uint8array')).byteLength;
  expect(lowLandscapeBytes).toBeLessThan(highLandscapeBytes);
});

test('continues after a failed image and reports the failure when the batch finishes', async ({ page }) => {
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'first.png', mimeType: 'image/svg+xml', buffer: svgImage(320, 240, ['#f00', '#00f']) },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
    { name: 'last.png', mimeType: 'image/svg+xml', buffer: svgImage(240, 320, ['#0f0', '#f0f']) },
  ]);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(3);

  const convertAll = page.locator('#img-convert-all');
  await convertAll.click();
  await expect(convertAll).toBeEnabled();
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(2);
  await expect(page.locator('.toast').filter({ hasText: 'Failed to convert broken.png: This file is not an image the browser can open.' })).toBeVisible();
  await expect(page.locator('.toast').filter({ hasText: 'Converted 2/3 images · 1 failed' })).toBeVisible();
});

test('keeps the batch controls inside a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles(FILES);
  await openMoreOptions(page, 'img');
  await page.selectOption('#img-size-mode', 'fit');
  await expect(page.locator('#img-size-box-width')).toBeVisible();
  await expect.poll(() => page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))).toEqual({ clientWidth: 360, scrollWidth: 360 });
});

test('keeps each lossy output at or below the max file size', async ({ page }) => {
  const noise = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1600, 1200);
    const context = canvas.getContext('2d')!;
    const pixels = context.createImageData(1600, 1200);
    let seed = 7;
    for (let index = 0; index < pixels.data.length; index += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      pixels.data[index] = index % 4 === 3 ? 255 : seed & 255;
    }
    context.putImageData(pixels, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'noise.png', mimeType: 'image/png', buffer: Buffer.from(noise) },
  ]);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1);
  await page.selectOption('#img-format-all', 'image/jpeg');
  await openMoreOptions(page, 'img');
  await page.locator('#img-max-kb').fill('150');

  const convertAll = page.locator('#img-convert-all');
  await convertAll.click();
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(1, { timeout: 30_000 });
  const download = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Download ZIP' }).click(),
    'converter-max-kb',
  );
  const zip = await JSZip.loadAsync(download.bytes);
  const [name] = Object.keys(zip.files);
  expect(name).toBe('noise.jpg');
  const bytes = await zip.file(name)!.async('uint8array');
  expect(bytes.byteLength).toBeLessThanOrEqual(150 * 1024);
  expect(bytes.byteLength).toBeGreaterThan(60 * 1024);
});
