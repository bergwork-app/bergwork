import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { REPO_ROOT } from './util';
import { quietStart } from './enterprise-helpers';

// Baselines of the "For enterprise" dialog (FW-ENT-1, Welle 17): desktop and 390 px, light and dark, with a dark
// red/grey brand (logo, "Fill + text"), a blue/yellow one ("Two bars") and a light yellow/white one (the contrast case,
// with its notes). The live preview is masked in the baselines (it shows the real start page, which changes with the
// catalogue); FW_SHOTS_DIR=<dir> also saves unmasked pictures to look at. Update with --update-snapshots and look at them.

const BRANDS = [
  { id: 'red', name: 'Demo Corp', primary: '#8b1e2d', secondary: '#4b5563', logo: true, scheme: 'Fill + text' },
  { id: 'blue', name: 'Blue Harbour', primary: '#1d4ed8', secondary: '#facc15', logo: false, scheme: 'Two bars' },
  { id: 'yellow', name: 'Sunny Days', primary: '#fde047', secondary: '#ffffff', logo: false, scheme: 'Fill + text' },
];
const VIEWPORTS = [{ id: 'desktop', width: 1280, height: 860 }, { id: 'phone', width: 390, height: 844 }];

for (const vp of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    for (const brand of BRANDS) {
      test(`dialog ${brand.id} ${vp.id} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await quietStart(page, theme);
        await page.goto('/');
        if (vp.id === 'phone') {
          await page.locator('#fw-more').click();
          await page.getByRole('menuitem', { name: 'For enterprise' }).click();
        } else await page.locator('#fw-enterprise').click();
        const dlg = page.getByRole('dialog', { name: 'For enterprise' });
        await dlg.getByLabel('Company name').fill(brand.name);
        await dlg.locator('#fw-ent-primary').fill(brand.primary);
        await dlg.locator('#fw-ent-secondary').fill(brand.secondary);
        await dlg.getByRole('radio', { name: brand.scheme }).click();
        if (brand.logo) await dlg.locator('input[type=file]').setInputFiles(resolve(REPO_ROOT, 'tenants', 'demo.svg'));
        const frame = page.locator('iframe.fw-enterprise__frame[data-page="home"]');
        await expect(frame).toHaveClass(/is-ready/);
        await expect((await (await frame.elementHandle())!.contentFrame())!.locator('.fw-brand__word')).toHaveText(brand.name);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.waitForTimeout(400); // dialog open transition, frame fade-in
        if (process.env.FW_SHOTS_DIR) {
          const dir = process.env.FW_SHOTS_DIR;
          await page.screenshot({ path: `${dir}/dialog-${brand.id}-${vp.id}-${theme}.png` });
          if (vp.id === 'phone') {
            await dlg.locator('[data-stage]').scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${dir}/dialog-${brand.id}-${vp.id}-${theme}-preview.png` });
            await dlg.locator('.fw-dialog__body').evaluate((el) => { el.scrollTop = 0; });
          }
        }
        await expect(dlg).toHaveScreenshot(`enterprise-dialog-${brand.id}-${vp.id}-${theme}.png`,
          { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002, mask: [dlg.locator('[data-stage]')] });
      });
    }
  }
}
