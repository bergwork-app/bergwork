import { test, expect } from '@playwright/test';

test.describe('Utilities — URL cleaner', () => {
  test('works offline, removes trackers and renders hostile URL text safely', async ({ page }) => {
    await page.route('https://**', route => route.abort());
    await page.goto('/tools/utilities#url-cleaner');
    await page.evaluate(() => { (window as Window & { __urlXss?: number }).__urlXss = 0; });
    const hostile = 'https://example.com/\"><img src=x onerror="window.__urlXss=1">?utm_source=news&page=2#read';
    await page.locator('#url-clean-input').fill(hostile);
    await page.getByRole('button', { name: 'Clean URL' }).click();

    await expect(page.locator('#url-clean-output')).toHaveValue(/page=2#read$/);
    await expect(page.locator('#url-clean-summary')).toContainText('utm_source');
    expect(await page.locator('#url-clean-result img').count()).toBe(0);
    expect(await page.evaluate(() => (window as Window & { __urlXss?: number }).__urlXss)).toBe(0);
  });

  test('rejects unsafe schemes and redirects legacy hashes', async ({ page }) => {
    await page.goto('/tools/utilities#shorten');
    await expect(page).toHaveURL(/#url-cleaner$/);
    await page.locator('#url-clean-input').fill('javascript:alert(1)');
    await page.getByRole('button', { name: 'Clean URL' }).click();
    await expect(page.getByRole('alert')).toContainText('Only http:// and https://');

    await page.goto('/tools/utilities#url-shortener');
    await expect(page).toHaveURL(/#url-cleaner$/);
    await expect(page.locator('#tab-url-cleaner')).toBeVisible();
  });
});
