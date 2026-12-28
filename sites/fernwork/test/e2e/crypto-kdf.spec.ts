import { test, expect } from '@playwright/test';
import { createHmac, pbkdf2Sync } from 'node:crypto';
import { resetAppState } from './util';

test.describe('Crypto HMAC and KDF', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'HMAC / KDF', exact: true }).click();
  });

  test('computes HMAC-SHA-512 with UTF-8 input', async ({ page }) => {
    await page.locator('#hmac-message').fill('Fernwork 🔐');
    await page.locator('#hmac-key').fill('secret-key');
    await page.locator('#hmac-hash').selectOption('SHA-512');
    await page.locator('#hmac-run').click();
    const expected = createHmac('sha512', 'secret-key').update('Fernwork 🔐').digest('hex');
    await expect(page.locator('#hmac-output')).toHaveValue(expected);
  });

  test('derives PBKDF2 using explicit parameters', async ({ page }) => {
    // Fernwork One: HMAC, PBKDF2 and HKDF are one method at a time.
    await page.getByRole('button', { name: 'PBKDF2', exact: true }).click();
    await page.locator('#pbkdf2-password').fill('password');
    await page.locator('#pbkdf2-salt').fill('salt');
    await page.locator('#pbkdf2-iterations').fill('1000');
    await page.locator('#pbkdf2-run').click();
    const expected = pbkdf2Sync('password', 'salt', 1000, 32, 'sha256').toString('hex');
    await expect(page.locator('#pbkdf2-output')).toHaveValue(expected);
  });
});
