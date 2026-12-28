import { expect, test } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';
import { openImageAction, selectImage } from './image-tools-ui';

const red = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="80" height="40">
    <rect width="80" height="40" fill="#d62f4b"/>
  </svg>
`);
const blue = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="40" height="80">
    <rect width="40" height="80" fill="#2176ae"/>
  </svg>
`);

async function openTwo(page) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
    { name: 'red.svg', mimeType: 'image/svg+xml', buffer: red },
    { name: 'blue.svg', mimeType: 'image/svg+xml', buffer: blue },
  ]);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(2);
}

test.describe('Image Tools session persistence', () => {
  test('restores the tab that was active before reload', async ({ page }) => {
    await openTwo(page);
    const tabs = page.locator('.oo-img-tab:not(.oo-img-tab-add)');
    await selectImage(page, 1);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(500);

    await page.reload();
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(2);
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)').nth(1)).toHaveAttribute('aria-selected', 'true');
  });

  test('does not resurrect a closed document from a delayed save', async ({ page }) => {
    await openTwo(page);
    const tabs = page.locator('.oo-img-tab:not(.oo-img-tab-add)');
    await openImageAction(page, 'Layers');
    await page.getByRole('button', { name: 'Image Base image' }).click();
    await page.locator('.oo-img-layer-props input[type="range"]').fill('60');
    await tabs.nth(0).locator('.oo-img-tab-close').click();
    await expect(tabs).toHaveCount(1);
    await page.waitForTimeout(700);

    await page.reload();
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
    await expect(page.locator('.oo-img-tab-name')).toHaveText('blue.svg');
  });

  test('does not resurrect a tab closed while an asynchronous edit finishes', async ({ page }) => {
    const canvas = createCanvas(4000, 3000);
    const context = canvas.getContext('2d');
    context.fillStyle = '#d62f4b';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await resetAppState(page);
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
      name: 'large.png', mimeType: 'image/png', buffer: canvas.toBuffer('image/png'),
    });
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('4000x3000');
    await openImageAction(page, 'Transform');
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function delayedToBlob(callback, type, quality) {
        return original.call(this, (blob) => window.setTimeout(() => callback(blob), 800), type, quality);
      };
    });
    await page.locator('.oo-img-action-panel').getByRole('button', { name: 'Rotate right' }).click();
    await page.locator('.oo-img-tab-close').evaluate((node: HTMLElement) => node.click());
    await expect(page.locator('.oo-img-empty')).toBeVisible();
    await page.waitForTimeout(2_000);
    const storedDocumentCount = await page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('fernwork-images-v1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction('documents', 'readonly');
      const count = await new Promise<number>((resolve, reject) => {
        const request = transaction.objectStore('documents').count();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      return count;
    });
    expect(storedDocumentCount).toBe(0);

    await page.reload();
    await expect(page.locator('.oo-img-empty')).toBeVisible();
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(0);
  });
});
