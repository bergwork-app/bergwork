import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// A token that expired in 1970 read "Expired … (497972h 36m ago)". Long spans now read in days, months or years.

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (payload: object) => `${part({ alg: 'none' })}.${part(payload)}.`;

test('JWT expiry shows a readable time span', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/crypto#jwt');
  const input = page.locator('#jwt-input');
  await input.fill(token({ exp: 1 }));
  await page.locator('#jwt-decode-btn').click();
  await expect(page.locator('#jwt-expiry')).toContainText(/\(\d+ years ago\)/);
  const now = Math.floor(Date.now() / 1000);
  await input.fill(token({ exp: now + 3 * 86400 + 60 }));
  await expect(page.locator('#jwt-expiry')).toContainText('(in 3 days)');
  await input.fill(token({ exp: now + 2 * 3600 + 5 * 60 + 30 }));
  await expect(page.locator('#jwt-expiry')).toContainText(/\(in 2h [45]m\)/);
});
