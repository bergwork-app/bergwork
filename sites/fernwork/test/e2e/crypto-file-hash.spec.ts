import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { resetAppState } from './util';

test.describe('Crypto streaming file hashes', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/crypto');
    await page.locator('#hash-mode-file').click();
  });

  test('hashes a multi-chunk file and verifies its expected checksum', async ({ page }) => {
    const bytes = Buffer.alloc(3 * 1024 * 1024 + 17);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
    const expected = {
      MD5: createHash('md5').update(bytes).digest('hex'),
      'SHA-1': createHash('sha1').update(bytes).digest('hex'),
      'SHA-256': createHash('sha256').update(bytes).digest('hex'),
      'SHA-384': createHash('sha384').update(bytes).digest('hex'),
      'SHA-512': createHash('sha512').update(bytes).digest('hex'),
    };

    await page.locator('#hash-file-input').setInputFiles({ name: 'stream.bin', mimeType: 'application/octet-stream', buffer: bytes });
    for (const [algorithm, digest] of Object.entries(expected)) {
      await expect(page.locator(`[id="hash-${algorithm}"]`)).toHaveText(digest, { timeout: 30_000 });
    }

    await page.locator('#hash-expected-algo').selectOption('SHA-256');
    await page.locator('#hash-expected').fill(expected['SHA-256'].toUpperCase());
    await expect(page.locator('#hash-verify-status')).toContainText('Checksum matches');
    await page.locator('#hash-expected').fill(expected['SHA-256'].slice(0, -1) + '0');
    await expect(page.locator('#hash-verify-status')).toContainText('Checksum does not match');
  });

  test('verifies a pasted SHA-256 checksum without choosing the algorithm (w13 hash verify)', { tag: '@critical' }, async ({ page }) => {
    await page.locator('#hash-mode-text').click();
    await page.locator('#hash-input').fill('abc');
    const sha256 = createHash('sha256').update('abc').digest('hex');
    await expect(page.locator('[id="hash-SHA-256"]')).toHaveText(sha256);
    await expect(page.locator('#hash-expected-algo')).toHaveValue('auto');
    await page.locator('#hash-expected').fill(sha256);
    await expect(page.locator('#hash-verify-status')).toHaveText('Checksum matches — SHA-256');
    await page.locator('#hash-expected').fill(createHash('sha512').update('abc').digest('base64'));
    await expect(page.locator('#hash-verify-status')).toHaveText('Checksum matches — SHA-512 (Base64)');
    await page.locator('#hash-expected').fill(createHash('md5').update('abd').digest('hex'));
    await expect(page.locator('#hash-verify-status')).toHaveText('Checksum does not match — compared with the MD5 hash');
    await page.locator('#hash-expected').fill('12345');
    await expect(page.locator('#hash-verify-status')).toContainText('Not a checksum');
  });
});
