import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — Unicode', () => {
  test.beforeEach(async ({ page }) => resetAppState(page));

  test('counts emoji and combining sequences as user-perceived characters', async ({ page }) => {
    await page.goto('/tools/text-tools#wordcount');
    await page.locator('#tab-wordcount').getByLabel('Text').fill('Hi 👩‍💻 é שלום 中文。');
    await expect(page.locator('#wc-chars')).toHaveText('15');
    await expect(page.locator('#wc-chars-ns')).toHaveText('11');
    await expect(page.locator('#wc-words')).toHaveText('4');
  });

  test('creates clean developer identifiers from Unicode text', async ({ page }) => {
    await page.goto('/tools/text-tools#case');
    await page.locator('#tab-case').getByLabel('Input Text').fill('déjàVu ÜBER-café HTTPServer Hello, world! Straße');
    await page.getByRole('button', { name: 'snake_case' }).click();
    await expect(page.locator('#case-output')).toHaveValue('déjà_vu_über_café_http_server_hello_world_straße');
  });
});
