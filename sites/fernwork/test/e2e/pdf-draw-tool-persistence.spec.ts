import { expect, test } from '@playwright/test';
import { openPdfTools, selectPdfTool, uploadPdf } from './util';

test('Draw stays active while creating consecutive freehand strokes', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  const draw = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').locator('.oo-pdf-tool-group-add > .oo-pdf-chrome-button');
  await selectPdfTool(page, 'Draw');
  await expect(draw).toContainText('Draw');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();

  const stroke = async (offset: number) => {
    await page.mouse.move(box!.x + 80, box!.y + 80 + offset);
    await page.mouse.down();
    await page.mouse.move(box!.x + 150, box!.y + 110 + offset, { steps: 6 });
    await page.mouse.up();
  };

  await stroke(0);
  await expect(draw).toHaveAttribute('aria-pressed', 'true');
  await stroke(55);
  await expect(page.locator('.oo-pdf-object.type-draw')).toHaveCount(2);
  await expect(draw).toHaveAttribute('aria-pressed', 'true');
  await expect(draw).toContainText('Draw');
});