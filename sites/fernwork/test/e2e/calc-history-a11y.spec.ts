import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/tools/calculator#calculate');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await page.reload();
  await expect(page.locator('#calc-status')).toHaveText('Ready');
});

test('copies results and manages individual and complete history', async ({ page }) => {
  for (const expression of ['2+3', '6*7']) {
    await page.locator('#calc-query').fill(expression);
    await page.locator('#calc-evaluate').click();
  }
  await expect(page.locator('.calc-history-item')).toHaveCount(2);

  await page.getByRole('button', { name: 'Copy result' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('42');

  await page.getByRole('button', { name: 'Delete 2+3 from history' }).click();
  await expect(page.locator('.calc-history-item')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.calc-history-item')).toHaveCount(1);

  await page.getByRole('button', { name: 'Clear history' }).click();
  await expect(page.locator('.calc-history-empty')).toHaveText('No calculations yet.');
  await expect(page.getByRole('button', { name: 'Clear history' })).toBeDisabled();
});

test('announces results and presents friendly errors', async ({ page }) => {
  await expect(page.locator('#calc-results')).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('#calc-status')).toHaveAttribute('role', 'status');
  await page.locator('#calc-query').fill('unknownThing(2)');
  await page.locator('#calc-evaluate').click();
  await expect(page.locator('#calc-results')).toContainText('Unknown name “unknownThing”');
  await expect(page.locator('#calc-query')).toHaveAttribute('aria-invalid', 'true');
});
