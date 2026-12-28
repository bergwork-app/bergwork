import { test, expect } from '@playwright/test';

test.describe('Utilities — navigation and state', () => {
  test('normalizes unknown hashes and moves focus after keyboard navigation', async ({ page }) => {
    await page.goto('/tools/utilities#not-a-tool');
    await expect(page).toHaveURL(/#qr-generate$/);
    await expect(page.getByRole('region', { name: 'QR Code Generator' })).toBeVisible();

    const timestampLink = page.locator('.fw-rail__leaf[data-leaf="timestamp"]');
    await timestampLink.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#timestamp$/);
    await expect(page.getByRole('region', { name: 'Timestamp Converter' })).toBeFocused();
    await expect(page).toHaveTitle(/Timestamp/);
  });

  test('persists inputs only after opt-in and never stores passwords', async ({ page }) => {
    await page.goto('/tools/utilities#url-cleaner');
    // The consent checkbox is static HTML; utility controls and their handlers
    // are installed only after the dynamically imported module initializes.
    await expect(page.locator('#url-clean-input')).toBeVisible();
    await page.locator('#util-remember').check();
    await page.locator('#url-clean-input').fill('https://example.com/?utm_source=test&page=2');

    await page.evaluate(() => { window.location.hash = 'qr-generate'; });
    await page.locator('#qr-type').selectOption('wifi');
    await page.locator('#qr-wifi-ssid').fill('Private network');
    await page.locator('#qr-wifi-password').fill('do-not-store-this');
    await expect.poll(() => page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('fernwork.utilities.state.v1') || '{}');
      return saved['qr-wifi-ssid'];
    })).toBe('Private network');
    await page.reload();

    await expect(page.locator('#util-remember')).toBeChecked();
    await expect(page.locator('#qr-type')).toHaveValue('wifi');
    await expect(page.locator('#qr-wifi-ssid')).toHaveValue('Private network');
    await expect(page.locator('#qr-wifi-password')).toHaveValue('');
    await page.evaluate(() => { window.location.hash = 'url-cleaner'; });
    await expect(page.locator('#url-clean-input')).toHaveValue('https://example.com/?utm_source=test&page=2');
  });

  test('does not persist without consent and labels every utility region', async ({ page }) => {
    await page.goto('/tools/utilities#url-cleaner');
    await expect(page.locator('#util-forget')).toBeHidden();
    await page.locator('#url-clean-input').fill('https://example.com/private');
    await page.reload();
    await expect(page.locator('#url-clean-input')).toHaveValue('');
    await expect(page.locator('.tab-content[role="region"]')).toHaveCount(5);
    expect(await page.locator('.tab-content[role="region"]').evaluateAll(nodes => nodes.every(node => Boolean(node.getAttribute('aria-label'))))).toBe(true);
  });
});
