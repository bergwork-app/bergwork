import { expect, test, type Page } from '@playwright/test';
import { resetAppState } from './util';

async function setCell(page: Page, row: number, col: number, value: string) {
  await page.locator(`.oo-sheet-cell[data-row="${row}"][data-col="${col}"]`).click();
  await page.locator('#sheet-formula').fill(value);
  await page.locator('#sheet-formula').press('Enter');
  await page.locator(`.oo-sheet-cell[data-row="${row}"][data-col="${Math.min(col + 1, 11)}"]`).click();
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/viewers#table');
});

test.describe('with a German browser locale', () => {
  test.use({ locale: 'de-DE' });

  test('keeps the decimal point when only the browser locale is German (G5)', async ({ page }) => {
    await setCell(page, 0, 0, '1.5');
    await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').click();
    await expect(page.locator('#sheet-selection-stats')).toContainText('sum 1.5');
    await setCell(page, 1, 0, '1125.5');
    await page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]').click();
    await page.locator('#sheet-number-format').selectOption('number');
    await expect(page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]')).toHaveText('1125.5');
  });

  test('with the explicit decimal-comma option uses decimal-comma values consistently in cells, summaries and formulas', async ({ page }) => {
    await page.getByRole('tab', { name: 'View', exact: true }).click();
    await page.locator('#sheet-decimal').selectOption('comma');
    await page.getByRole('tab', { name: 'Home' }).click();
    await setCell(page, 0, 0, '1,5');
    await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').click();
    await expect(page.locator('#sheet-selection-stats')).toContainText('sum 1,5');

    await setCell(page, 1, 0, '=A1*2');
    await expect(page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]')).toHaveText('3');

    await setCell(page, 2, 0, '=1,5+1');
    await expect(page.locator('.oo-sheet-cell[data-row="2"][data-col="0"]')).toHaveText('2.5');

    await setCell(page, 3, 0, '=SUM(1,5;2,5)');
    await expect(page.locator('.oo-sheet-cell[data-row="3"][data-col="0"]')).toHaveText('4');

    await setCell(page, 4, 0, '=1.125+1');
    await expect(page.locator('.oo-sheet-cell[data-row="4"][data-col="0"]')).toHaveText('2.125');
    await page.locator('.oo-sheet-cell[data-row="4"][data-col="0"]').click();
    await expect(page.locator('#sheet-selection-stats')).toContainText('sum 2,125');

    await setCell(page, 5, 0, '1125.5');
    await page.locator('.oo-sheet-cell[data-row="5"][data-col="0"]').click();
    await page.locator('#sheet-number-format').selectOption('number');
    await expect(page.locator('.oo-sheet-cell[data-row="5"][data-col="0"]')).toHaveText('1125,5');
    const ownOutput = await page.locator('.oo-sheet-cell[data-row="5"][data-col="0"]').innerText();
    await setCell(page, 6, 0, ownOutput);
    await setCell(page, 7, 0, '=A7+0.5');
    await expect(page.locator('.oo-sheet-cell[data-row="7"][data-col="0"]')).toHaveText('1126');
  });
});

// Excel's precedence (OFFICE-D1, Rückmeldung 2026-11-06): ^ groups left to right and a leading minus binds tighter than ^,
// so formulas of an opened Excel file give Excel's results.
test('evaluates exponentiation, negative operands and invalid arithmetic correctly', async ({ page }) => {
  await setCell(page, 0, 0, '=2^3^2');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('64');

  await setCell(page, 1, 0, '=2*-3');
  await expect(page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]')).toHaveText('-6');

  await setCell(page, 2, 0, '=2^-3');
  await expect(page.locator('.oo-sheet-cell[data-row="2"][data-col="0"]')).toHaveText('0.125');

  await setCell(page, 3, 0, '=-2^2');
  await expect(page.locator('.oo-sheet-cell[data-row="3"][data-col="0"]')).toHaveText('4');

  await setCell(page, 4, 0, '=1/0');
  await expect(page.locator('.oo-sheet-cell[data-row="4"][data-col="0"]')).toHaveText('#ERR');
});

test('percent format follows spreadsheet semantics around one hundred percent', async ({ page }) => {
  await setCell(page, 0, 0, '1');
  await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').click();
  await page.locator('#sheet-number-format').selectOption('percent');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('100%');

  await setCell(page, 1, 0, '2');
  await page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]').click();
  await page.locator('#sheet-number-format').selectOption('percent');
  await expect(page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]')).toHaveText('200%');

  await setCell(page, 2, 0, '0.02');
  await page.locator('.oo-sheet-cell[data-row="2"][data-col="0"]').click();
  await page.locator('#sheet-number-format').selectOption('percent');
  await expect(page.locator('.oo-sheet-cell[data-row="2"][data-col="0"]')).toHaveText('2%');
});
