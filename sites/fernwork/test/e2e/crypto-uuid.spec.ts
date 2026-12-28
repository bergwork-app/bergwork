import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test('generates and validates an RFC 9562 UUID v7', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/crypto');
  await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'UUID Generator', exact: true }).click();
  await page.locator('#uuid-generate-v7').click();
  const uuid = await page.locator('#uuid-output').inputValue();
  expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  await page.locator('#uuid-validate').fill(uuid);
  await expect(page.locator('#uuid-validation')).toContainText('Valid UUID v7');
  await page.locator('#uuid-validate').fill('not-a-uuid');
  await expect(page.locator('#uuid-validation')).toContainText('canonical');
});
