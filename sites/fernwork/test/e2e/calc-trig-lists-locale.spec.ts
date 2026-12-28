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

test('trigonometry gives exact-looking results and keeps working for a whole session', async ({ page }) => {
  await expect(await calculate(page, 'sin(pi/6)')).toHaveText('0.5');
  await expect(await calculate(page, 'sin(1)')).toHaveText(/^0\.84147098480/);
  await expect(await calculate(page, 'cos(pi/3)')).toHaveText('0.5');
  await expect(await calculate(page, '4.5*sin(pi/6)')).toHaveText('2.25');
  await expect(await calculate(page, 'cos(2)')).toHaveText(/^-0\.41614683654/);
  await expect(await calculate(page, 'tan(pi/4)')).toHaveText('1');
  const started = Date.now();
  await expect(await calculate(page, 'asin(0.5)')).toHaveText(/^0\.52359877559/);
  await expect(await calculate(page, 'acos(0.3)')).toHaveText(/^1\.26610367277/);
  await expect(await calculate(page, 'atan(2)')).toHaveText(/^1\.10714871779/);
  expect(Date.now() - started).toBeLessThan(5_000);
  await expect(await calculate(page, 'sqrt(2)')).toHaveText('1.4142135623731');
  await expect(await calculate(page, 'sin(pi)')).toHaveText('0');
  await expect(await calculate(page, 'cot(pi/4)')).toHaveText('1');
  // Large integers stay exact in the same session.
  await expect(await calculate(page, '2^100')).toHaveText('1267650600228229401496703205376');
});

test('degree mode trigonometry works after radians in the same session', async ({ page }) => {
  await expect(await calculate(page, 'sin(pi/6)')).toHaveText('0.5');
  await expect(await calculate(page, 'sin(30°)')).toHaveText('0.5');
  await expect(await calculate(page, 'cos(60 deg)')).toHaveText('0.5');
  await expect(await calculate(page, 'tan(90°)')).toContainText('Tangent is undefined');
  await page.locator('[data-angle-mode="deg"]').click();
  await expect(await calculate(page, 'sin(30)')).toHaveText('0.5');
  await expect(await calculate(page, 'asin(0.5)')).toHaveText('30');
  await expect(await calculate(page, 'sec(60)')).toHaveText('2');
  await page.locator('[data-angle-mode="rad"]').click();
  await expect(await calculate(page, 'sin(1)')).toHaveText(/^0\.84147098480/);
});

test('commas inside brackets separate vector and matrix elements', async ({ page }) => {
  await expect(await calculate(page, '[1, 2] + [3, 4]')).toHaveText('[4, 6]');
  await expect(await calculate(page, '[1,2;3,4] * 2')).toHaveText('[[2, 4], [6, 8]]');
  await expect(await calculate(page, 'det([1,2;3,4])')).toHaveText('-2');
  await expect(await calculate(page, 'max(1, 5)')).toHaveText('5');
});

test.describe('with a German browser locale', () => {
  test.use({ locale: 'de-DE' });

  test('still uses a decimal point by default', async ({ page }) => {
    await expect(await calculate(page, '1.000 * 2')).toHaveText('2');
    await expect(await calculate(page, '1.5 * 2')).toHaveText('3');
    await expect(await calculate(page, '[1,2;3,4] * 2')).toHaveText('[[2, 4], [6, 8]]');
  });

  test('reads 1.000 as one thousand only after switching to decimal commas', async ({ page }) => {
    await page.locator('[data-decimal-separator=","]').click();
    await expect(page.locator('[data-decimal-separator=","]')).toHaveAttribute('aria-pressed', 'true');
    await expect(await calculate(page, '1.000 * 2')).toHaveText('2000');
    await expect(await calculate(page, '1.000,25 + 1')).toHaveText('1001.25');
    await expect(await calculate(page, '1,5 + 1')).toHaveText('2.5');
    await expect(await calculate(page, '[1,2;3,4] * 2')).toHaveText('[[2, 4], [6, 8]]');
    await expect(await calculate(page, 'sin(pi/6)')).toHaveText('0.5');
    expect(await page.evaluate(() => localStorage.getItem('fernwork_calculator_decimal'))).toContain(',');
  });
});
