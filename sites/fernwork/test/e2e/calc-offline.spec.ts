import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('calculator and grapher load without runtime CDN requests', async ({ page }) => {
  await resetAppState(page);
  const runtimeCdnRequests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (['esm.sh', 'cdn.jsdelivr.net'].includes(url.hostname)) {
      runtimeCdnRequests.push(url.href);
    }
  });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort('internetdisconnected'));

  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');
  await page.locator('#calc-query').fill('2+2');
  await page.locator('#calc-evaluate').click();
  await expect(page.locator('#calc-results')).toContainText('4');

  await page.goto('/tools/calculator#graph');
  await expect(page.locator('#graph-board svg')).toBeVisible();
  await expect(page.locator('#graph-status')).toContainText('plotted');
  expect(runtimeCdnRequests).toEqual([]);
});
