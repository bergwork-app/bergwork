import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Unit converter core', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
  });

  test('keeps large integer results editable and swaps the converted quantity', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', message => {
      if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text());
    });
    await page.goto('/tools/unit-converter#length');

    await page.locator('#from-unit-length').selectOption('km');
    await page.locator('#to-unit-length').selectOption('m');
    await page.locator('#from-value-length').fill('1');
    await expect(page.locator('#to-value-length')).toHaveValue('1000');

    await page.locator('#from-unit-length').selectOption('ft');
    await page.locator('#to-unit-length').selectOption('cm');
    await page.locator('#from-value-length').fill('5');
    await expect(page.locator('#to-value-length')).toHaveValue('152.4');
    await page.locator('#swap-btn-length').click();
    await expect(page.locator('#from-unit-length')).toHaveValue('cm');
    await expect(page.locator('#from-value-length')).toHaveValue('152.4');
    await expect(page.locator('#to-unit-length')).toHaveValue('ft');
    await expect(page.locator('#to-value-length')).toHaveValue('5');

    await page.locator('#to-value-length').fill('100');
    await expect(page.locator('#from-value-length')).toHaveValue('3048');
    expect(warnings).toEqual([]);
  });

  test('keeps category state isolated and preserves scalar values when selecting DMS', async ({ page }) => {
    await page.goto('/tools/unit-converter#length');
    await page.locator('#from-unit-length').selectOption('ft');
    await page.locator('#to-unit-length').selectOption('cm');
    await page.locator('#from-value-length').fill('5');

    await page.evaluate(() => { window.location.hash = '#area'; });
    await expect(page.locator('#from-value-area')).toBeVisible();
    await page.evaluate(() => { window.location.hash = '#length'; });
    await expect(page.locator('#from-value-length')).toBeVisible();
    await page.locator('#from-unit-length').selectOption('yd');
    await expect(page.locator('#from-value-length')).toHaveValue('1.666666667');
    await expect(page.locator('#to-value-length')).toHaveValue('152.4');

    await page.goto('/tools/unit-converter#angle');
    await page.locator('#from-unit-angle').selectOption('dms');
    await expect(page.locator('#from-value-angle')).toHaveValue(`1° 0' 0"`);
    await expect(page.locator('.converter-composite[data-side="from"] [data-part="deg"]')).toHaveValue('1');
    await expect(page.locator('#ref-tbody-angle tr').first().locator('td').nth(1)).toHaveText('1');
  });

  test('enforces physical domains and uses precise reference conversions', async ({ page }) => {
    await page.goto('/tools/unit-converter#temperature');
    await page.locator('#from-unit-temperature').selectOption('c');
    await page.locator('#to-unit-temperature').selectOption('k');
    await page.locator('#from-value-temperature').fill('-274');
    await expect(page.locator('#to-value-temperature')).toHaveValue('');
    await expect(page.locator('#converter-status-temperature')).toHaveText('Temperature cannot be below absolute zero.');

    await page.goto('/tools/unit-converter#fuel');
    await page.locator('#from-unit-fuel').selectOption('l100km');
    await page.locator('#to-unit-fuel').selectOption('mpg_us');
    await page.locator('#from-value-fuel').fill('0');
    await expect(page.locator('#to-value-fuel')).toHaveValue('∞');

    await page.goto('/tools/unit-converter#energy');
    await page.locator('#from-unit-energy').selectOption('ev');
    await page.locator('#to-unit-energy').selectOption('j');
    await page.locator('#from-value-energy').fill('1');
    await expect(page.locator('#to-value-energy')).toHaveValue('1.602176634e-19');
  });
});
