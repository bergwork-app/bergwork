import { expect, test, type Page } from '@playwright/test';
import { resetAppState } from './util';

async function calculate(page: Page, expression: string) {
  await page.locator('#calc-query').fill(expression);
  await page.locator('#calc-evaluate').click();
  return page.locator('#calc-results .calc-result-value').first();
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#calculate');
  await expect(page.locator('#calc-status')).toHaveText('Ready');
});

test('uses calculator semantics for logarithms, angles and invalid domains', async ({ page }) => {
  await expect(await calculate(page, 'log(100)')).toHaveText('2');
  await expect(await calculate(page, 'ln(100)')).toHaveText(/^4\.605170185988/);
  await expect(await calculate(page, 'sin(180°)')).toHaveText('0');
  await expect(await calculate(page, 'sin(180 deg)')).toHaveText('0');
  await expect(await calculate(page, 'tan(90°)')).toContainText('Tangent is undefined');
  await expect(await calculate(page, '1/0')).toContainText('not finite');
});

test('keeps large integer calculations exact', async ({ page }) => {
  await expect(await calculate(page, '2^100')).toHaveText('1267650600228229401496703205376');
  await expect(await calculate(page, '100!')).toHaveText(
    '93326215443944152681699238856266700490715968264381621468592963895217599993229915608941463976156518286253697920827223758251185210916864000000000000000000000000',
  );
  const factorial171 = await (await calculate(page, '171!')).innerText();
  expect(factorial171).not.toBe('Infinity');
  expect(factorial171).toHaveLength(310);
});

test('accepts decimal comma and common grouping separators', async ({ page }) => {
  await expect(await calculate(page, '1,5 + 2,5')).toHaveText('4');
  await expect(await calculate(page, '1,000 + 2')).toHaveText('1002');
  await expect(await calculate(page, '1.234,56 + 2')).toHaveText('1236.56');
  await expect(await calculate(page, '1 000 + 2')).toHaveText('1002');
  await expect(await calculate(page, 'max(1, 5)')).toHaveText('5');
});

test.describe('with decimal commas switched on', () => {
  test('reads a dot before three digits as grouping, other single dots as decimals, and prints results with a dot', async ({ page }) => {
    await page.locator('[data-decimal-separator=","]').click();
    await expect(await calculate(page, '1.000 * 2')).toHaveText('2000');
    await expect(await calculate(page, '1.125 * 2')).toHaveText('2250');
    await expect(await calculate(page, '1.5 * 2')).toHaveText('3');
    await expect(await calculate(page, '1,5 + 1')).toHaveText('2.5');
    await expect(await calculate(page, '1/8')).toHaveText('0.125');
    await expect(await calculate(page, '1.234.567 + 1')).toHaveText('1234568');
    await expect(await calculate(page, '1.234,5 + 1')).toHaveText('1235.5');
  });
});
