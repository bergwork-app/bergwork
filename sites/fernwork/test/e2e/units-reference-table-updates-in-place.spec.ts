import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Every keystroke rebuilt the whole "1 Meter equals" table (200 nodes), dropping hover and keyboard focus on its copy
// buttons. Only the numbers change now.

test('typing updates the reference table without rebuilding it', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/unit-converter#length');
  const tbody = page.locator('#ref-tbody-length');
  await expect(tbody.locator('tr')).not.toHaveCount(0);
  await tbody.locator('.copy-result').nth(1).evaluate((el) => { (window as any).__row = el; });
  await tbody.locator('.copy-result').nth(1).focus();
  await page.locator('#from-value-length').fill('2');
  await expect(tbody.locator('tr').nth(1).locator('.uc-ref__value')).toHaveText('200');
  expect(await tbody.locator('.copy-result').nth(1).evaluate((el) => el === (window as any).__row)).toBe(true);
  await expect(tbody.locator('.copy-result').nth(1)).toHaveAttribute('data-value', '200 cm');
  // A new source unit marks the new target row; the rows stay.
  await page.locator('#to-unit-length').selectOption('cm');
  await expect(tbody.locator('tr.is-target .uc-ref__value')).toHaveText('200');
  expect(await tbody.locator('.copy-result').nth(1).evaluate((el) => el === (window as any).__row)).toBe(true);
});
