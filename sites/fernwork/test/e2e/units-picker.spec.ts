import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Unit converter pickers', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
  });

  test('starts with useful defaults and resolves names, symbols and aliases', async ({ page }) => {
    await page.goto('/tools/unit-converter#length');
    await expect(page.locator('#from-unit-length')).toHaveValue('m');
    await expect(page.locator('#to-unit-length')).toHaveValue('ft');
    await expect(page.locator('#to-value-length')).toHaveValue('3.280839895');

    await page.getByRole('combobox', { name: 'From unit', exact: true }).fill('feet');
    await page.getByRole('combobox', { name: 'From unit', exact: true }).press('Enter');
    await expect(page.locator('#from-unit-length')).toHaveValue('ft');
    await expect(page.getByRole('combobox', { name: 'From unit', exact: true })).toHaveValue('');

    await page.getByRole('combobox', { name: 'To unit', exact: true }).fill('cm');
    await page.getByRole('combobox', { name: 'To unit', exact: true }).press('Enter');
    await page.locator('#from-value-length').fill('5');
    await expect(page.locator('#to-value-length')).toHaveValue('152.4');
  });

  test('offers tap-sized quick units on a phone viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tools/unit-converter#length');

    const fromQuick = page.locator('.unit-quick-picks[data-side="from"]');
    await expect(fromQuick).toBeVisible();
    await expect(fromQuick.getByRole('button')).toHaveCount(4);
    await fromQuick.getByRole('button', { name: 'ft', exact: true }).click();
    await expect(page.locator('#from-unit-length')).toHaveValue('ft');
    await expect(fromQuick.getByRole('button', { name: 'ft', exact: true })).toHaveAttribute('aria-pressed', 'true');

    const box = await fromQuick.getByRole('button', { name: 'ft', exact: true }).boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    const swap = await page.locator('#swap-btn-length').boundingBox();
    expect(swap?.width).toBeGreaterThanOrEqual(44);
    expect(swap?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});
