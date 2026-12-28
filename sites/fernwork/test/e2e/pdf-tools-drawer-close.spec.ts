import { test, expect } from '@playwright/test';
import { openPagesPanel, openPdfTools, uploadPdf, closeToolsDrawer } from './util';

// The left tools sidebar: on a desktop it sits beside the document (nothing dimmed, no backdrop button); on a
// phone it is a sheet with a dimming backdrop that closes it. Both close with their own Close button.

test.describe('tools drawer closing', () => {
  test('desktop: no backdrop button; Close and Escape close the sidebar', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    const drawer = page.locator('.oo-pdf-drawer.is-open');
    await openPagesPanel(page);
    await expect(drawer).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Close tools', exact: true })).toHaveCount(0);
    await closeToolsDrawer(page);
    await expect(drawer).toHaveCount(0);

    await openPagesPanel(page);
    await expect(drawer).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
  });

  test('phone: the dimming backdrop closes the sheet', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await openPagesPanel(page);
    const drawer = page.locator('.oo-pdf-drawer.is-open');
    await expect(drawer).toHaveCount(1);
    await page.getByRole('button', { name: 'Close tools', exact: true }).click({ position: { x: 386, y: 100 } });
    await expect(drawer).toHaveCount(0);
  });
});
