import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — local ASCII generation', () => {
  test.beforeEach(async ({ page }) => resetAppState(page));

  test('generates every banner font without a runtime CDN', async ({ page }) => {
    const remoteDependencies: string[] = [];
    await page.route(/^https:\/\/(?:esm\.sh|cdn\.jsdelivr\.net)\//, route => {
      remoteDependencies.push(route.request().url());
      return route.abort();
    });
    await page.goto('/tools/text-tools#ascii-banner');
    await page.locator('#asc-text-input').fill('Offline');

    const fonts = await page.locator('#asc-text-font option').evaluateAll(options =>
      options.map(option => (option as HTMLOptionElement).value));
    for (const font of fonts) {
      await page.locator('#asc-text-font').selectOption(font);
      await expect(page.locator('#asc-text-output')).not.toHaveValue('', { timeout: 5_000 });
      await expect(page.locator('#asc-text-output')).not.toHaveValue(/^Error:/);
    }
    expect(remoteDependencies).toEqual([]);
  });

  test('Clear cannot be undone by a pending banner render', async ({ page }) => {
    await page.goto('/tools/text-tools#ascii-banner');
    await expect(page.locator('#asc-text-output')).not.toHaveValue('', { timeout: 10_000 });
    await page.locator('#asc-text-font').selectOption('Univers');
    await page.locator('#asc-text-clear').click();
    await expect(page.locator('#asc-text-input')).toHaveValue('');
    await expect(page.locator('#asc-text-output')).toHaveValue('');
    await page.waitForTimeout(1_000);
    await expect(page.locator('#asc-text-output')).toHaveValue('');
  });
});
