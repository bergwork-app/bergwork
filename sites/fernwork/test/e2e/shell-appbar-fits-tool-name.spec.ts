import { test, expect } from '@playwright/test';

// The app-bar tool switcher always shows the whole category name ("Calculator", "Image"): between 768 and
// 1023 px the centred search pill used to squeeze it to "Calcu…".

for (const width of [320, 390, 768, 820, 900, 1024, 1280]) {
  test(`the tool switcher label fits at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    for (const url of ['/tools/calculator#calculate', '/tools/image-tools', '/tools/utilities#qr-generate']) {
      await page.goto(url);
      const label = page.locator('.fw-switcher-btn__label');
      await expect(label).toBeVisible();
      const clipped = await label.evaluate((el) => el.scrollWidth > el.clientWidth + 0.5);
      expect(clipped, `${url}: "${await label.textContent()}"`).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}
