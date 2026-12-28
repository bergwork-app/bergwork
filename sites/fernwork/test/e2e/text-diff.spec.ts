import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — diff', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/text-tools#diff');
  });

  test('renders side-by-side inline changes and can switch to unified view', async ({ page }) => {
    await page.getByLabel('Original Text').fill('alpha beta\nkeep');
    await page.getByLabel('Modified Text').fill('alpha BETA\nkeep');
    await page.getByRole('button', { name: 'Compare' }).click();
    await expect(page.locator('#diff-summary')).toHaveText('1 changed · 0 added · 0 removed');
    await expect(page.locator('#diff-output thead')).toContainText('Original');
    await expect(page.locator('#diff-output mark')).toHaveCount(2);
    await page.getByLabel('View').selectOption('unified');
    await expect(page.locator('#diff-output [data-diff-type="remove"]')).toBeVisible();
    await expect(page.locator('#diff-output [data-diff-type="add"]')).toBeVisible();
  });

  test('ignores CRLF, whitespace, and case when requested', async ({ page }) => {
    await page.getByLabel('Original Text').fill('Alpha\r\nspace here');
    await page.getByLabel('Modified Text').fill('alpha\nspace  here');
    // Fernwork One: the comparison options live behind "More options".
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByLabel('Ignore whitespace').check();
    await page.getByLabel('Ignore case').check();
    await page.getByRole('button', { name: 'Compare' }).click();
    await expect(page.locator('#diff-summary')).toHaveText('0 changed · 0 added · 0 removed');
  });

  test('collapses unchanged context around a distant edit', async ({ page }) => {
    const left = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
    const right = left.replace('line 15', 'changed');
    await page.getByLabel('Original Text').fill(left);
    await page.getByLabel('Modified Text').fill(right);
    await page.getByRole('button', { name: 'Compare' }).click();
    await expect(page.locator('#diff-output [data-collapsed-count]')).toHaveCount(2);
  });
});
