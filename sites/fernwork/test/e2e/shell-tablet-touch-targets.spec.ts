import { test, expect } from '@playwright/test';

// On touch tablets the rail and the app bar stay visible (≥ 768 px): their controls must be 44 px touch targets,
// and keyboard hints (⌘K, ⏎ Open) are not shown to touch users.

test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

test('rail items, switcher and search pill are 44 px tall on a touch tablet', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/converters#image');
  await expect(page.locator('.fw-rail')).toBeVisible();
  const heights = await page.locator('.fw-rail__item, #fw-switcher, #fw-cmdpill').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThanOrEqual(13);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  await expect(page.locator('#fw-cmdpill .fw-kbd')).toBeHidden();

  await page.locator('#fw-cmdpill').tap();
  const bar = page.getByRole('dialog', { name: 'Search tools' });
  await page.keyboard.type('merge');
  await expect(bar.locator('.fw-cmd__item[aria-selected="true"]')).toBeVisible();
  await expect(bar.locator('.fw-cmd__item[aria-selected="true"] .fw-cmd__enter')).toBeHidden();
});

test('the home file chooser shows no Enter hint on touch', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/');
  await page.locator('#home-drop input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
  const chooser = page.getByRole('dialog', { name: /Choose a tool for img-red\.png/ });
  await expect(chooser).toBeVisible();
  await expect(chooser.locator('.fw-veil__action.is-default')).toBeVisible();
  await expect(chooser.locator('.fw-veil__action.is-default .fw-kbd')).toBeHidden();
});
