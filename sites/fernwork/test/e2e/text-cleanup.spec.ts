import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — cleanup', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/text-tools#cleanup');
  });

  test('deep-links to find/replace and reports invalid regex', async ({ page }) => {
    await expect(page).toHaveTitle(/Text Cleanup/);
    const cleanup = page.locator('#tab-cleanup');
    await cleanup.getByLabel('Input Text').fill('Cat cat scatter');
    await cleanup.getByLabel('Find').fill('cat');
    await cleanup.getByLabel('Replace with').fill('dog');
    await cleanup.getByRole('button', { name: 'Run' }).click();
    await expect(cleanup.getByLabel('Output')).toHaveValue('dog dog sdogter');

    await cleanup.getByLabel('Regular expression').check();
    await cleanup.getByLabel('Find').fill('[');
    await cleanup.getByRole('button', { name: 'Run' }).click();
    await expect(page.locator('#cleanup-error')).toBeVisible();
  });

  test('sorts, deduplicates, cleans, and numbers lines', async ({ page }) => {
    const cleanup = page.locator('#tab-cleanup');
    const input = cleanup.getByLabel('Input Text');
    const output = cleanup.getByLabel('Output');
    await input.fill('item10\nitem2\nitem1');
    await cleanup.getByLabel('Action').selectOption('sort');
    await cleanup.getByRole('button', { name: 'Run' }).click();
    await expect(output).toHaveValue('item1\nitem2\nitem10');

    await input.fill(' Alpha \nalpha\nBeta');
    await cleanup.getByLabel('Action').selectOption('dedupe');
    await cleanup.getByRole('button', { name: 'Run' }).click();
    await expect(output).toHaveValue('Alpha\nBeta');

    await input.fill('  one   two\n\n three ');
    await cleanup.getByLabel('Action').selectOption('whitespace');
    await cleanup.getByLabel('Remove empty lines').check();
    await cleanup.getByRole('button', { name: 'Run' }).click();
    await expect(output).toHaveValue('one two\nthree');

    await input.fill('a\nb');
    await cleanup.getByLabel('Action').selectOption('number');
    await cleanup.getByLabel('Start number').fill('9');
    await cleanup.getByLabel('Separator').fill(': ');
    await cleanup.getByRole('button', { name: 'Run' }).click();
    await expect(output).toHaveValue('09: a\n10: b');
  });
});
