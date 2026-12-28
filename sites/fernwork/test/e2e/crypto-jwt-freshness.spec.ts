import { test, expect } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { resetAppState } from './util';

function token(payload: Record<string, unknown>, secret = '') {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const algorithm = secret ? 'HS256' : 'none';
  const input = `${part({ alg: algorithm })}.${part(payload)}`;
  const signature = secret ? createHmac('sha256', secret).update(input).digest('base64url') : '';
  return `${input}.${signature}`;
}

test.describe('Security Tools — JWT freshness', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto#jwt');
  });

  test('treats epoch expiry as expired and never shows claims of an edited or broken token', async ({ page }) => {
    const input = page.locator('#jwt-input');
    await input.fill(token({ sub: 'first', exp: 0 }));
    await page.locator('#jwt-decode-btn').click();
    await expect(page.locator('#jwt-expiry')).toContainText('Expired');
    await expect(page.locator('#jwt-results')).toBeVisible();

    // An edited (pasted) token decodes right away: the claims shown are the new token's.
    await input.fill(token({ sub: 'second' }));
    await expect(page.locator('#jwt-payload')).toContainText('"second"');
    await expect(page.locator('#jwt-expiry')).toBeHidden();
    await input.fill('eyJhbGciOiJub25lIn0.half');
    await expect(page.locator('#jwt-results')).toBeHidden();
    await input.fill(token({ sub: 'invalid-exp', exp: Number.MAX_VALUE }));
    await page.locator('#jwt-decode-btn').click();
    await expect(page.locator('#jwt-expiry')).toContainText('Invalid exp claim');

    await input.fill('not-a-token');
    await page.locator('#jwt-decode-btn').click();
    await expect(page.locator('#jwt-results')).toBeHidden();
  });

  test('removes a verification verdict when the token, key, or encoding changes', async ({ page }) => {
    const input = page.locator('#jwt-input');
    await input.fill(token({ sub: 'verified' }, 'secret'));
    await page.locator('#jwt-decode-btn').click();
    await page.locator('#jwt-key').fill('secret');
    await page.locator('#jwt-verify-btn').click();
    await expect(page.locator('#jwt-security')).toContainText('Signature verified');

    await page.locator('#jwt-key').fill('changed');
    await expect(page.locator('#jwt-security')).toContainText('Decoded only');
    await page.locator('#jwt-secret-encoding').selectOption('base64');
    await expect(page.locator('#jwt-security')).toContainText('Decoded only');
  });
});
