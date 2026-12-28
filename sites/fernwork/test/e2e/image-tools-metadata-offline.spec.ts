import { expect, test } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';
import { openImageAction } from './image-tools-ui';

function jpegWithExif() {
  const canvas = createCanvas(80, 60);
  const context = canvas.getContext('2d');
  context.fillStyle = '#d62f4b';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const jpeg = canvas.toBuffer('image/jpeg', 90);

  const tiff = Buffer.alloc(43);
  tiff.write('II', 0, 'ascii');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  tiff.writeUInt16LE(0x010f, 10); // Make
  tiff.writeUInt16LE(2, 12); // ASCII
  tiff.writeUInt32LE(5, 14);
  tiff.writeUInt32LE(38, 18);
  tiff.writeUInt16LE(0x0112, 22); // Orientation
  tiff.writeUInt16LE(3, 24); // SHORT
  tiff.writeUInt32LE(1, 26);
  tiff.writeUInt16LE(6, 30);
  tiff.writeUInt32LE(0, 34);
  tiff.write('ACME\0', 38, 'ascii');

  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const segment = Buffer.alloc(4);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, payload, jpeg.subarray(2)]);
}

test('reads current-version EXIF with every cross-origin request blocked', async ({ page }, testInfo) => {
  const appOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
  const blockedRequests: string[] = [];
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (new URL(url).origin !== appOrigin) {
      blockedRequests.push(url);
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name: 'camera.jpg', mimeType: 'image/jpeg', buffer: jpegWithExif(),
  });
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('60x80');
  await openImageAction(page, 'Metadata');
  await page.getByRole('button', { name: 'Read EXIF' }).click();
  const rows = page.locator('.oo-img-table-wrap tr');
  await expect(rows.filter({ hasText: 'Make' })).toContainText('ACME');
  await expect(rows.filter({ hasText: 'Orientation' })).toContainText('6');
  expect(blockedRequests.filter((url) => /exifr|jsdelivr/i.test(url))).toEqual([]);

  await page.getByRole('button', { name: 'Strip metadata' }).click();
  await page.getByRole('button', { name: 'Read EXIF' }).click();
  await expect(page.locator('.oo-img-table-wrap')).toContainText('No metadata loaded.');
  await expect(page.locator('.toast').last()).toContainText('No EXIF metadata found');
});
