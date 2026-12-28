import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('a delayed evaluation cannot attach an old result to a newer expression', async ({ page }) => {
  await resetAppState(page);
  let releaseMath!: () => void;
  const mathGate = new Promise<void>((resolve) => { releaseMath = resolve; });
  await page.route('**/mathjs-15.2.0.js', async (route) => {
    await mathGate;
    await route.continue();
  });

  await page.goto('/tools/calculator#calculate', { waitUntil: 'domcontentloaded' });
  const query = page.locator('#calc-query');
  await expect(query).toBeVisible();
  await query.fill('2+3');
  await page.locator('#calc-evaluate').click();
  await query.fill('9+1');
  releaseMath();

  await expect(page.locator('#calc-status')).toHaveText('Ready');
  await expect(query).toHaveValue('9+1');
  // Only the new expression's own value (its live preview) may show, never the delayed "5".
  await expect(page.locator('#calc-results')).toHaveText('= 10');
  await expect(page.locator('#calc-mobile-result')).toHaveText('= 10');
});
