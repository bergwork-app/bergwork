import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('clearing recent conversions also cancels a conversion waiting to be recorded', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/unit-converter#length');
  await page.clock.install();
  await page.locator('#from-value-length').fill('123');
  await page.locator('#tab-length details').evaluate((details: HTMLDetailsElement) => { details.open = true; });
  await page.locator('#clear-unit-history-length').click();
  await page.clock.runFor(600);

  await expect(page.locator('#unit-recent-length')).toHaveText('No recent conversions yet.');
  await expect.poll(() => page.evaluate(() => (
    JSON.parse(localStorage.getItem('fernwork-unit-converter-v1') || '{}').recent
  ))).toEqual([]);
});
