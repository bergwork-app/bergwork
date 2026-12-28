import { test, expect } from '@playwright/test';

// Every shell menu entry draws a real kit icon. "Save PDF workspace" asked for a name the kit lacks ("save-as")
// and showed the dashed placeholder box (plus a console error) in the ⋯ menu of PDF Tools.

for (const url of ['/tools/pdf-tools', '/tools/converters#image', '/']) {
  test(`⋯ menu and switcher of ${url} use known icons only`, async ({ page }) => {
    const unknown: string[] = [];
    page.on('console', (m) => { if (m.text().includes('[fw-icons] unknown icon')) unknown.push(m.text()); });
    await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    await page.goto(url);
    // "Save PDF workspace" is offered once the PDF editor shell has mounted.
    if (url.includes('pdf-tools')) await expect(page.locator('.oo-pdf-shell')).toBeAttached({ timeout: 30_000 });
    await page.locator('#fw-more').click();
    const menu = page.getByRole('menu', { name: 'Settings and more' });
    await expect(menu).toBeVisible();
    if (url.includes('pdf-tools')) await expect(menu.getByRole('menuitem', { name: 'Save PDF workspace' })).toBeVisible();
    // The kit draws a dashed square for unknown names.
    await expect(menu.locator('svg rect[stroke-dasharray]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.locator('#fw-switcher').click();
    await expect(page.locator('.fw-switcher svg rect[stroke-dasharray]')).toHaveCount(0);
    expect(unknown).toEqual([]);
  });
}
