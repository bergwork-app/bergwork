import { expect, test } from '@playwright/test';
import { clickAndDownload } from './util';

test('editing QR content immediately invalidates the downloadable preview', async ({ page }) => {
  await page.goto('/tools/utilities#qr-generate');
  await expect(page.locator('#qr-png')).toBeEnabled();
  await page.clock.install();

  // Edit and read the button state in the same task: Playwright's installed clock keeps ticking in
  // real time, so on a loaded machine the 80 ms re-render could finish before a separate
  // toBeDisabled() poll ran and the test failed although the preview was invalidated (origin/main flake).
  const disabledRightAfterEdit = await page.locator('#qr-input').evaluate((input: HTMLTextAreaElement) => {
    input.value = 'new payload';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return (document.getElementById('qr-png') as HTMLButtonElement).disabled;
  });
  expect(disabledRightAfterEdit).toBe(true);
  await page.clock.runFor(100);
  await expect(page.locator('#qr-png')).toBeEnabled();
  await expect(page.locator('#qr-status')).toContainText('11 bytes');
});
test('opening an undecodable image clears the previous scan result and actions', async ({ page }) => {
  await page.goto('/tools/utilities#qr-generate');
  await page.locator('#qr-input').fill('https://example.com/old');
  await expect(page.locator('#qr-png')).toBeEnabled();
  const download = await clickAndDownload(page, () => page.locator('#qr-png').click(), 'utilities-qr-freshness');

  await page.evaluate(() => { window.location.hash = 'qr-scan'; });
  await page.locator('#qr-scan-input').setInputFiles(download.path);
  await expect(page.locator('#qr-scan-output')).toHaveValue('https://example.com/old');
  await expect(page.locator('#qr-scan-open')).toBeEnabled();

  await page.locator('#qr-scan-input').setInputFiles({
    name: 'blank.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="white"/></svg>'),
  });
  await expect(page.locator('#qr-scan-output')).toHaveValue('');
  await expect(page.locator('#qr-scan-copy')).toBeDisabled();
  await expect(page.locator('#qr-scan-open')).toBeDisabled();
});
