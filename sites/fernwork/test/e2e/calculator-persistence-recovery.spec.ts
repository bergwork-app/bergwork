import { expect, test } from '@playwright/test';

test('calculator and grapher recover from malformed saved history and graphs', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fernwork_calculator_history', '"not an array"');
    localStorage.setItem('fernwork_calculator_graphs', '[null]');
  });

  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');
  await expect(page.locator('#calc-history')).toHaveText('No calculations yet.');
  await page.locator('#calc-query').fill('2+2');
  await page.locator('#calc-evaluate').click();
  await expect(page.locator('#calc-results .calc-result-value')).toHaveText('4');

  await page.evaluate(() => { window.location.hash = 'graph'; });
  await expect(page.locator('#graph-board svg')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#graph-functions input').first()).toHaveValue('sin(x)');
});
