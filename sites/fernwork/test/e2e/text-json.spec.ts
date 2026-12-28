import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — JSON', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/text-tools#json');
  });

  test('formats unsafe integers without changing their value', async ({ page }) => {
    await page.locator('#tab-json').getByLabel('Input', { exact: true }).fill('{"big":9007199254740993,"emoji":"👩‍💻"}');
    await page.getByRole('button', { name: 'Format (Pretty)' }).click();
    await expect(page.locator('#json-output')).toHaveValue(/9007199254740993/);
  });

  test('offers indentation, key sorting, and precise syntax errors', async ({ page }) => {
    await page.locator('#tab-json').getByLabel('Input', { exact: true }).fill('{"z":1,"a":2}');
    await page.getByLabel('Sort keys').check();
    await page.getByLabel('Indent').selectOption('4');
    await page.getByRole('button', { name: 'Format (Pretty)' }).click();
    await expect(page.locator('#json-output')).toHaveValue('{\n    "a": 2,\n    "z": 1\n}');

    await page.locator('#tab-json').getByLabel('Input', { exact: true }).fill('{\n  "ok": true,\n  "bad": }');
    await page.getByRole('button', { name: 'Validate' }).click();
    await expect(page.locator('#json-error')).toContainText('line 3, column 10');
  });
});
