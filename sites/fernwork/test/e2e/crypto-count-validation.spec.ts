import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Security Tools — generation counts', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
  });

  test('rejects invalid password counts instead of silently generating no results', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Password Generator', exact: true }).click();
    await page.locator('#pw-count').fill('-2');
    await page.locator('#pw-generate').click();
    await expect(page.locator('.toast').last()).toContainText('between 1 and 20');
    await expect(page.locator('#pw-results')).toContainText('Click Generate');
  });

  test('rejects invalid UUID counts instead of reporting that zero UUIDs were generated', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'UUID Generator', exact: true }).click();
    await page.locator('#uuid-count').fill('-2');
    await page.locator('#uuid-generate-v4').click();
    await expect(page.locator('.toast').last()).toContainText('between 1 and 1,000');
    await expect(page.locator('#uuid-output')).toHaveValue('');
  });
});
