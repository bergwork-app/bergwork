import { expect, Page, test } from '@playwright/test';
import { openPdfTools, uploadPdf } from './util';

const zoomRatio = async (page: Page) => {
  const text = await page.locator('.oo-pdf-zoom-control', { hasText: '%' }).first().innerText();
  return Number.parseInt(text, 10) / 100;
};

test('modifier trackpad wheel zoom uses the faster PDF editing response', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const viewport = page.locator('.oo-pdf-viewport');
  const before = await zoomRatio(page);
  await viewport.dispatchEvent('wheel', {
    deltaY: -100,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    clientX: 500,
    clientY: 400,
  });
  await expect.poll(() => zoomRatio(page)).toBeGreaterThan(before * 1.15);
});