import { test, expect } from '@playwright/test';
import { clickAndDownload, resetAppState } from './util';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwqsWQAAAABJRU5ErkJggg==',
  'base64',
);

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/converters#image');
});

test('offers every image format backed by a real encoder', async ({ page }) => {
  await expect.poll(() => page.locator('#img-format-all option').evaluateAll(options => (
    options.map(option => (option as HTMLOptionElement).value).filter(Boolean)
  ))).toEqual(expect.arrayContaining([
    'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/bmp',
  ]));
});

test('validates and downloads the selected native image format', async ({ page }) => {
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({
    name: 'pixel.png', mimeType: 'image/png', buffer: ONE_PIXEL_PNG,
  });
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1);
  await page.selectOption('#img-format-all', 'image/png');
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(page.locator('#img-file-list .badge-success')).toBeVisible();
  const result = await clickAndDownload(page, () => page.locator('.dl-single').click(), 'converter-capability');
  expect(result.name).toBe('pixel.png');
  expect(result.bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
});
