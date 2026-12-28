import { expect, test } from '@playwright/test';

test('HSV input rejects trailing garbage without changing the current color', async ({ page }) => {
  await page.goto('/tools/utilities#color');
  const hsv = page.locator('#col-hsv');
  const hex = page.locator('#col-hex');
  const before = await hex.inputValue();

  await hsv.fill('hsv(120, 100%, 50%) trailing');
  await expect(hsv).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#col-message')).toContainText('Enter HSV');
  await expect(hex).toHaveValue(before);

  await hsv.fill('hsv(120, 100%, 50%)');
  await expect(hsv).not.toHaveAttribute('aria-invalid', 'true');
  await expect(hex).toHaveValue('#008000');
  await expect(page.locator('#col-message')).toBeHidden();
});
