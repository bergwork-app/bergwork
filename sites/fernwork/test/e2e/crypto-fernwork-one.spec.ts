import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

function unsignedToken(payload: Record<string, unknown>) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.`;
}

test.describe('Security Tools — Fernwork One', () => {
  test.beforeEach(async ({ page }) => resetAppState(page));

  test.describe('in a German browser', () => {
    test.use({ locale: 'de-DE', timezoneId: 'Europe/Berlin' });

    test('JWT expiry uses a fixed date format, never the browser locale (G5)', async ({ page }) => {
      await page.goto('/tools/crypto#jwt');
      await page.locator('#jwt-input').fill(unsignedToken({ sub: 'x', exp: 4102444800 }));
      await page.locator('#jwt-decode-btn').click();
      // 2100-01-01T00:00:00Z is 01:00:00 in Berlin.
      await expect(page.locator('#jwt-expiry')).toContainText('Expires 2100-01-01 01:00:00 Europe/Berlin');
      await expect(page.locator('#jwt-expiry')).not.toContainText('1.1.2100');
    });
  });

  test('Encode / Decode shows one codec at a time and keeps each codec\'s text', async ({ page }) => {
    await page.goto('/tools/crypto#encode');
    const base64 = page.getByRole('button', { name: 'Base64', exact: true });
    const hex = page.getByRole('button', { name: 'Hex', exact: true });
    await expect(base64).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#enc-base64-plain')).toBeVisible();
    await expect(page.locator('#enc-hex-plain')).toBeHidden();
    await page.locator('#enc-base64-plain').fill('kept');

    await hex.click();
    await expect(hex).toHaveAttribute('aria-pressed', 'true');
    await expect(base64).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#enc-hex-plain')).toBeVisible();
    await expect(page.locator('#enc-base64-plain')).toBeHidden();
    await base64.click();
    await expect(page.locator('#enc-base64-plain')).toHaveValue('kept');
  });

  test('a slow PBKDF2 run shows a spinner on its button until it finishes (G3)', async ({ page }) => {
    await page.goto('/tools/crypto#kdf');
    await page.getByRole('button', { name: 'PBKDF2', exact: true }).click();
    await page.locator('#pbkdf2-password').fill('password');
    await page.locator('#pbkdf2-salt').fill('salt');
    await page.locator('#pbkdf2-iterations').fill('3000000');
    await page.locator('#pbkdf2-run').click();
    await expect(page.locator('#pbkdf2-run')).toHaveClass(/qt-busy/);
    await expect(page.locator('#pbkdf2-run')).toBeDisabled();
    await expect(page.locator('#pbkdf2-output')).not.toHaveValue('', { timeout: 30_000 });
    await expect(page.locator('#pbkdf2-run')).not.toHaveClass(/qt-busy/);
    await expect(page.locator('#pbkdf2-run')).toBeEnabled();
  });

  test('Text Encryption has no trust badge and Password Generator still regenerates with Space', async ({ page }) => {
    await page.goto('/tools/crypto#encrypt');
    await expect(page.locator('#tab-encrypt')).not.toContainText('never leave your browser');

    await page.goto('/tools/crypto#password');
    await page.locator('#pw-generate').click();
    const first = await page.locator('#pw-results .file-item .text-mono').textContent();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Space');
    await expect.poll(() => page.locator('#pw-results .file-item .text-mono').textContent()).not.toBe(first);
    await expect(page.locator('#pw-mode-password')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#pw-mode-passphrase').click();
    await expect(page.locator('#pw-mode-passphrase')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#pw-mode-password')).toHaveAttribute('aria-pressed', 'false');
  });

  test('hash copy buttons copy their digest with inline feedback', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/tools/crypto#hash');
    await page.locator('#hash-input').fill('abc');
    await expect(page.locator('[id="hash-SHA-256"]')).toHaveText('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const copy = page.getByRole('button', { name: 'Copy SHA-256' });
    await copy.click();
    await expect(copy).toHaveClass(/is-copied/);
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
