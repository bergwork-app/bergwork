import { expect, test } from '@playwright/test';
import { resetAppState } from './util';
import { closeImagePanel, openImageAction, selectImage } from './image-tools-ui';

const image = (color: string) => Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
    <rect width="120" height="80" fill="${color}"/>
  </svg>
`);

test('clears a palette when the image or its pixel version changes', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
    { name: 'red.svg', mimeType: 'image/svg+xml', buffer: image('#d62f4b') },
    { name: 'green.svg', mimeType: 'image/svg+xml', buffer: image('#15803d') },
  ]);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(2);
  await openImageAction(page, 'Colors');
  await page.getByRole('button', { name: 'Extract palette' }).click();
  await expect(page.locator('.oo-img-palette button')).not.toHaveCount(0);

  await closeImagePanel(page);
  await selectImage(page, 1);
  await openImageAction(page, 'Colors');
  await expect(page.locator('.oo-img-palette button')).toHaveCount(0);

  await page.getByRole('button', { name: 'Extract palette' }).click();
  await expect(page.locator('.oo-img-palette button')).not.toHaveCount(0);
  await closeImagePanel(page);
  await openImageAction(page, 'Transform');
  await page.locator('.oo-img-action-panel').getByRole('button', { name: 'Rotate right' }).click();
  await closeImagePanel(page);
  await openImageAction(page, 'Colors');
  await expect(page.locator('.oo-img-palette button')).toHaveCount(0);
});
