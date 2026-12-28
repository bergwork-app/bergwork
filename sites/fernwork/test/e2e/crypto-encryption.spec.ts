import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test('FWENC1 encrypts randomly and rejects wrong passwords or tampering', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/crypto');
  await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Text Encryption', exact: true }).click();
  await page.locator('#encrypt-plain').fill('Private Fernwork text 🔐 — Grüße');
  await page.locator('#encrypt-password').fill('correct horse battery staple');
  await page.locator('#encrypt-confirm').fill('correct horse battery staple');

  await page.locator('#encrypt-run').click();
  await expect(page.locator('#encrypt-output')).toHaveValue(/^FWENC1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, { timeout: 15_000 });
  const first = await page.locator('#encrypt-output').inputValue();
  const header = JSON.parse(Buffer.from(first.split('.')[1], 'base64url').toString('utf8'));
  expect(header).toMatchObject({ v: 1, kdf: 'PBKDF2', hash: 'SHA-256', iter: 600000, cipher: 'AES-256-GCM' });

  await page.locator('#encrypt-run').click();
  await expect.poll(() => page.locator('#encrypt-output').inputValue(), { timeout: 15_000 }).not.toBe(first);
  const second = await page.locator('#encrypt-output').inputValue();
  expect(second).not.toBe(first);

  await page.locator('#decrypt-password').fill('correct horse battery staple');
  await page.locator('#decrypt-run').click();
  await expect(page.locator('#decrypt-output')).toHaveValue('Private Fernwork text 🔐 — Grüße');

  await page.locator('#decrypt-password').fill('wrong password');
  await page.locator('#decrypt-run').click();
  await expect(page.locator('.toast').last()).toContainText('Authentication failed');
  await expect(page.locator('#decrypt-output')).toHaveValue('');

  const replacement = second.endsWith('A') ? 'B' : 'A';
  await page.locator('#decrypt-input').fill(second.slice(0, -1) + replacement);
  await page.locator('#decrypt-password').fill('correct horse battery staple');
  await page.locator('#decrypt-run').click();
  await expect(page.locator('.toast').last()).toContainText('Authentication failed');
  await expect(page.locator('#decrypt-output')).toHaveValue('');
});
