import { expect, test, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';
import { chooseImageTool, closeImagePanel, openImageAction, selectImage } from './image-tools-ui';

function imageBuffer(width: number, height: number, color: string) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

async function openImages(page: Page, images: Array<{ name: string; width: number; height: number; color: string }>) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await expect(page.locator('.oo-img-workbench')).toBeVisible();
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles(images.map((image) => ({
    name: image.name,
    mimeType: 'image/png',
    buffer: imageBuffer(image.width, image.height, image.color),
  })));
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(images.length);
}

async function expectFittedAndCentered(page: Page, width: number, height: number, color: [number, number, number]) {
  const canvas = page.locator('.oo-img-canvas');
  await expect.poll(async () => {
    return canvas.evaluate((node: HTMLCanvasElement, target) => {
      const context = node.getContext('2d', { willReadFrequently: true });
      if (!context) return null;
      const pixels = context.getImageData(0, 0, node.width, node.height).data;
      let minX = node.width;
      let minY = node.height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < node.height; y += 1) {
        for (let x = 0; x < node.width; x += 1) {
          const offset = (y * node.width + x) * 4;
          if (Math.abs(pixels[offset] - target[0]) <= 8 &&
            Math.abs(pixels[offset + 1] - target[1]) <= 8 &&
            Math.abs(pixels[offset + 2] - target[2]) <= 8 &&
            pixels[offset + 3] > 240) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      if (maxX < 0) return null;
      const dpr = node.width / node.getBoundingClientRect().width;
      return {
        canvasWidth: node.width / dpr,
        canvasHeight: node.height / dpr,
        left: minX / dpr,
        top: minY / dpr,
        right: (maxX + 1) / dpr,
        bottom: (maxY + 1) / dpr,
      };
    }, color);
  }).not.toBeNull();

  const bounds = await canvas.evaluate((node: HTMLCanvasElement, target) => {
    const context = node.getContext('2d', { willReadFrequently: true })!;
    const pixels = context.getImageData(0, 0, node.width, node.height).data;
    let minX = node.width;
    let minY = node.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < node.height; y += 1) {
      for (let x = 0; x < node.width; x += 1) {
        const offset = (y * node.width + x) * 4;
        if (Math.abs(pixels[offset] - target[0]) <= 8 &&
          Math.abs(pixels[offset + 1] - target[1]) <= 8 &&
          Math.abs(pixels[offset + 2] - target[2]) <= 8 &&
          pixels[offset + 3] > 240) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
    }
    const dpr = node.width / node.getBoundingClientRect().width;
    return {
      canvasWidth: node.width / dpr,
      canvasHeight: node.height / dpr,
      left: minX / dpr,
      top: minY / dpr,
      right: (maxX + 1) / dpr,
      bottom: (maxY + 1) / dpr,
    };
  }, color);
  const padding = bounds.canvasWidth < 720 ? 28 : 56;
  const scale = Math.min(
    (bounds.canvasWidth - padding * 2) / width,
    (bounds.canvasHeight - padding * 2) / height,
    1,
  );
  const expectedLeft = (bounds.canvasWidth - width * scale) / 2;
  const expectedTop = (bounds.canvasHeight - height * scale) / 2;

  await expect(page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name: `${Math.round(scale * 100)}%` })).toBeVisible();
  expect(bounds.left).toBeGreaterThanOrEqual(-1);
  expect(bounds.top).toBeGreaterThanOrEqual(-1);
  expect(bounds.right).toBeLessThanOrEqual(bounds.canvasWidth + 1);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.canvasHeight + 1);
  expect(Math.abs(bounds.left - expectedLeft)).toBeLessThanOrEqual(2);
  expect(Math.abs(bounds.top - expectedTop)).toBeLessThanOrEqual(2);
  expect(Math.abs((bounds.canvasWidth - bounds.right) - expectedLeft)).toBeLessThanOrEqual(2);
  expect(Math.abs((bounds.canvasHeight - bounds.bottom) - expectedTop)).toBeLessThanOrEqual(2);
}

async function openAction(page: Page, name: string) {
  await openImageAction(page, name);
}

test.describe('Image Tools view refit', () => {
  test('refits after resize, crop, 90-degree rotation, undo and redo', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await openImages(page, [{ name: 'landscape.png', width: 4000, height: 3000, color: '#d62f4b' }]);
    await expectFittedAndCentered(page, 4000, 3000, [214, 47, 75]);

    await openAction(page, 'Resize');
    const resizePanel = page.locator('.oo-img-action-panel');
    await resizePanel.getByRole('spinbutton', { name: 'Width' }).fill('1280');
    await resizePanel.getByRole('button', { name: 'Apply resize' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('1280x960');
    await closeImagePanel(page);
    await expectFittedAndCentered(page, 1280, 960, [214, 47, 75]);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('4000x3000');
    await expectFittedAndCentered(page, 4000, 3000, [214, 47, 75]);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('1280x960');
    await expectFittedAndCentered(page, 1280, 960, [214, 47, 75]);

    await openAction(page, 'Transform');
    await page.locator('.oo-img-action-panel').getByRole('button', { name: 'Rotate right' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('960x1280');
    await closeImagePanel(page);
    await expectFittedAndCentered(page, 960, 1280, [214, 47, 75]);

    await chooseImageTool(page, 'Crop');
    await page.getByRole('button', { name: 'Apply crop' }).click();
    await closeImagePanel(page);
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('768x1024');
    await expectFittedAndCentered(page, 768, 1024, [214, 47, 75]);
  });

  test('refits the active image after batch resize and a changed tab when it becomes active', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await openImages(page, [
      { name: 'landscape.png', width: 4000, height: 3000, color: '#d62f4b' },
      { name: 'portrait.png', width: 3000, height: 4000, color: '#2176ae' },
    ]);

    await selectImage(page, 1);
    await expectFittedAndCentered(page, 3000, 4000, [33, 118, 174]);
    await selectImage(page, 0);
    await expectFittedAndCentered(page, 4000, 3000, [214, 47, 75]);

    await openAction(page, 'Resize');
    await page.getByRole('button', { name: 'All images (2)' }).click();
    const panel = page.locator('.oo-img-action-panel');
    await panel.getByLabel('Size mode').selectOption('long-edge');
    await panel.getByRole('spinbutton', { name: 'Size (px)', exact: true }).fill('1280');
    await panel.getByRole('button', { name: 'Apply to all in editor' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText(['1280x960', '960x1280']);
    await closeImagePanel(page);
    await expectFittedAndCentered(page, 1280, 960, [214, 47, 75]);

    await selectImage(page, 1);
    await expectFittedAndCentered(page, 960, 1280, [33, 118, 174]);
  });
});
