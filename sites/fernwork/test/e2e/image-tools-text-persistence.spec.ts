import { expect, test } from '@playwright/test';
import { resetAppState } from './util';
import { chooseImageTool, openImageAction } from './image-tools-ui';

const svg = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">
    <rect width="400" height="200" fill="#2176ae"/>
  </svg>
`);

test('commits Ctrl+Enter text edits to the persisted version', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name: 'text.svg', mimeType: 'image/svg+xml', buffer: svg,
  });
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('400x200');
  const box = await page.locator('.oo-img-canvas').boundingBox();
  expect(box).not.toBeNull();
  await chooseImageTool(page, 'Text');
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.locator('.oo-img-inline-text').fill('Persisted caption');
  await page.locator('.oo-img-inline-text').press('Control+Enter');
  await expect(page.locator('.oo-img-inline-text')).toHaveCount(0);
  await page.waitForTimeout(700);

  await page.reload();
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('400x200');
  await openImageAction(page, 'Layers');
  await expect(page.locator('.oo-img-layer-row')).toContainText(['Persisted caption', 'Image']);
});
