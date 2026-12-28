import { test, expect } from '@playwright/test';

// Picking another sub-tool of the same page from the All-tools sheet (phone), the switcher popover or the command
// bar shows that tool from the top — like the old mobile menu did — instead of leaving the reader mid-page.

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('All-tools sheet → same-page sub-tool starts at the top', async ({ page }) => {
    await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    // A long page (the phone JSON Formatter is now shorter than two screens).
    await page.goto('/tools/utilities#color');
    // The tool builds its page after load; scroll once it is long enough (a scroll on the short page is lost).
    await expect.poll(() => page.evaluate(() => { window.scrollTo(0, 500); return scrollY; })).toBeGreaterThan(300);
    await page.locator('#fw-switcher').tap();
    const sheet = page.getByRole('dialog', { name: 'All tools' });
    await sheet.locator('.fw-tslist__leaf', { hasText: 'URL Cleaner' }).tap();
    await expect(page).toHaveURL(/#url-cleaner$/);
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(page.locator('#fw-page-title')).toHaveText('URL Cleaner');
  });
});

test('desktop: command bar → same-page sub-tool starts at the top', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 300 });
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/text-tools#json');
  // 300 px tall: the Regex panel keeps a 200 px offset, so the test cannot pass by clamping.
  await expect.poll(() => page.evaluate(() => { window.scrollTo(0, 200); return scrollY; })).toBe(200);
  await page.keyboard.press('Control+k');
  const bar = page.getByRole('dialog', { name: 'Search tools' });
  await bar.locator('input').fill('regex tester');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#regex$/);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});
