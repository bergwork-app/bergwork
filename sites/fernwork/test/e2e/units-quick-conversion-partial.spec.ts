import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// "Quick conversion" used to reject anything without "in"/"to": a plain number showed a red "Use in or to" error and
// converted nothing. A bare number (or calculation) now uses the converter's current units, "5 ft" keeps the current
// target, and an unfinished query only shows a neutral hint until Enter.

test.describe('Unit converter quick conversion with parts left out', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter#length');
    await expect(page.locator('#from-unit-length')).toHaveValue('m');
    await expect(page.locator('#to-unit-length')).toHaveValue('ft');
  });

  test('a bare number converts with the current units', async ({ page }) => {
    const query = page.locator('#unit-query-length');
    await query.pressSequentially('1234.5');
    await expect(page.locator('#unit-query-result-length')).toHaveText('= 4050.19685 ft');
    await expect(page.locator('#unit-query-result-length')).toHaveAttribute('data-state', 'success');
    await expect(page.locator('#from-value-length')).toHaveValue('1234.5');
    await expect(page.locator('#to-value-length')).toHaveValue('4050.19685');
  });

  test('a value with a unit keeps the other side', async ({ page }) => {
    const query = page.locator('#unit-query-length');
    await query.fill('3 cm');
    await query.press('Enter');
    await expect(page.locator('#unit-query-result-length')).toHaveText('= 0.09842519685 ft');
    // The source unit is the current target: convert into the previous source unit instead of "5 ft = 5 ft".
    await query.fill('5 ft');
    await query.press('Enter');
    await expect(page.locator('#unit-query-result-length')).toHaveText('= 152.4 cm');
  });

  test('an unfinished query is a hint while typing, an error on Enter', async ({ page }) => {
    const query = page.locator('#unit-query-length');
    const result = page.locator('#unit-query-result-length');
    // Half-typed "5 ft": since f80d35225 (w13-fix-basics) an "f" is named as the temperature unit it is, still as a hint.
    await query.pressSequentially('5 f');
    await expect(result).toContainText('“f” is a temperature unit');
    await expect(result).not.toHaveAttribute('data-state', 'error');
    await query.press('Enter');
    await expect(result).toHaveAttribute('data-state', 'error');
  });
});
