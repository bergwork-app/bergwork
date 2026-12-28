import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Both ASCII tools redraw on every change; their Generate buttons did nothing new (Image to ASCII showed a big disabled
// one before any image). They are hidden, the output stays live.

test('ASCII tools have no dead Generate button and stay live', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/text-tools#ascii-banner');
  await expect(page.locator('#asc-text-generate')).toBeHidden();
  const out = page.locator('#asc-text-output');
  await expect(out).not.toHaveValue('');
  const before = await out.inputValue();
  await page.locator('#asc-text-input').fill('Hi');
  await expect(out).not.toHaveValue(before);

  await page.goto('/tools/text-tools#image-ascii');
  await expect(page.locator('#asc-img-generate')).toBeHidden();
});
