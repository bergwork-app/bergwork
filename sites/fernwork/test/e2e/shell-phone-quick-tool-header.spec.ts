import { test, expect, devices } from '@playwright/test';

// Phones: on quick-tool pages (Units, Text, Security, Utilities, Calculator…) the header is just the sub-tool chips.
// The current chip names the sub-tool and the app bar names the category, so the title row and the one-line
// description gave 72 px of a 839 px screen to repeated chrome. The current chip is always scrolled into view, also
// after the sub-tool changes through the switcher sheet or back/forward.

const { defaultBrowserType: _engine, ...pixel7 } = devices['Pixel 7'];
const init = () => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); };

test.describe('phone', () => {
  test.use(pixel7);

  for (const url of ['/tools/text-tools#json', '/tools/unit-converter#length', '/tools/crypto#hash', '/tools/utilities#timestamp']) {
    test(`${url}: the tool starts right below the chips row`, async ({ page }) => {
      await page.addInitScript(init);
      await page.goto(url);
      const header = page.locator('.fw-page-header-host');
      await expect(header.locator('.fw-subchips')).toBeVisible();
      await expect(header.locator('.fw-lede')).toBeHidden();
      // The title stays in the accessibility tree (visually hidden), so the page still has its sub-tool heading.
      await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(/./);
      const box = (await header.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(52);
      const tab = (await page.locator('.tab-content:visible').first().boundingBox())!;
      expect(tab.y).toBeLessThanOrEqual(140);
    });
  }

  test('the current chip scrolls into view when the sub-tool changes', async ({ page }) => {
    await page.addInitScript(init);
    await page.goto('/tools/text-tools#json');
    const inView = async () => page.evaluate(() => {
      const row = document.querySelector('.fw-page-header-host .fw-subchips')!;
      const chip = row.querySelector('.fw-chip[aria-current]')!.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return chip.left >= box.left - 1 && chip.right <= box.right + 1;
    });
    expect(await inView()).toBe(true);
    // Last sub-tool, reached through the switcher sheet (a plain hash change, as from the sheet's links).
    await page.locator('#fw-switcher').tap();
    await page.getByRole('dialog', { name: 'All tools' }).getByRole('link', { name: 'Image to ASCII' }).tap();
    await expect(page.locator('.fw-subchips .fw-chip[aria-current]')).toHaveText('Image to ASCII');
    await expect.poll(inView).toBe(true);
    await page.goBack();
    await expect(page.locator('.fw-subchips .fw-chip[aria-current]')).toHaveText('JSON Formatter');
    await expect.poll(inView).toBe(true);
  });

  test('Viewers keep their title (no chips row on workbench pages)', async ({ page }) => {
    await page.addInitScript(init);
    await page.goto('/tools/viewers#dxf');
    await expect(page.locator('#fw-page-title')).toBeVisible();
  });
});

test('desktop keeps title and description', async ({ page }) => {
  await page.addInitScript(init);
  await page.goto('/tools/text-tools#json');
  await expect(page.locator('#fw-page-title')).toBeVisible();
  await expect(page.locator('.fw-page-header-host .fw-lede')).toBeVisible();
});
