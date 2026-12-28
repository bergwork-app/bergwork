import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test('switching hash sources clears a cancelled file job and its progress', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/crypto');
  await page.locator('#hash-mode-file').click();
  await page.locator('#hash-file-input').setInputFiles({
    name: 'large.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(32 * 1024 * 1024, 0x5a),
  });
  await expect(page.locator('#hash-progress-wrap')).toBeVisible();
  await page.locator('#hash-mode-text').click();
  await page.locator('#hash-mode-file').click();

  await expect(page.locator('#hash-progress-wrap')).toBeHidden();
  await expect(page.locator('#hash-file-info')).toBeHidden();
  await expect(page.locator('#hash-results')).toBeHidden();
});
