import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Crypto hardening', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
  });

  test('rejects malformed hex and binary instead of emitting corrupt text', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Encode / Decode', exact: true }).click();
    // Fernwork One: one codec at a time — pick it first.
    await page.getByRole('button', { name: 'Hex', exact: true }).click();
    await page.locator('#enc-hex-encoded').fill('gg 0g ff');
    await page.locator('#enc-hex-dec').click();
    await expect(page.locator('.toast').last()).toContainText('complete byte pairs');
    await expect(page.locator('#enc-hex-plain')).toHaveValue('');

    // Fernwork One: one codec at a time — pick it first.
    await page.getByRole('button', { name: 'Binary', exact: true }).click();
    await page.locator('#enc-binary-encoded').fill('2 111111112 01000001');
    await page.locator('#enc-binary-dec').click();
    await expect(page.locator('.toast').last()).toContainText('8-bit groups');
    await expect(page.locator('#enc-binary-plain')).toHaveValue('');
  });

  test('decodes UTF-8 JWT claims without calling an unverified token valid', async ({ page }) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'none' })}.${part({ name: 'Jörg 🔐', exp: 4102444800 })}.`;
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'JWT Decoder', exact: true }).click();
    await page.locator('#jwt-input').fill(token);
    await page.locator('#jwt-decode-btn').click();
    await expect(page.locator('#jwt-payload')).toContainText('Jörg 🔐');
    await expect(page.locator('#jwt-security')).toContainText('Unsecured JWT');
    await expect(page.locator('#jwt-expiry')).toContainText('Not expired');
    await expect(page.locator('#jwt-expiry')).not.toContainText(/^\s*Valid/);
  });

  test('file dropzone is keyboard accessible and legacy hashes are labelled', async ({ page }) => {
    await page.locator('#hash-mode-file').click();
    await expect(page.locator('#hash-dropzone')).toHaveAttribute('role', 'button');
    await expect(page.locator('#hash-dropzone')).toHaveAttribute('tabindex', '0');
    await page.locator('#hash-dropzone').press('Enter');
    await expect(page.locator('#hash-file-input')).toBeFocused();
    await page.locator('#hash-mode-text').click();
    await page.locator('#hash-input').fill('test');
    await expect(page.locator('#hash-results-body')).toContainText('legacy');
  });
});
