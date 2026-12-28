import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('keeps the expression ahead of the keypad with touch-sized controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');

  const queryBox = await page.locator('#calc-query').boundingBox();
  const keypadBox = await page.locator('#calc-keypad').boundingBox();
  expect(queryBox?.y).toBeLessThan(keypadBox?.y || 0);
  await expect(page.locator('.calc-key').first()).toHaveCSS('min-height', '44px');
  await expect(page.locator('#calc-mobile-display')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  await page.locator('#calc-query').click();
  await page.locator('.calc-key[data-insert="7"]').click();
  await expect(page.locator('#calc-query')).toHaveValue('7');
  expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('calc-query');
});

test('uses a compact six-column keypad in phone landscape', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('.calc-key').first()).toHaveCSS('min-height', '44px');
  const columns = await page.locator('#calc-keypad').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
  expect(columns).toBe(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
