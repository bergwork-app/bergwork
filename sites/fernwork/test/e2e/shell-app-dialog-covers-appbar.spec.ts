import { test, expect } from '@playwright/test';

// A modal app dialog (assets/dialog.js: ooConfirm/ooAlert/ooPrompt) covers the app bar as well: while it is open,
// a tap on the switcher, search or ⋯ must not open another layer above it.

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

test('the confirm dialog scrim covers the app bar', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/text-tools#json');
  await page.evaluate(async () => {
    const modulePath = '/assets/dialog.js';
    const { ooConfirm } = await import(modulePath);
    (window as unknown as { __answer: Promise<boolean> }).__answer = ooConfirm({ title: 'Reset?', message: 'Sure?', confirmLabel: 'Reset' });
  });
  await expect(page.locator('.oo-dialog-overlay.is-open')).toBeVisible();
  const hit = await page.evaluate(() => {
    const r = document.querySelector('#fw-switcher')!.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.oo-dialog-overlay') != null;
  });
  expect(hit).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.oo-dialog-overlay')).toHaveCount(0);
});
