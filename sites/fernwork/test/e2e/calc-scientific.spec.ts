import { expect, test, type Page } from '@playwright/test';
import { resetAppState } from './util';

async function result(page: Page) {
  return page.locator('#calc-results .calc-result-value').first();
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');
});

test('switches trigonometry between radians and degrees', async ({ page }) => {
  const query = page.locator('#calc-query');
  await expect(page.locator('[data-angle-mode="rad"]')).toHaveAttribute('aria-pressed', 'true');
  await query.fill('sin(pi)');
  await query.press('Enter');
  await expect(await result(page)).toHaveText('0');

  await page.locator('[data-angle-mode="deg"]').click();
  await expect(page.locator('[data-angle-mode="deg"]')).toHaveAttribute('aria-pressed', 'true');
  await query.fill('sin(180)');
  await query.press('Enter');
  await expect(await result(page)).toHaveText('0');
  await query.fill('asin(1)');
  await query.press('Enter');
  await expect(await result(page)).toHaveText('90');
  await query.fill('tan(90)');
  await query.press('Enter');
  await expect(await result(page)).toContainText('Tangent is undefined');
});

test('inserts discoverable scientific functions at the cursor', async ({ page }) => {
  // Calc Paper: the keypad panel (with the scientific keys) is switched on from the frame bar on wide screens.
  await page.locator('#calc-keypad-toggle').click();
  const query = page.locator('#calc-query');
  await query.fill('2+');
  await page.locator('#calc-scientific-grid [data-insert="sqrt("]').click();
  await expect(query).toHaveValue('2+sqrt(');
  await expect(page.locator('#calc-scientific-grid .calc-scientific-key')).toHaveCount(22);
});
