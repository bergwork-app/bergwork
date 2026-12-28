import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { clickAndDownload, resetAppState } from './util';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwqsWQAAAABJRU5ErkJggg==',
  'base64',
);

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/converters#image');
});

test('keeps every batch item when output base names collide', async ({ page }) => {
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: ONE_PIXEL_PNG },
    { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: ONE_PIXEL_PNG },
  ]);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(2);
  await page.selectOption('#img-format-all', 'image/png');
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(2);

  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Download ZIP' }).click(), 'converter-batch');
  const zip = await JSZip.loadAsync(result.bytes);
  expect(Object.keys(zip.files).sort()).toEqual(['photo (2).png', 'photo.png']);
  for (const entry of Object.values(zip.files)) {
    const bytes = await entry.async('uint8array');
    expect(Buffer.from(bytes.subarray(0, 8))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
});

test('reports a broken image as failed and never enables its download', async ({ page }) => {
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({
    name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image'),
  });
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(page.locator('.toast')).toContainText('Failed to convert broken.jpg: This file is not an image the browser can open.');
  await expect(page.locator('.toast')).not.toContainText('Converted 1/1');
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download ZIP' })).toBeDisabled();
});
