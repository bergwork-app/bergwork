import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('editing an invalid graph immediately clears validation for the old expression', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#graph');
  await expect(page.locator('#graph-board svg')).toBeVisible({ timeout: 15_000 });
  const expression = page.locator('#graph-functions input').first();
  const error = page.locator('[data-graph-error]').first();

  await expression.fill('1+');
  await page.locator('#graph-plot').click();
  await expect(error).toBeVisible();

  await page.clock.install();
  await expression.fill('x^2');
  await expect(error).toBeHidden();
  await expect(page.locator('#graph-status')).toHaveText('Updating graph…');
});
