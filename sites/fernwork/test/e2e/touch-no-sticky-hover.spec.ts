import { test, expect, type Page } from '@playwright/test';

// On touch screens a tapped control must not keep its hover look ("sticky hover"): kit and legacy hover styles
// apply only on hover-capable pointers; tap feedback stays on :active.

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

const bg = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);

test('a tapped kit button and the app-bar ⋯ button do not keep a hover background', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/text-tools#json');
  const btn = '#tab-json .fw-btn:not(.fw-btn--primary)';
  const before = await bg(page, btn);
  await page.locator(btn).first().tap();
  await page.waitForTimeout(300);
  expect(await bg(page, btn)).toBe(before);

  const more = page.locator('#fw-more');
  const moreBefore = await bg(page, '#fw-more');
  await more.tap();
  await expect(page.getByRole('menu', { name: 'Settings and more' })).toBeVisible();
  await more.tap();
  await expect(page.getByRole('menu', { name: 'Settings and more' })).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await bg(page, '#fw-more')).toBe(moreBefore);
});
