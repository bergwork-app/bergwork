import { expect, test } from '@playwright/test';
import { chooseImageTool, openImageMode } from './image-tools-ui';
import { openImage, screenOf, settledCrop } from './image-tools-touch';

// Enter and Delete do the obvious thing: Enter applies a crop, Delete/Backspace removes the selected layer.

test('Enter applies the crop box', async ({ page }) => {
  await openImage(page, 1000, 800);
  const panel = await openImageMode(page, 'Edit');
  await panel.getByRole('button', { name: 'Crop', exact: true }).click();
  await expect(page.locator('.oo-img-canvas')).toHaveAttribute('data-crop', /./);
  const crop = (await settledCrop(page))!;
  await page.locator('.oo-img-canvas').hover();
  await page.keyboard.press('Enter');
  await expect(page.locator('.oo-img-file-meta, .oo-img-framebar').first()).toContainText(`${crop.w}×${crop.h}`);
});

test('Delete removes the selected shape', async ({ page }) => {
  await openImage(page, 1000, 800);
  const panel = await chooseImageTool(page, 'Shape');
  const from = await screenOf(page, { x: 200, y: 200 });
  const to = await screenOf(page, { x: 600, y: 500 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(panel).toContainText('Layers · 2');
  await page.keyboard.press('Delete');
  await expect(panel).toContainText('Layers · 1');
});
