import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Units in the calculator work the way people write them: "5 ft 3 in to cm", "1h 30min", "5 ft + 3". While typing,
// a valid expression previews its value and an unfinished one never shows an error. A quantity offers one-tap
// conversions. The unit converter's quick conversion reads the same spellings (Zoll, kmh, Std, →, =).

test.describe('Calculator units', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/calculator#calculate');
    await expect(page.locator('#calc-status')).not.toContainText('Loading');
  });

  test('previews while typing, evaluates with units and converts with one tap', async ({ page }) => {
    const query = page.locator('#calc-query');
    const results = page.locator('#calc-results');
    await query.pressSequentially('5 ft 3 in to cm');
    await expect(results.locator('.calc-result-row--preview')).toHaveText('= 160.02 cm');
    await query.press('Enter');
    await expect(results.locator('.calc-result-value').first()).toHaveText('160.02 cm');
    await results.getByRole('button', { name: 'Convert to in' }).click();
    await expect(query).toHaveValue('5 ft 3 in to in');
    await expect(results.locator('.calc-result-value').first()).toHaveText('63 in');
  });

  test('an unfinished expression never shows an error while typing', async ({ page }) => {
    const query = page.locator('#calc-query');
    const results = page.locator('#calc-results');
    for (const key of '5 kg + 3') {
      await query.press(key === ' ' ? 'Space' : key);
      await page.waitForTimeout(60);
      await expect(results.locator('.calc-result-row--error')).toHaveCount(0);
    }
    await expect(results.locator('.calc-result-row--preview')).toHaveText('= 8 kg');
  });

  test('a bare number takes the unit next to it and durations read as clock time', async ({ page }) => {
    const query = page.locator('#calc-query');
    const results = page.locator('#calc-results');
    await query.fill('5 ft + 3');
    await query.press('Enter');
    await expect(results.locator('.calc-result-value').first()).toHaveText('8 ft');
    await expect(results.locator('.calc-unit-note')).toHaveText('3 read as ft');
    await query.fill('30 min + 2 h');
    await query.press('Enter');
    await expect(results.locator('.calc-result-value').first()).toHaveText('150 min');
    await expect(results.locator('.calc-unit-note')).toHaveText('= 2 h 30 min');
  });

  test('units that do not fit say why in one sentence', async ({ page }) => {
    const query = page.locator('#calc-query');
    const results = page.locator('#calc-results');
    await query.fill('5 kg + 3 m');
    await query.press('Enter');
    await expect(results.locator('.calc-result-row--error')).toContainText('kg (mass) and m (length) can’t be added or compared.');
    await query.fill('5 € to $');
    await query.press('Enter');
    await expect(results.locator('.calc-result-row--error')).toContainText('without exchange rates');
  });

  test('plain maths is unchanged', async ({ page }) => {
    const query = page.locator('#calc-query');
    const results = page.locator('#calc-results');
    for (const [input, output] of [['sin(30 deg)', '0.5'], ['min(3, 5)', '3'], ['2^100', '1267650600228229401496703205376'], ['10 % of 50', '5']]) {
      await query.fill(input);
      await query.press('Enter');
      await expect(results.locator('.calc-result-value').first()).toHaveText(output);
    }
  });
});

test('unit converter quick conversion reads the calculator spellings', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/unit-converter#length');
  const query = page.locator('#unit-query-length');
  await query.fill('5 Zoll → cm');
  await query.press('Enter');
  await expect(page.locator('#unit-query-result-length')).toHaveText('= 12.7 cm');
  await page.goto('/tools/unit-converter#time');
  await page.locator('#unit-query-time').fill('2 Std = min');
  await page.locator('#unit-query-time').press('Enter');
  await expect(page.locator('#unit-query-result-time')).toHaveText('= 120 min');
});
