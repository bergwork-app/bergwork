import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Crypto password generator', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Password Generator', exact: true }).click();
  });

  test('guarantees every selected character class', async ({ page }) => {
    await page.locator('#pw-length').evaluate((element: HTMLInputElement) => {
      element.value = '4';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.locator('#pw-count').fill('20');
    await page.locator('#pw-generate').click();
    const passwords = await page.locator('#pw-results .file-item .text-mono').allTextContents();
    expect(passwords).toHaveLength(20);
    for (const password of passwords) {
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/\d/);
      expect(password).toMatch(/[^A-Za-z0-9]/);
    }
  });

  test('generates a five-word passphrase with reported entropy', async ({ page }) => {
    await page.locator('#pw-mode-passphrase').click();
    await page.locator('#pw-generate').click();
    const passphrase = await page.locator('#pw-results .file-item .text-mono').textContent();
    expect(passphrase).toMatch(/^[a-z]+(?:-[a-z]+){4}$/);
    await expect(page.locator('#pw-results')).toContainText('60 bits');
  });

  test('Readable preset turns on Exclude ambiguous and never produces look-alike characters', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#pw-preset').selectOption('readable');
    await expect(page.locator('#pw-exclude-ambiguous')).toBeChecked();
    await expect(page.locator('#pw-symbols')).not.toBeChecked();
    await expect(page.locator('#pw-len-display')).toHaveText('16');
    await page.locator('#pw-count').fill('20');
    await page.locator('#pw-generate').click();
    const passwords = await page.locator('#pw-results .file-item .text-mono').allTextContents();
    expect(passwords).toHaveLength(20);
    for (const password of passwords) {
      expect(password).toHaveLength(16);
      expect(password).not.toMatch(/[0O1lI]/);
    }
    expect(errors).toEqual([]);
  });
});
