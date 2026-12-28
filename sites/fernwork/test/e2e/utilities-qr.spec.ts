import { test, expect } from '@playwright/test';
import { clickAndDownload } from './util';

test.describe('Utilities — QR core', () => {
  test('generates and reads exact Unicode content without network access', async ({ page, baseURL }) => {
    const externalScripts: string[] = [];
    const origin = new URL(baseURL!).origin;
    page.on('request', request => {
      if (!request.url().startsWith(`${origin}/`) && request.resourceType() === 'script') {
        externalScripts.push(request.url());
      }
    });
    await page.route('https://**', route => route.abort());
    await page.goto('/tools/utilities#qr-generate');
    const content = '  Grüß Gott 👩🏽‍💻\nhttps://例え.テスト/?q=✓  ';
    await page.locator('#qr-input').fill(content);
    // Fernwork One: size, error correction and colours live behind "More options".
    await page.getByRole('button', { name: 'More options' }).click();
    await page.locator('#qr-size').fill('512');
    await page.locator('#qr-ec').selectOption('H');
    await expect(page.locator('#qr-status')).toContainText('512 × 512 px');
    await expect(page.locator('#qr-status')).toContainText('4-module quiet zone');

    const download = await clickAndDownload(page, () => page.locator('#qr-png').click(), 'utilities-qr');
    expect(download.bytes.readUInt32BE(16)).toBe(512);
    expect(download.bytes.readUInt32BE(20)).toBe(512);

    await page.evaluate(() => { window.location.hash = 'qr-scan'; });
    await page.locator('#qr-scan-input').setInputFiles(download.path);
    await expect(page.locator('#qr-scan-output')).toHaveValue(content);
    expect(externalScripts).toEqual([]);
  });

  test('clears stale output on capacity errors and warns for low contrast', async ({ page }) => {
    await page.goto('/tools/utilities#qr-generate');
    await page.getByRole('button', { name: 'More options' }).click();
    await page.locator('#qr-dark').fill('#eeeeee');
    await expect(page.locator('#qr-status')).toContainText('low color contrast');

    await page.locator('#qr-input').fill('A'.repeat(5000));
    await expect(page.locator('#qr-status')).toContainText('Cannot generate QR code');
    await expect(page.locator('#qr-png')).toBeDisabled();
    expect(await page.locator('#qr-canvas').evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height])).toEqual([1, 1]);
  });
});
