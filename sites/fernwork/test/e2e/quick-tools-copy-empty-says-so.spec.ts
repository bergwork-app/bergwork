import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Copy on an empty result was an enabled button that silently did nothing. It now says there is nothing to copy yet.

test('Copy with nothing to copy says so', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/text-tools#json');
  await page.locator('#json-copy').click();
  await expect(page.locator('.fw-toast')).toContainText('Nothing to copy yet');
  await expect(page.locator('#json-copy')).not.toHaveClass(/is-copied/);
});

test('a blocked clipboard is reported instead of "Copied"', async ({ page }) => {
  await resetAppState(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
    document.execCommand = () => false;
  });
  await page.goto('/tools/text-tools#json');
  await page.locator('#json-input').fill('{"a":1}');
  await page.locator('#json-format').click();
  await page.locator('#json-copy').click();
  await expect(page.locator('.fw-toast')).toContainText('Copying is blocked');
  await expect(page.locator('#json-copy')).not.toHaveClass(/is-copied/);
});
