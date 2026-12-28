import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Unit converter free-text input', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter#length');
  });

  test('converts compound imperial length and updates the structured converter', async ({ page }) => {
    const query = page.locator('#unit-query-length');
    await query.fill('5 ft 3 in in cm');
    await query.press('Enter');

    await expect(page.locator('#unit-query-result-length')).toHaveText('= 160.02 cm');
    await expect(page.locator('#from-unit-length')).toHaveValue('ft');
    await expect(page.locator('#from-value-length')).toHaveValue('5.25');
    await expect(page.locator('#to-unit-length')).toHaveValue('cm');
    await expect(page.locator('#to-value-length')).toHaveValue('160.02');
  });

  test('accepts safe calculations and German decimal commas', async ({ page }) => {
    const query = page.locator('#unit-query-length');
    await query.fill('(12 + 3) ft in m');
    await query.press('Enter');
    await expect(page.locator('#unit-query-result-length')).toHaveText('= 4.572 m');

    await query.fill('1,5 m to cm');
    await query.press('Enter');
    await expect(page.locator('#unit-query-result-length')).toHaveText('= 150 cm');

    await query.fill('globalThis.alert(1) ft in m');
    await query.press('Enter');
    await expect(page.locator('#unit-query-result-length')).toContainText('Check the number');
    await expect(page.locator('#unit-query-result-length')).toHaveAttribute('data-state', 'error');
  });
});
