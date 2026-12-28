import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('editing a quick conversion immediately invalidates its previous answer', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/unit-converter#length');
  const query = page.locator('#unit-query-length');
  const result = page.locator('#unit-query-result-length');

  await query.fill('1 m to cm');
  await expect(result).toHaveText('= 100 cm');

  await page.clock.install();
  await page.clock.pauseAt(Date.now());
  await query.fill('2 m to cm');
  await expect(result).toHaveText('Converting…');
  await page.clock.runFor(200);
  await expect(result).toHaveText('= 200 cm');
});
