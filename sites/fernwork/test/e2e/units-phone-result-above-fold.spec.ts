import { expect, test, devices } from '@playwright/test';
import { resetAppState } from './util';

// Touch phones: each side of the converter had value, unit select, quick units AND a "Search units…" row, which pushed
// the result below the fold. The select opens the system picker with every unit, so the search rows are gone there.

const { defaultBrowserType: _engine, ...pixel7 } = devices['Pixel 7'];
test.use(pixel7);

test('the converted value is on screen without scrolling', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/unit-converter#length');
  await expect(page.locator('#from-unit-search-length')).toBeHidden();
  const result = (await page.locator('#to-value-length').boundingBox())!;
  expect(result.y + result.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.locator('#to-unit-length').selectOption('mi');
  await page.locator('#from-value-length').fill('1609.344');
  await expect(page.locator('#to-value-length')).toHaveValue('1');
});
