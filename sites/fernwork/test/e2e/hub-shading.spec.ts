import { expect, test } from '@playwright/test';
import { GPU_ARGS, hubPath, settled, watchErrors } from './hub-touch-helpers';

test.use({ video: 'off', launchOptions: { args: GPU_ARGS } });
test.setTimeout(120_000);

const HULLS = { a: false, b: true, c: true } as const;

for (const [variant, outlined] of Object.entries(HULLS)) {
  test(`?shade=${variant} loads cleanly, ${outlined ? 'adds outline hulls (also on the skinned characters)' : 'has no outlines'}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await page.goto(`${hubPath}?shade=${variant}#arcade`);
    await settled(page);
    const stats = await page.evaluate(() => {
      let hulls = 0, skinnedHulls = 0;
      (window as any).__hubView.sourceScene.traverse((o: any) => { if (o.userData.isHull) { hulls++; if (o.isSkinnedMesh) skinnedHulls++; } });
      return { hulls, skinnedHulls };
    });
    if (outlined) { expect(stats.hulls).toBeGreaterThan(10); expect(stats.skinnedHulls).toBeGreaterThanOrEqual(3); } else expect(stats.hulls).toBe(0);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.waitForTimeout(600);
    expect(errors).toEqual([]);
  });
}

const hullCount = (page: any) => page.evaluate(() => { let n = 0; (window as any).__hubView.sourceScene.traverse((o: any) => { if (o.userData.isHull) n++; }); return n; });

test('the hub defaults to the shared Wind Waker cel look (variant c: outline hulls)', async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.goto(`${hubPath}#arcade`);
  await settled(page);
  expect(await hullCount(page)).toBeGreaterThan(10);
  expect(errors).toEqual([]);
});

test('?shade=none keeps the unshaded look for comparison (no hulls)', async ({ page }) => {
  const errors = watchErrors(page);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.goto(`${hubPath}?shade=none#arcade`);
  await settled(page);
  expect(await hullCount(page)).toBe(0);
  expect(errors).toEqual([]);
});
