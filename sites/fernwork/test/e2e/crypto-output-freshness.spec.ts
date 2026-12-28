import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Security Tools — output freshness', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
  });

  test('clears codec destinations before edits and failed conversions', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Encode / Decode', exact: true }).click();
    // Fernwork One: one codec at a time — pick it first.
    await page.getByRole('button', { name: 'Hex', exact: true }).click();
    const plain = page.locator('#enc-hex-plain');
    const encoded = page.locator('#enc-hex-encoded');
    await plain.fill('A');
    await page.locator('#enc-hex-enc').click();
    await expect(encoded).toHaveValue('41');
    await plain.fill('B');
    await expect(encoded).toHaveValue('');

    await encoded.fill('41');
    await page.locator('#enc-hex-dec').click();
    await expect(plain).toHaveValue('A');
    await encoded.fill('zz');
    await expect(plain).toHaveValue('');
    await page.locator('#enc-hex-dec').click();
    await expect(plain).toHaveValue('');
  });

  test('invalidates HMAC and KDF results when inputs change during or after a run', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'HMAC / KDF', exact: true }).click();
    await page.locator('#hmac-message').fill('first');
    await page.locator('#hmac-key').fill('secret');
    await page.locator('#hmac-run').click();
    await expect(page.locator('#hmac-output')).not.toHaveValue('');
    await page.locator('#hmac-message').fill('second');
    await expect(page.locator('#hmac-output')).toHaveValue('');

    // Fernwork One: HMAC, PBKDF2 and HKDF are one method at a time.
    await page.getByRole('button', { name: 'PBKDF2', exact: true }).click();
    await page.locator('#pbkdf2-password').fill('old password');
    await page.locator('#pbkdf2-salt').fill('salt');
    await page.locator('#pbkdf2-iterations').fill('600000');
    await page.locator('#pbkdf2-run').click();
    await page.locator('#pbkdf2-password').fill('new password');
    await expect(page.locator('#pbkdf2-run')).toBeEnabled({ timeout: 15_000 });
    await expect(page.locator('#pbkdf2-output')).toHaveValue('');
  });

  test('invalidates encryption and decryption results when their inputs change', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Text Encryption', exact: true }).click();
    const password = 'correct horse battery staple';
    await page.locator('#encrypt-plain').fill('first');
    await page.locator('#encrypt-password').fill(password);
    await page.locator('#encrypt-confirm').fill(password);
    await page.locator('#encrypt-run').click();
    await expect(page.locator('#encrypt-output')).toHaveValue(/^FWENC1\./, { timeout: 15_000 });
    await page.locator('#encrypt-plain').fill('second');
    await expect(page.locator('#encrypt-output')).toHaveValue('');
    await expect(page.locator('#decrypt-input')).toHaveValue('');

    await page.locator('#encrypt-plain').fill('payload');
    await page.locator('#encrypt-run').click();
    await expect(page.locator('#decrypt-input')).toHaveValue(/^FWENC1\./, { timeout: 15_000 });
    await page.locator('#decrypt-password').fill(password);
    await page.locator('#decrypt-run').click();
    await expect(page.locator('#decrypt-output')).toHaveValue('payload', { timeout: 15_000 });
    await page.locator('#decrypt-password').fill('different');
    await expect(page.locator('#decrypt-output')).toHaveValue('');
  });

  test('generated passwords always match the generator settings', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Password Generator', exact: true }).click();
    // A password is ready on arrival, and every settings change shows a fresh one that matches it.
    await expect(page.locator('#pw-results .file-item .text-mono')).toHaveText(/^.{20}$/);
    await page.locator('#pw-mode-passphrase').click();
    await expect(page.locator('#pw-results .file-item .text-mono')).toHaveText(/^[a-z]+(?:-[a-z]+){4}$/);
    await page.locator('#pw-mode-password').click();
    await page.locator('#pw-length').evaluate((element: HTMLInputElement) => {
      element.value = '8';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#pw-results .file-item .text-mono')).toHaveText(/^.{8}$/);
    await page.locator('#pw-count').fill('3');
    await expect(page.locator('#pw-results .file-item')).toHaveCount(3);
    await page.locator('#pw-count').fill('');
    await expect(page.locator('#pw-results')).toContainText('between 1 and 20');
    for (const id of ['pw-upper', 'pw-lower', 'pw-digits', 'pw-symbols']) await page.locator(`label:has(#${id})`).click();
    await page.locator('#pw-count').fill('1');
    await expect(page.locator('#pw-results .file-item')).toHaveCount(0);
  });
});
