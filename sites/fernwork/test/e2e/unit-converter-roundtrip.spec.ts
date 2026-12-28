import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Unit converter output round trips', () => {
  test.use({ locale: 'de-DE', permissions: ['clipboard-read', 'clipboard-write'] });

  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
  });

  test('accepts the value and unit produced by Copy result', async ({ page }) => {
    await page.goto('/tools/unit-converter#length');
    await page.locator('#from-value-length').fill('1,5');
    await expect(page.locator('#to-value-length')).toHaveValue('4.921259843');
    await page.locator('#copy-result-length').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe('4.921259843 ft');

    await page.locator('#swap-btn-length').click();
    await page.locator('#from-value-length').fill(copied);
    await expect(page.locator('#converter-status-length')).toHaveText('');
    await expect(page.locator('#to-value-length')).toHaveValue('1.5');
  });

  test('keeps zero fuel consumption valid when swapping an infinite economy result', async ({ page }) => {
    await page.goto('/tools/unit-converter#fuel');
    await page.locator('#from-value-fuel').fill('0');
    await expect(page.locator('#to-value-fuel')).toHaveValue('∞');

    await page.locator('#swap-btn-fuel').click();
    await expect(page.locator('#from-value-fuel')).toHaveValue('∞');
    await expect(page.locator('#to-value-fuel')).toHaveValue('0');
    await expect(page.locator('#converter-status-fuel')).toHaveText('');
  });
});
