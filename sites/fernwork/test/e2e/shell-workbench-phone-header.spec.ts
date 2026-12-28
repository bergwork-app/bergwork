import { test, expect } from '@playwright/test';

// On phones the Viewers and Canvas pages show only the sub-tool title above the frame: the chips row repeated the
// ToolSwitcher sheet and took 56 px of the stage. Quick tools (Calculator…) and wider screens keep their chips.

const init = () => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); };

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  for (const url of ['/tools/viewers#dxf', '/tools/canvas#mermaid']) {
    test(`${url}: one-row header, the sub-tools stay in the switcher`, async ({ page }) => {
      await page.addInitScript(init);
      await page.goto(url);
      const header = page.locator('.fw-page-header-host');
      await expect(page.locator('#fw-page-title')).toBeVisible();
      await expect(header.locator('.fw-subchips')).toBeHidden();
      expect((await header.boundingBox())!.height).toBeLessThanOrEqual(40);
      await page.locator('#fw-switcher').tap();
      const sheet = page.getByRole('dialog', { name: 'All tools' });
      const leaves = sheet.locator('.fw-tslist__cat[aria-expanded="true"] + .fw-tslist__leaves a');
      expect(await leaves.count()).toBeGreaterThanOrEqual(3);
      await expect(leaves.first()).toBeVisible();
    });
  }

  test('Calculator keeps its Calculate / Grapher chips', async ({ page }) => {
    await page.addInitScript(init);
    await page.goto('/tools/calculator#calculate');
    await expect(page.locator('.fw-page-header-host .fw-subchips')).toBeVisible();
  });
});

test('tablet: Viewers keep the chips row', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.addInitScript(init);
  await page.goto('/tools/viewers#dxf');
  await expect(page.locator('.fw-page-header-host .fw-subchips')).toBeVisible();
});
