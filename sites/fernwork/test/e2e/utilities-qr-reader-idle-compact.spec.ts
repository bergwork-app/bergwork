import { expect, test, devices } from '@playwright/test';
import { resetAppState } from './util';

// The idle QR Code Reader showed a disabled "Stop camera" control and a black 4:3 "video" box with a hint that
// repeated the buttons. Stop now appears only while the camera runs, the idle area is a light drop area on wide
// screens and is left out on phones, where the decoded content moves up under the buttons.

const { defaultBrowserType: _engine, ...pixel7 } = devices['Pixel 7'];

test('desktop: no idle Stop camera, a light drop area', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/utilities#qr-scan');
  await expect(page.locator('#qr-scan-stop')).toBeHidden();
  const area = page.locator('#qr-scan-area');
  await expect(area).toBeVisible();
  expect(await area.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgb(0, 0, 0)');
});

test.describe('phone', () => {
  test.use(pixel7);
  test('the decoded-content pane sits right under the buttons', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/utilities#qr-scan');
    await expect(page.locator('#qr-scan-area')).toBeHidden();
    const buttons = (await page.locator('#qr-scan-file').boundingBox())!;
    const output = (await page.locator('#qr-scan-output').boundingBox())!;
    expect(output.y - (buttons.y + buttons.height)).toBeLessThan(80);
  });
});
