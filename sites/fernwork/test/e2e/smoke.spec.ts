import { test, expect } from '@playwright/test';

test.describe('Smoke', () => {
  test('landing page loads and links to PDF tools', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Fernwork|Office|PDF/i);
    const pdfLink = page.locator('#tool-map a.fw-catalog__head[href$="tools/pdf-tools"]').first();
    await expect(pdfLink).toBeVisible();
  });

  test('pdf-tools page offers Pages and every document tool', async ({ page }) => {
    await page.goto('/tools/pdf-tools');
    await expect(page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true })).toBeVisible();
    await page.locator('.oo-pdf-topbar-tools > [aria-haspopup]').filter({ visible: true }).first().click();
    const menu = page.getByRole('group', { name: 'Document tools' });
    const expectedTabs = [
      'Bookmarks', 'Page numbers', 'Watermark', 'Forms', 'Metadata',
      'Optimize', 'Security', 'Sign', 'OCR', 'Compare', 'Batch', 'Guides & rulers'
    ];
    for (const label of expectedTabs) {
      await expect(menu.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    // Once open, the drawer's rail offers every function, Pages included.
    await menu.getByRole('button', { name: 'Metadata', exact: true }).click();
    for (const label of ['Pages', ...expectedTabs]) {
      await expect(page.locator('.oo-pdf-rail .oo-pdf-drawer-tool', { hasText: new RegExp(`^${label}$`) })).toBeVisible();
    }
  });

  test('hash navigation activates the right panel', async ({ page }) => {
    await page.goto('/tools/pdf-tools#pages');
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true }).click();
    await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Pages');
    await page.goto('/tools/pdf-tools#batch');
    await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Batch');
  });
});
