// Design-review pictures of the measure bar and its popovers in the real editor (variant B "compact"): every state,
// desktop 1440 and phone 390 / 320 (touch emulation), light and dark, at rest (no hover, no focus unless the focus is the
// state). Runs only with PDF_SHOTS_DIR=<folder>; it checks nothing, it takes the pictures the design review looks at
// (docs/pdf/UI-REVIEW-CHECKLIST.md).
import { test, expect, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deviceOptions, gotoEditor, openPdf, planFixture, shippedDefaults, resetChrome } from './support/editor';
import { measureBar, scalePopover } from './support/measure-ui';

const DIR = process.env.PDF_SHOTS_DIR || '';
test.skip(!DIR, 'set PDF_SHOTS_DIR to take the review pictures');
test.use({ trace: 'off', video: 'off' });

const SIZES = [
  { name: 'desktop-1440', device: 'desktop' as const, width: 1440, height: 900 },
  { name: 'phone-390', device: 'phone' as const, width: 390, height: 780 },
  { name: 'phone-320', device: 'phone' as const, width: 320, height: 640 },
];

for (const size of SIZES) {
  for (const theme of ['light', 'dark'] as const) {
    test(`measure bar ${size.name} ${theme}`, async ({ browser, baseURL }) => {
      test.setTimeout(300_000);
      mkdirSync(DIR, { recursive: true });
      const context = await browser.newContext({ ...deviceOptions(size.device), viewport: { width: size.width, height: size.height }, baseURL, storageState: shippedDefaults(baseURL!) });
      const page = await context.newPage();
      const phone = size.device === 'phone';
      const press = (locator: ReturnType<Page['locator']>) => (phone ? locator.tap() : locator.click());
      const tapAt = (point: { x: number; y: number }) => (phone ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y));
      let counter = 0;
      const shot = async (name: string, { keepFocus = false } = {}) => {
        await page.evaluate(keep => {
          document.querySelectorAll('.toast').forEach(node => node.remove());
          if (!keep) (document.activeElement as HTMLElement | null)?.blur?.();
        }, keepFocus);
        await page.mouse.move(0, 0);
        await page.waitForTimeout(250);
        counter += 1;
        await page.screenshot({ path: join(DIR, `${size.name}-${theme}-${String(counter).padStart(2, '0')}-${name}.png`) });
      };
      const chooseTool = async (label: string) => {
        const host = '.oo-pdf-tool-group-markup';
        const trigger = page.locator(`${host} > .oo-pdf-chrome-button[aria-haspopup]`).filter({ visible: true }).first();
        if (await trigger.getAttribute('aria-expanded') !== 'true') await press(trigger);
        await press(page.locator(`${host} .oo-pdf-chrome-popover`).getByRole('button', { name: label, exact: true }));
        await expect(measureBar(page)).toBeVisible();
      };
      const scaleToggle = () => measureBar(page).locator('.oo-pdf-measure-scale, .oo-ui-status-main').first();
      const sheetPoint = async (fx: number, fy: number) => {
        const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
        return { x: box.x + box.width * fx, y: box.y + box.height * fy };
      };
      const dialog = page.getByRole('dialog', { name: 'Calibrate scale' });
      const calibrateFlow = async (factorOf: (measured: number) => number, finish: boolean, names: { step1?: string; step2?: string; empty?: boolean }) => {
        if (!(await scalePopover(page).isVisible().catch(() => false))) await press(scaleToggle());
        await press(scalePopover(page).getByRole('button', { name: /^Calibrate/ }));
        await expect(dialog.getByText('Calibrate · step 1 of 2')).toBeVisible();
        if (names.step1) await shot(names.step1);
        await tapAt(await sheetPoint(0.3, 0.45));
        await tapAt(await sheetPoint(0.6, 0.45));
        await expect(dialog.getByText('Calibrate · step 2 of 2')).toBeVisible();
        const measured = parseFloat(((await dialog.locator('.oo-ui-value-text').first().textContent()) || '').replace(',', '.'));
        if (names.step2) await shot(names.step2);
        const real = dialog.getByRole('textbox', { name: 'Real length' });
        await real.fill(String(Math.round(factorOf(measured) * 100) / 100));
        await real.press('Tab');
        return { measured, real };
      };

      await gotoEditor(page);
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await openPdf(page, await planFixture());
      await resetChrome(page);
      await chooseTool('Distance');
      await shot('no-scale');
      await press(scaleToggle());
      await expect(scalePopover(page)).toBeVisible();
      await shot('popover-no-scale');

      // Calibrate without a scale: the factor shows on the button.
      await calibrateFlow(measured => measured * 1.2, false, { step1: 'cal-step1', step2: 'cal-step2-empty' });
      const real = dialog.getByRole('textbox', { name: 'Real length' });
      await real.fill('0');
      await shot('cal-error-zero', { keepFocus: false });
      await real.fill('50');
      await real.press('Tab');
      await shot('cal-no-scale-suggestion');
      await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
      await calibrateFlow(measured => measured * 1.2, true, {});
      await press(dialog.getByRole('button', { name: 'Apply', exact: true }));
      await expect(dialog).toHaveCount(0);
      await shot('calibrated-without-scale');
      if (!(await scalePopover(page).isVisible().catch(() => false))) await press(scaleToggle());
      await press(scalePopover(page).getByRole('button', { name: 'Reset', exact: true }));
      await page.keyboard.press('Escape');

      // A scale typed the way plans label it.
      if (!(await scalePopover(page).isVisible().catch(() => false))) await press(scaleToggle());
      const field = scalePopover(page).getByRole('textbox', { name: 'Scale 1 :' });
      await field.fill('abc');
      await field.press('Enter');
      await shot('scale-error-text', { keepFocus: true });
      await field.fill('M 1:500');
      await field.press('Enter');
      await expect(measureBar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 500', { timeout: 60_000 });
      await shot('popover-scale-set');
      await page.keyboard.press('Escape');
      await expect(scalePopover(page)).toHaveCount(0);
      await shot('scale-set');

      // Calibrate on a scaled plan: a deviation, then a fitting length.
      const first = await calibrateFlow(measured => measured * 1.3, false, { step2: undefined });
      await shot('cal-deviation');
      await first.real.fill(String(Math.round(first.measured * 0.999 * 100) / 100));
      await first.real.press('Tab');
      await shot('cal-ok');
      await press(dialog.getByRole('button', { name: 'Apply', exact: true }));
      await expect(dialog).toHaveCount(0);
      await shot('calibrated');
      await press(scaleToggle());
      await expect(scalePopover(page)).toBeVisible();
      await shot('popover-calibrated');
      await page.keyboard.press('Escape');

      // Measurements: draw two, open the list; then Perimeter and Area bars.
      await tapAt(await sheetPoint(0.25, 0.55));
      await tapAt(await sheetPoint(0.45, 0.55));
      await tapAt(await sheetPoint(0.25, 0.65));
      await tapAt(await sheetPoint(0.5, 0.65));
      await expect(measureBar(page).getByRole('button', { name: /^Measurements: 2/ })).toBeVisible({ timeout: 60_000 });
      await shot('with-measurements');
      await press(measureBar(page).getByRole('button', { name: /^Measurements:/ }));
      await expect(page.getByRole('dialog', { name: 'Measurements' })).toBeVisible();
      await shot('measurements-popover');
      await page.keyboard.press('Escape');
      await chooseTool('Perimeter');
      await shot('perimeter');
      await chooseTool('Area');
      await shot('area');
      await context.close();
    });
  }
}
