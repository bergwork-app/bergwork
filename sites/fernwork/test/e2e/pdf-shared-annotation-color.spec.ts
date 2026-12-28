import { expect, test } from '@playwright/test';
import { openLayers, openPdfTools, openPropertySection, selectPdfTool, uploadPdf } from './util';

test('an edited rectangle stroke becomes the next arrow stroke default', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  await selectPdfTool(page, 'Rect');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + 70, box!.y + 70);
  await page.mouse.down();
  await page.mouse.move(box!.x + 170, box!.y + 130, { steps: 4 });
  await page.mouse.up();

  await openLayers(page, 'Properties');
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  const rectangle = inspector.getByRole('treeitem', { name: /^Rect/ }).first();
  await openPropertySection(rectangle, 'Appearance');
  await rectangle.getByLabel('Stroke', { exact: true }).fill('#c026d3');
  await expect(rectangle.getByLabel('Stroke', { exact: true })).toHaveValue('#c026d3');

  await selectPdfTool(page, 'Arrow');
  await expect(page.getByLabel('Arrow options').getByLabel('Color', { exact: true })).toHaveValue('#c026d3');

  await page.mouse.move(box!.x + 220, box!.y + 100);
  await page.mouse.down();
  await page.mouse.move(box!.x + 330, box!.y + 150, { steps: 4 });
  await page.mouse.up();
  const arrow = inspector.getByRole('treeitem').filter({ hasText: 'Arrow' }).first();
  await openPropertySection(arrow, 'Appearance');
  await expect(arrow.getByLabel('Stroke', { exact: true })).toHaveValue('#c026d3');
});
