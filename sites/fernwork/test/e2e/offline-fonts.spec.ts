import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('loads the site fonts locally without Google Fonts requests', async ({ page, baseURL }) => {
  await resetAppState(page);
  const localOrigin = new URL(baseURL!).origin;
  const externalFontRequests: string[] = [];
  page.on('request', request => {
    const url = request.url();
    if (!url.startsWith(`${localOrigin}/`) && /fonts\.(?:googleapis|gstatic)\.com/.test(url)) {
      externalFontRequests.push(url);
    }
  });

  await page.goto('/tools/unit-converter#length');
  await expect(page.locator('#to-value-length')).toHaveValue('3.280839895');
  await page.evaluate(async () => {
    const loads: Promise<FontFace[]>[] = [];
    for (const family of ['Geist', 'Inter']) {
      for (const weight of [400, 500, 600, 700]) {
        loads.push(document.fonts.load(`${weight} 16px ${family}`, 'Fernwork'));
        loads.push(document.fonts.load(`${weight} 16px ${family}`, 'Āčę'));
      }
    }
    await Promise.all(loads);
  });

  expect(externalFontRequests).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.fonts.check('16px Geist'))).toBe(true);
  await expect.poll(() => page.evaluate(() => document.fonts.check('16px Inter'))).toBe(true);
  expect(await page.evaluate(() => [...document.fonts].filter(face =>
    face.family === 'Geist' || face.family === 'Inter'
  ).map(face => `${face.family}:${face.weight}:${face.status}`).sort())).toEqual(
    ['Geist', 'Inter'].flatMap(family => [400, 500, 600, 700]
      .flatMap(weight => Array(2).fill(`${family}:${weight}:loaded`))).sort()
  );
});
