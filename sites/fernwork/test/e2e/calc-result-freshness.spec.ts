import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});
// With the live preview, an edited expression shows its own value (greyed preview) instead of the old result.
test('editing an expression replaces results and validation that belong to the old expression', async ({ page }) => {
  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');
  const query = page.locator('#calc-query');

  await query.fill('2+3');
  await query.press('Enter');
  await expect(page.locator('#calc-results .calc-result-value')).toHaveText('5');

  await query.fill('9+1');
  await expect(page.locator('#calc-results')).toHaveText('= 10');
  await expect(page.locator('#calc-results .calc-result-row--preview:not(.is-stale)')).toHaveCount(1);
  await expect(query).toHaveAttribute('aria-invalid', 'false');

  await query.fill('1+');
  await query.press('Enter');
  await expect(query).toHaveAttribute('aria-invalid', 'true');
  await query.fill('1+2');
  await expect(page.locator('#calc-results')).toHaveText('= 3');
  await expect(query).toHaveAttribute('aria-invalid', 'false');
});
