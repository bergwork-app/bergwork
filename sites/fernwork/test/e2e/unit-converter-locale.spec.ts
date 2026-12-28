import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.use({ locale: 'de-DE' });

test('keeps reference values consistent with editable results in a German locale', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/unit-converter#length');

  await page.locator('#from-unit-length').selectOption('m');
  await page.locator('#to-unit-length').selectOption('mm');
  await page.locator('#from-value-length').fill('1.5');

  await expect(page.locator('#to-value-length')).toHaveValue('1500');
  const millimetreRow = page.locator('#ref-tbody-length tr').filter({ hasText: 'Millimeter (mm)' });
  await expect(millimetreRow.locator('td').nth(1)).toHaveText('1500');
});
