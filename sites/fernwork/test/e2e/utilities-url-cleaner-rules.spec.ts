import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/utilities#url-cleaner');
  await expect(page.locator('#url-clean-input')).toBeVisible();
});

async function clean(page: import('@playwright/test').Page, value: string) {
  await page.locator('#url-clean-input').fill(value);
  await page.locator('#url-clean-run').click();
  await expect(page.locator('#url-clean-result')).toBeVisible();
}

test('URL cleaner canonicalises an Amazon product link and unwraps a Google redirect', async ({ page }) => {
  await clean(page, 'https://www.amazon.de/Anker-USB-C-Hub-Adapter/dp/B0CHX1W1XY/ref=sr_1_3?crid=2M7Q&dib=x&dib_tag=se&keywords=usb&qid=1760000000&sr=8-3&psc=1');
  await expect(page.locator('#url-clean-output')).toHaveValue('https://www.amazon.de/dp/B0CHX1W1XY');
  await expect(page.locator('#url-clean-summary')).toContainText('Removed');

  await clean(page, 'https://www.google.com/url?sa=t&ved=2ahUKEwi&url=https%3A%2F%2Fwww.example.com%2Fartikel%3Futm_source%3Dgoogle&usg=AOvVaw3');
  await expect(page.locator('#url-clean-output')).toHaveValue('https://www.example.com/artikel');
});

test('URL cleaner keeps a second pasted link and never claims a URL is already clean', async ({ page }) => {
  await clean(page, 'https://a.com/?utm_source=x https://b.com/?fbclid=y');
  await expect(page.locator('#url-clean-output')).toHaveValue('https://a.com/ https://b.com/');

  await clean(page, 'https://example.com/page?id=7');
  await expect(page.locator('#url-clean-output')).toHaveValue('https://example.com/page?id=7');
  await expect(page.locator('#url-clean-summary')).toHaveText('No trackers we know of.');
  await expect(page.locator('#url-clean-result')).not.toContainText('already clean');
});
