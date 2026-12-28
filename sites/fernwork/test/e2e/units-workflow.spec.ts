import { expect, test } from '@playwright/test';

test.describe('Unit converter workflow', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tools/unit-converter#length');
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
  });

  test('hydrates a share URL and persists the category state without it', async ({ page }) => {
    await page.goto('/tools/unit-converter?from=ft&to=cm&v=5#length');
    await expect(page.locator('#from-unit-length')).toHaveValue('ft');
    await expect(page.locator('#to-unit-length')).toHaveValue('cm');
    await expect(page.locator('#from-value-length')).toHaveValue('5');
    await expect(page.locator('#to-value-length')).toHaveValue('152.4');

    await page.evaluate(() => history.replaceState(null, '', '/tools/unit-converter#length'));
    await page.reload();
    await expect(page.locator('#from-unit-length')).toHaveValue('ft');
    await expect(page.locator('#to-unit-length')).toHaveValue('cm');
    await expect(page.locator('#from-value-length')).toHaveValue('5');
    await expect(page).toHaveURL(/\?from=ft&to=cm&v=5#length$/);
  });

  test('copies the main result and exposes the formula with associated labels', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/tools/unit-converter#length');
    await page.locator('#from-unit-length').selectOption('ft');
    await page.locator('#to-unit-length').selectOption('cm');
    await page.locator('#from-value-length').fill('5');

    await expect(page.locator('#conversion-formula-length')).toHaveText('cm = ft × 30.48');
    await page.locator('#copy-result-length').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('152.4 cm');
    await expect(page.locator('#from-value-length')).toHaveAccessibleName('From value');
    await expect(page.locator('#to-value-length')).toHaveAccessibleName('To value');
    await expect(page.locator('#from-unit-search-length')).toHaveAccessibleName('From unit');
    await expect(page.locator('#to-unit-search-length')).toHaveAccessibleName('To unit');
  });

  test('saves favorite pairs and restores recent conversions', async ({ page }) => {
    await page.goto('/tools/unit-converter#length');
    await page.locator('#from-unit-length').selectOption('ft');
    await page.locator('#to-unit-length').selectOption('cm');
    await page.locator('#from-value-length').fill('5');
    await page.locator('#favorite-pair-length').click();
    await expect(page.locator('#favorite-pair-length')).toHaveAttribute('aria-pressed', 'true');

    await expect.poll(() => page.locator('#unit-recent-length button').count()).toBeGreaterThan(0);
    await page.locator('.unit-saved-menu summary').click();
    await expect(page.locator('#unit-favorites-length')).toContainText('ft → cm');
    await expect(page.locator('#unit-recent-length')).toContainText('5 ft → cm = 152.4');

    await page.reload();
    await expect(page.locator('#favorite-pair-length')).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.unit-saved-menu summary').click();
    await expect(page.locator('#unit-recent-length')).toContainText('5 ft → cm = 152.4');
    const menu = await page.locator('.unit-saved-content').boundingBox();
    expect(menu?.x).toBeGreaterThanOrEqual(0);
    expect((menu?.x || 0) + (menu?.width || 0)).toBeLessThanOrEqual(390);
  });
});
