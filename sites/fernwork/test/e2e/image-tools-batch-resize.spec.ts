import { expect, test, type Page } from '@playwright/test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { resetAppState } from './util';
import { chooseImageTool, closeImagePanel, openImageAction } from './image-tools-ui';

function imageBuffer(width: number, height: number, mime: 'image/png' | 'image/jpeg') {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#147d64';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#f9c74f';
  ctx.fillRect(width / 4, height / 4, width / 2, height / 2);
  return mime === 'image/jpeg' ? canvas.toBuffer('image/jpeg', 88) : canvas.toBuffer('image/png');
}

async function decodedPixels(bytes: Buffer) {
  const image = await loadImage(bytes);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return {
    width: image.width,
    height: image.height,
    pixels: Buffer.from(ctx.getImageData(0, 0, image.width, image.height).data),
  };
}

const images = [
  { name: 'landscape.png', mimeType: 'image/png', buffer: imageBuffer(4000, 3000, 'image/png') },
  { name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: imageBuffer(3000, 4000, 'image/jpeg') },
  { name: 'small.png', mimeType: 'image/png', buffer: imageBuffer(800, 600, 'image/png') },
];

async function openImages(page: Page) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await expect(page.locator('.oo-img-workbench')).toBeVisible();
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles(images);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(3);
  await openImageAction(page, 'Resize');
  await page.getByRole('button', { name: 'All images (3)' }).click();
}

test.describe('Image Tools batch resize', () => {
  test('downloads the resized batch and applies one undoable version to every document', async ({ page }) => {
    test.setTimeout(120_000);
    await openImages(page);

    const panel = page.locator('.oo-img-action-panel');
    await panel.getByLabel('Size mode').selectOption('long-edge');
    await panel.getByRole('spinbutton', { name: 'Size (px)', exact: true }).fill('1920');
    await panel.getByLabel('Format').selectOption('image/jpeg');
    await expect(panel).toContainText('3 images · 2 will be resized');
    const preview = panel.getByLabel('Batch resize preview');
    const rows = preview.locator('.oo-img-resize-preview-list > div');
    await expect(rows.filter({ hasText: 'landscape.png' })).toContainText('4000×3000 → 1920×1440');
    await expect(rows.filter({ hasText: 'portrait.jpg' })).toContainText('3000×4000 → 1440×1920');
    await expect(rows.filter({ hasText: 'small.png' })).toContainText('800×600 unchanged');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Resize & download ZIP (3)' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('resized-images.zip');
    const path = await download.path();
    expect(path).not.toBeNull();
    const zip = await JSZip.loadAsync(readFileSync(path!));
    const expected = new Map([
      ['landscape-1920x1440.jpg', [1920, 1440]],
      ['portrait-1440x1920.jpg', [1440, 1920]],
      ['small-800x600.jpg', [800, 600]],
    ]);
    expect(Object.keys(zip.files).sort()).toEqual([...expected.keys()].sort());
    for (const [name, [width, height]] of expected) {
      const bytes = await zip.file(name)!.async('nodebuffer');
      expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      const decoded = await loadImage(bytes);
      expect([decoded.width, decoded.height]).toEqual([width, height]);
    }

    await page.getByRole('button', { name: 'Apply to all in editor' }).click();
    await expect(page.locator('.toast').last()).toContainText('3 images resized');
    await expect(page.locator('.oo-img-tab-meta')).toHaveText(['1920x1440', '1440x1920', '800x600']);

    await closeImagePanel(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.oo-img-tab-meta').first()).toHaveText('4000x3000');
    await expect(page.locator('.oo-img-tab-meta').nth(1)).toHaveText('1440x1920');
  });

  test('stacks batch controls without horizontal overflow on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openImages(page);
    await expect(page.getByRole('button', { name: 'Resize & download ZIP (3)' })).toBeVisible();
    const overflow = await page.locator('.oo-img-action-panel').evaluate((panel) => panel.scrollWidth - panel.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('scales editable overlays identically in the ZIP and editor paths', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
      { name: 'overlay.png', mimeType: 'image/png', buffer: imageBuffer(200, 100, 'image/png') },
      { name: 'other.png', mimeType: 'image/png', buffer: imageBuffer(100, 200, 'image/png') },
    ]);
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(2);

    const canvas = page.locator('.oo-img-canvas');
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await chooseImageTool(page, 'Text');
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.locator('.oo-img-inline-text').fill('Scaled');
    await page.locator('.oo-img-inline-text').press('Control+Enter');

    await openImageAction(page, 'Resize');
    await page.getByRole('button', { name: 'All images (2)' }).click();
    const panel = page.locator('.oo-img-action-panel');
    await panel.getByLabel('Size mode').selectOption('percent');
    await panel.getByRole('spinbutton', { name: 'Size (%)', exact: true }).fill('50');
    await panel.getByLabel('Format').selectOption('image/png');

    const zipDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Resize & download ZIP (2)' }).click();
    const zipDownload = await zipDownloadPromise;
    const zip = await JSZip.loadAsync(readFileSync((await zipDownload.path())!));
    const zipped = await zip.file('overlay-100x50.png')!.async('nodebuffer');

    await page.getByRole('button', { name: 'Apply to all in editor' }).click();
    await expect(page.locator('.oo-img-tab-meta').first()).toHaveText('100x50');
    await closeImagePanel(page);
    const editorDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download current image' }).click();
    const editorDownload = await editorDownloadPromise;
    const editor = readFileSync((await editorDownload.path())!);

    const zippedImage = await decodedPixels(zipped);
    const editorImage = await decodedPixels(editor);
    expect([zippedImage.width, zippedImage.height]).toEqual([100, 50]);
    expect(editorImage.pixels).toEqual(zippedImage.pixels);
  });
});
