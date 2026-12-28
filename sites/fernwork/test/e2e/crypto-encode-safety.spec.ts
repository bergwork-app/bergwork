import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Crypto encode/decode', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
    await page.getByRole('navigation', { name: 'Tools' }).getByRole('link', { name: 'Encode / Decode', exact: true }).click();
  });

  test('HTML entity decode keeps markup as inert text and never runs it', async ({ page }) => {
    const dialogs: string[] = [];
    page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    // Fernwork One: one codec at a time — pick it first.
    await page.getByRole('button', { name: 'HTML Entities', exact: true }).click();
    const payload = '<img src=x onerror="window.__fwXss=(window.__fwXss||0)+1;alert(1)">&amp; <b>Caf&eacute;</b> &lt;i&gt;';
    await page.locator('#enc-html-encoded').fill(payload);
    await page.locator('#enc-html-dec').click();
    await expect(page.locator('#enc-html-plain'))
      .toHaveValue('<img src=x onerror="window.__fwXss=(window.__fwXss||0)+1;alert(1)">& <b>Café</b> <i>');
    // Give a would-be image error handler time to fire.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __fwXss?: number }).__fwXss ?? 0)).toBe(0);
    expect(dialogs).toEqual([]);
  });

  test('Copy Result copies the decoded text after Decode and the encoded text after Encode', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.locator('#enc-base64-encoded').fill('R3LDvMOfZQ==');
    await page.locator('#enc-base64-dec').click();
    await expect(page.locator('#enc-base64-plain')).toHaveValue('Grüße');
    await page.locator('#enc-base64-copy').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Grüße');

    await page.locator('#enc-base64-enc').click();
    await expect(page.locator('#enc-base64-encoded')).toHaveValue('R3LDvMOfZQ==');
    await page.locator('#enc-base64-copy').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('R3LDvMOfZQ==');
  });
});
