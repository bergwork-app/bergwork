import { expect, test } from '@playwright/test';
import { openPdfTools } from './util';

test('a fresh PDF workbench mounts without a document or native runtime', async ({ page }) => {
  test.setTimeout(20_000);
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await expect(page.locator('.oo-pdf-shell')).toBeVisible();
  await expect(page.locator('.oo-pdf-empty')).toBeVisible();
  expect(errors).toEqual([]);
});
