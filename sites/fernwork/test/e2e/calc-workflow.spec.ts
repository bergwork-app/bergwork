import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');
});

test('supports Enter and Ans, and repeated Evaluate keeps the same result', async ({ page }) => {
  const query = page.locator('#calc-query');
  const result = page.locator('#calc-results .calc-result-value').first();
  await query.fill('2+3');
  await query.press('Enter');
  await expect(result).toHaveText('5');

  await query.fill('ans*4');
  await query.press('Enter');
  await expect(result).toHaveText('20');

  await query.fill('10/4');
  const evaluateButton = page.locator('#calc-evaluate');
  for (let click = 0; click < 3; click++) {
    await evaluateButton.click();
    await expect(result).toHaveText('2.5');
  }
  await query.press('Enter');
  await expect(result).toHaveText('2.5');
  await expect(page.locator('.calc-history-item')).toHaveCount(3);
  await expect(page.locator('#calc-history')).not.toContainText('Ans /');
});

test('picking a history entry shows that entry and its result', async ({ page }) => {
  const query = page.locator('#calc-query');
  const result = page.locator('#calc-results .calc-result-value').first();
  await query.fill('2*3');
  await query.press('Enter');
  await query.fill('10/4');
  await query.press('Enter');
  await expect(result).toHaveText('2.5');

  await page.getByRole('button', { name: 'Use 2*3' }).click();
  await expect(query).toHaveValue('2*3');
  await expect(result).toHaveText('6');
  await expect(page.locator('#calc-mobile-result')).toHaveText('= 6');

  await query.fill('7+1');
  await expect(page.locator('#calc-mobile-result')).toHaveText('');
});

test('provides editing, percent, factorial and memory controls', async ({ page }) => {
  // Calc Paper: the keypad panel is switched on from the frame bar on wide screens.
  await page.locator('#calc-keypad-toggle').click();
  await expect(page.locator('#calc-keypad')).toBeVisible();
  const query = page.locator('#calc-query');
  const result = page.locator('#calc-results .calc-result-value').first();
  await query.fill('123');
  await query.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(2, 2));
  await query.dispatchEvent('keyup');
  await page.getByRole('button', { name: 'Backspace' }).click();
  await expect(query).toHaveValue('13');

  await query.fill('200+10');
  await page.locator('[data-insert="%"]').click();
  await page.locator('[data-action="evaluate"]').click();
  await expect(result).toHaveText('220');

  await query.fill('10');
  await query.press('Enter');
  await page.getByTitle('Add result to memory').click();
  await page.getByRole('button', { name: 'Clear expression and result' }).click();
  await page.getByTitle('Recall memory').click();
  await expect(query).toHaveValue('10');
  await page.getByTitle('Clear memory').click();
  await expect(page.locator('#calc-memory-status')).toHaveText('Memory empty');

  await query.fill('5');
  await page.getByRole('button', { name: 'Toggle sign' }).click();
  await page.locator('[data-insert="!"]').click();
  await expect(query).toHaveValue('-(5)!');
});
