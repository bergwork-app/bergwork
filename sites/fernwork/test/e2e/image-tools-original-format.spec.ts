import { expect, test, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { resetAppState } from './util';
import { chooseImageTool, closeImagePanel, expectActiveImage, openImageAction } from './image-tools-ui';

function jpegBuffer() {
  const canvas = createCanvas(120, 80);
  const context = canvas.getContext('2d');
  context.fillStyle = '#c2410c';
  context.fillRect(0, 0, 120, 80);
  context.fillStyle = '#fde047';
  context.fillRect(30, 20, 60, 40);
  return canvas.toBuffer('image/jpeg', 90);
}

async function openJpeg(page: Page) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpegBuffer(),
  });
  await expectActiveImage(page, 'photo.jpg');
}

async function expectJpegDownload(page: Page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download current image' }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('photo.jpg');
  const bytes = readFileSync((await download.path())!);
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
}

test.describe('Image Tools original export format', () => {
  test('keeps a JPEG name and default MIME after resizing', async ({ page }) => {
    await openJpeg(page);
    await openImageAction(page, 'Resize');
    const panel = page.locator('.oo-img-action-panel');
    await panel.getByRole('spinbutton', { name: 'Width' }).fill('60');
    await panel.getByRole('button', { name: 'Apply resize' }).click();
    await expectActiveImage(page, 'photo.jpg');
    await closeImagePanel(page);
    await expectJpegDownload(page);
  });

  test('keeps a JPEG name and default MIME after cropping', async ({ page }) => {
    await openJpeg(page);
    await chooseImageTool(page, 'Crop');
    await page.getByRole('button', { name: 'Apply crop' }).click();
    await expectActiveImage(page, 'photo.jpg');
    await expectJpegDownload(page);
  });
});
