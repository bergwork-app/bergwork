import { expect, test } from '@playwright/test';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';
import { shippedDefaults } from './support/editor';

test.use({ hasTouch: true, isMobile: true, storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

for (const width of [320, 390]) test(`phone path bar leaves the lower points reachable at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 740 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'ux-audit-objects.pdf');
  await selectAllObjects(page);
  const path = page.locator('.oo-pdf-native-object.type-path').first();
  await path.tap();
  await page.locator('.oo-pdf-phone-card').getByRole('button', { name: 'Edit points' }).tap();
  const bar = page.locator('.oo-pdf-path-bar');
  await expect(bar).toBeVisible();
  const points = page.locator('.oo-pdf-path-point');
  await expect.poll(() => points.count()).toBeGreaterThanOrEqual(4);
  const lower = await points.evaluateAll(nodes => {
    const rects = nodes.map(node => node.getBoundingClientRect());
    const bottom = Math.max(...rects.map(r => r.top));
    return rects.flatMap((r, i) => r.top >= bottom - 1 ? [i] : []);
  });
  expect(lower.length).toBeGreaterThanOrEqual(2);
  for (const index of lower) {
    const point = points.nth(index);
    await expect.poll(() => point.evaluate(node => {
      const r = node.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.oo-pdf-path-point') === node;
    })).toBe(true);
    await point.tap();
    await expect(point).toHaveClass(/is-selected/);
  }
  await page.screenshot({ path: info.outputPath('lower-points.png') });
});
