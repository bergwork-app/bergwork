import { test, expect } from '@playwright/test';

// iOS zooms the page when a field with text under 16 px gets focus. On touch devices every text field, select and
// textarea of the small tools keeps ≥ 16 px (the old pages did; units search, timestamp, colour fields and the
// JSON indent select had dropped to 13–14 px).

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

const PAGES = [
  '/tools/converters#image', '/tools/converters#data', '/tools/converters#documents', '/tools/converters#table-convert',
  '/tools/calculator#calculate', '/tools/calculator#graph', '/tools/unit-converter#length', '/tools/kg-to-lbs',
  '/tools/text-tools#json', '/tools/text-tools#regex', '/tools/text-tools#cleanup', '/tools/text-tools#image-ascii',
  '/tools/crypto#hash', '/tools/crypto#encrypt', '/tools/crypto#kdf', '/tools/crypto#jwt',
  '/tools/utilities#qr-generate', '/tools/utilities#url-cleaner', '/tools/utilities#timestamp', '/tools/utilities#color',
];

test('text fields on the small tools are at least 16 px on touch devices', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  const small: string[] = [];
  for (const url of PAGES) {
    await page.goto(url);
    await expect(page.locator('header.fw-appbar')).toBeVisible();
    await page.waitForLoadState('networkidle').catch(() => {});
    const found = await page.evaluate(() => [...document.querySelectorAll(
      'main input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color]):not([type=hidden]), main textarea, main select')]
      .filter((e) => !e.closest('.tab-content:not(.active)'))
      .map((e) => ({ id: e.id || e.className || e.tagName, fs: parseFloat(getComputedStyle(e).fontSize) }))
      .filter((x) => x.fs < 16).map((x) => `${x.id} ${x.fs}px`));
    small.push(...found.map((f) => `${url}: ${f}`));
  }
  expect(small).toEqual([]);
});
