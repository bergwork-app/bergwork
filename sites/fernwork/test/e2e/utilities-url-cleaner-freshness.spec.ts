import { expect, test } from '@playwright/test';

test('editing URL cleaner inputs replaces output and errors from the previous input', async ({ page }) => {
  await page.goto('/tools/utilities#url-cleaner');
  const input = page.locator('#url-clean-input');

  await input.fill('https://first.example/?utm_source=test');
  await page.locator('#url-clean-run').click();
  await expect(page.locator('#url-clean-output')).toHaveValue('https://first.example/');
  // A pasted or edited link is cleaned right away: the result is the new input's, never the old one.
  await input.fill('https://second.example/?page=2&utm_medium=x');
  await expect(page.locator('#url-clean-output')).toHaveValue('https://second.example/?page=2');
  await page.locator('#url-clean-fragment').check();
  await expect(page.locator('#url-clean-result')).toBeVisible();
  await input.fill('https://third');
  await expect(page.locator('#url-clean-output')).not.toHaveValue(/second/);

  await input.fill('not a URL');
  await page.locator('#url-clean-run').click();
  await expect(page.locator('#url-clean-error')).toBeVisible();
  await input.fill('https://valid.example/');
  await expect(page.locator('#url-clean-error')).toBeHidden();
});
