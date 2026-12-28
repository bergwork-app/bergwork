import { test, expect } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { resetAppState } from './util';

function hsToken(secret: string) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: '123', name: 'Jörg 🔐', exp: 4102444800 })}`;
  return `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
}

test('verifies an HS256 JWT and detects a wrong key', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/crypto');
  await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'JWT Decoder', exact: true }).click();
  await page.locator('#jwt-input').fill(hsToken('correct secret'));
  await page.locator('#jwt-decode-btn').click();
  await expect(page.locator('#jwt-payload')).toContainText('Jörg 🔐');
  await page.locator('#jwt-key').fill('correct secret');
  await page.locator('#jwt-verify-btn').click();
  await expect(page.locator('#jwt-security')).toContainText('Signature verified');

  await page.locator('#jwt-key').fill('wrong secret');
  await page.locator('#jwt-verify-btn').click();
  await expect(page.locator('#jwt-security')).toContainText('Invalid signature');
});
