import { test, expect } from '@playwright/test';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { resetAppState } from './util';

// An attacker re-signs a token with alg:HS256 using the issuer's *public* RSA key as the HMAC
// secret. The verifier must take the algorithm family from the key, never from the header.
function forgedToken(secret: string) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'attacker', roles: ['admin'], exp: 4102444800 })}`;
  return `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
}

test('JWT verify rejects an HS256 token forged with the RSA public key', async ({ page }) => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();

  await resetAppState(page);
  await page.goto('/tools/crypto');
  await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'JWT Decoder', exact: true }).click();
  await page.locator('#jwt-input').fill(forgedToken(pem));
  await page.locator('#jwt-decode-btn').click();
  await expect(page.locator('#jwt-payload')).toContainText('attacker');
  await page.locator('#jwt-key').fill(pem);
  await page.locator('#jwt-verify-btn').click();

  await expect(page.locator('#jwt-security')).toContainText('Verification failed');
  await expect(page.locator('#jwt-security')).not.toContainText('Signature verified');
  await expect(page.locator('.toast').last()).toContainText('Token claims HS256 but you supplied an RSA public key');
  await expect(page.locator('.toast').last()).toContainText('algorithm confusion');
});
