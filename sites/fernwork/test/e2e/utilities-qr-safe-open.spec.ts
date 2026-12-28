import { expect, test } from '@playwright/test';
import { clickAndDownload } from './util';

test('QR Reader only enables Open URL for safe web links', async ({ page }) => {
  await page.goto('/tools/utilities#qr-generate');
  await page.locator('#qr-input').fill('javascript:alert(document.domain)');
  await expect(page.locator('#qr-png')).toBeEnabled();
  const unsafeQr = await clickAndDownload(page, () => page.locator('#qr-png').click(), 'utilities-qr-safe-open');

  await page.evaluate(() => { window.location.hash = 'qr-scan'; });
  await page.locator('#qr-scan-input').setInputFiles(unsafeQr.path);
  await expect(page.locator('#qr-scan-output')).toHaveValue('javascript:alert(document.domain)');
  await expect(page.locator('#qr-scan-open')).toBeDisabled();
});
