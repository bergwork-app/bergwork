import { expect, test } from '@playwright/test';
import { openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects, clickZoom } from './util';

// These are review artifacts plus layout assertions, not automatically approved
// golden images. An independent reviewer must inspect the frozen candidate PNGs.
for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [320, 390, 760, 1024, 1440]) {
    test(`PDF visual depth ${colorScheme} ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 320 ? 740 : 900 });
      await page.emulateMedia({ colorScheme });
      await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await openPdfTools(page, 'document');
      await uploadPdf(page, 'text-basic.pdf');
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      const drawer = page.locator('.oo-pdf-drawer');
      if ((await drawer.getAttribute('class'))?.includes('is-open')) {
        await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
      }
      await selectAllObjects(page);
      await expect(page.locator('.oo-pdf-textbox[data-source-text="Hello World"]')).toHaveCount(1);
      await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12000 });
      if (width <= 760) {
        const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
        const badge = await page.locator('.oo-pdf-page-number').first().boundingBox();
        expect(sheet).toBeTruthy();
        expect(badge).toBeTruthy();
        expect(sheet!.x).toBeGreaterThanOrEqual(0);
        expect(sheet!.x + sheet!.width).toBeLessThanOrEqual(width + 1);
        // Phones have slim page margins, so the badge sits in the page corner
        // instead of a gutter: fully on screen and small.
        expect(badge!.x).toBeGreaterThanOrEqual(0);
        expect(badge!.x + badge!.width).toBeLessThanOrEqual(sheet!.x + 56);
        expect(badge!.y).toBeLessThanOrEqual(sheet!.y + 16);
        await clickZoom(page, 'fit');
        const fitted = await page.locator('.oo-pdf-sheet').first().boundingBox();
        expect(fitted!.x + fitted!.width).toBeLessThanOrEqual(width + 1);
      }
      await page.screenshot({ path: info.outputPath('01-canvas.png') });
      await openLayers(page);
      await page.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
      await page.locator('.oo-pdf-layer-row').click();
      const active = page.locator('.oo-pdf-layer-item.is-active');
      for (const section of ['Text', 'Font', 'Appearance', 'Position & size']) {
        await expect(active.getByRole('button', { name: section, exact: true })).toHaveAttribute('aria-expanded', 'true');
      }
      const screen = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      expect(screen.scrollWidth).toBeLessThanOrEqual(screen.width + 1);
      await page.screenshot({ path: info.outputPath('02-sections-collapsed.png') });
      await openPropertySection(active, 'Text');
      await expect(page.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('Hello World');
      await page.screenshot({ path: info.outputPath('02-text-properties.png') });
      await page.getByRole('textbox', { name: 'Text', exact: true }).scrollIntoViewIfNeeded();
      await expect(page.getByRole('textbox', { name: 'Text', exact: true })).toBeInViewport();
      await openPropertySection(active, 'Font');
      const font = page.locator('.oo-pdf-layer-details').getByRole('combobox', { name: 'Font', exact: true });
      await expect(font).toHaveCount(1);
      await font.scrollIntoViewIfNeeded();
      await expect(font).toBeInViewport();
      await page.screenshot({ path: info.outputPath('03-font-controls.png') });
      // Lower controls are captured after real scrolling and center-hit tested
      // in pdf-mobile-property-depth.spec.ts. An element screenshot here would
      // include content clipped by the Layers scroll container.
    });
  }
}
