import { test, expect } from '@playwright/test';
import { clickAndDownload, resetAppState } from './util';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwqsWQAAAABJRU5ErkJggg==',
  'base64',
);

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.route('https://**', route => route.abort());
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({
    name: 'pixel.png', mimeType: 'image/png', buffer: ONE_PIXEL_PNG,
  });
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1);
});

for (const format of [
  { mime: 'image/avif', ext: 'avif', signature: Buffer.from('ftyp'), offset: 4 },
  { mime: 'image/gif', ext: 'gif', signature: Buffer.from('GIF89a'), offset: 0 },
  { mime: 'image/bmp', ext: 'bmp', signature: Buffer.from('BM'), offset: 0 },
]) {
  test(`encodes and previews a real ${format.ext.toUpperCase()} locally`, async ({ page }) => {
    await page.selectOption('#img-format-all', format.mime);
    await page.getByRole('button', { name: 'Convert all' }).click();
    await expect(page.locator('#img-file-list .badge-success')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByAltText('After conversion')).toBeVisible();
    const result = await clickAndDownload(
      page,
      () => page.locator('.dl-single').click(),
      `converter-${format.ext}`,
    );
    expect(result.name).toBe(`pixel.${format.ext}`);
    expect(result.bytes.subarray(format.offset, format.offset + format.signature.length)).toEqual(format.signature);
    const decoded = await page.evaluate(async bytes => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
      return { width: bitmap.width, height: bitmap.height };
    }, [...result.bytes]);
    expect(decoded).toEqual({ width: 1, height: 1 });
  });
}
