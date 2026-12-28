import { expect, test } from '@playwright/test';
import { resetAppState } from './util';
import { chooseImageTool, closeImagePanel, openImageAction } from './image-tools-ui';

const svg = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="80" height="40">
    <rect width="40" height="40" fill="#ff0000"/>
    <rect x="40" width="40" height="40" fill="#0000ff"/>
  </svg>
`);

async function openImage(page) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await expect(page.locator('.oo-img-workbench')).toBeVisible();
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name: 'split.svg',
    mimeType: 'image/svg+xml',
    buffer: svg,
  });
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('80x40');
}

test.describe('Image Tools core editing', () => {
  test('rotates the image and keeps the operation undoable', async ({ page }) => {
    await openImage(page);
    await openImageAction(page, 'Transform');
    await page.locator('.oo-img-action-panel').getByRole('button', { name: 'Rotate right' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('40x80');
    await closeImagePanel(page);
    await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('80x40');
  });

  test('offers crop presets and applies live adjustments as history', async ({ page }) => {
    await openImage(page);
    await chooseImageTool(page, 'Crop');
    await page.getByLabel('Tool options').getByText('Ratio').locator('..').locator('select').selectOption('1:1');
    await expect(page.locator('.oo-img-inspector-note')).toHaveText('32x32 px');

    await openImageAction(page, 'Adjust');
    const brightness = page.locator('.oo-img-action-panel label', { hasText: 'Brightness' }).locator('input');
    await brightness.fill('-50');
    await expect(page.locator('.oo-img-action-panel label', { hasText: 'Brightness' }).locator('b')).toHaveText('-50');
    await page.getByRole('button', { name: 'Apply adjustments' }).click();
    await expect(brightness).toHaveValue('0');
    await closeImagePanel(page);
    await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  });
});
