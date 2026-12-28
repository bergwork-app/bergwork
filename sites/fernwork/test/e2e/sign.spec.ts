import { test, expect } from '@playwright/test';
import { openPdfTools, uploadPdf, clearToasts, selectPdfTool } from './util';

test.describe('Sign tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T1-8 typed signature can be configured and placed on the live page', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await clearToasts(page);

    await selectPdfTool(page, 'Visual signature');
    const options = page.getByLabel('Visual signature options');
    await options.getByLabel('Text').fill('Alice Tester');
    const surface = page.locator('.oo-pdf-page-surface').first();
    await surface.scrollIntoViewIfNeeded();
    const box = await surface.boundingBox();
    if (!box) throw new Error('PDF page surface is not visible.');
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.4);

    await expect(page.locator('.oo-pdf-object.type-signature'))
      .toBeVisible({ timeout: 10_000 });
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
  });
});
