import { test, expect, Page } from '@playwright/test';

async function openCsv(page: Page, name: string, source: string) {
  await page.locator('#sheet-file').setInputFiles({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from(source),
  });
  await expect(page.getByRole('status').filter({ hasText: 'Workbook opened' })).toBeVisible();
}

test('opening another workbook clears the old filter and starts fresh undo history', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/tools/viewers#table');
  await openCsv(page, 'first.csv', 'name,value\nkeep,1\nhide,2\n');

  await page.getByRole('tab', { name: 'Data' }).click();
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.locator('.oo-dialog-input').fill('keep');
  await page.getByRole('button', { name: 'Apply filter' }).click();
  await expect(page.locator('.oo-sheet-cell[data-col="0"]')).toHaveCount(1);

  await openCsv(page, 'second.csv', 'name,value\nalpha,10\nbeta,20\n');
  await expect(page.locator('.oo-sheet-cell[data-col="0"]')).toHaveCount(2);
  await expect(page.locator('#sheet-status')).toContainText('second');

  await page.locator('#sheet-undo').click();
  await expect(page.locator('#sheet-status')).toContainText('second');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('alpha');
});

test('a failed workbook open keeps the previous workbook name and contents', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  await openCsv(page, 'working.csv', 'name,value\nstill here,42\n');

  await page.locator('#sheet-file').setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{not valid json'),
  });
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('#sheet-status')).toContainText('working');
  await expect(page.locator('#sheet-status')).not.toContainText('broken');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('still here');
});

test('a slower old workbook open cannot overwrite a newer file', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class DelayedWorker extends NativeWorker {
      postMessage(message: any, transfer: Transferable[]): void;
      postMessage(message: any, options?: StructuredSerializeOptions): void;
      postMessage(message: any, transferOrOptions: Transferable[] | StructuredSerializeOptions = []) {
        const send = () => {
          if (Array.isArray(transferOrOptions)) super.postMessage(message, transferOrOptions);
          else super.postMessage(message, transferOrOptions);
        };
        if (message?.buffer?.byteLength > 10_000) {
          setTimeout(send, 350);
          return;
        }
        send();
      }
    } as typeof Worker;
  });
  await page.goto('/tools/viewers#table');
  const slowRows = ['name,value', ...Array.from({ length: 5_000 }, (_, i) => `old ${i},${i}`)].join('\n');
  await page.locator('#sheet-file').setInputFiles({
    name: 'slow-old.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(slowRows),
  });
  await page.locator('#sheet-file').setInputFiles({
    name: 'newest.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,value\nnew result,7\n'),
  });

  await expect(page.locator('#sheet-status')).toContainText('newest');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('new result');
  await page.waitForTimeout(600);
  await expect(page.locator('#sheet-status')).toContainText('newest');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('new result');
});

async function useDecimalComma(page: Page) {
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.locator('#sheet-decimal').selectOption('comma');
  await page.getByRole('tab', { name: 'Home' }).click();
}

test.describe('with a German browser locale', () => {
  test.use({ locale: 'de-DE' });

  test('the browser locale alone keeps the decimal point (G5)', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    await openCsv(page, 'measurements.csv', 'amount;note\n1.125;a\n1,5;b\n-2,25;c\n');

    await page.locator('.oo-sheet th[data-col-head="0"]').click();
    await expect(page.locator('#sheet-selection-stats')).toContainText('sum 0.375');

    await page.getByRole('tab', { name: 'Home' }).click();
    await page.locator('#sheet-number-format').selectOption('number');
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('1.125');
    await expect(page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]')).toHaveText('1.5');
    await expect(page.locator('.oo-sheet-cell[data-row="2"][data-col="0"]')).toHaveText('-2.25');
  });

  test('with the explicit decimal-comma option, CSV decimals calculate correctly and numbers show a comma', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    await useDecimalComma(page);
    await openCsv(page, 'measurements.csv', 'amount;note\n1.125;a\n1,5;b\n-2,25;c\n');

    await page.locator('.oo-sheet th[data-col-head="0"]').click();
    await expect(page.locator('#sheet-selection-stats')).toContainText('sum 0,375');

    await page.getByRole('tab', { name: 'Home' }).click();
    await page.locator('#sheet-number-format').selectOption('number');
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('1,125');
    await expect(page.locator('.oo-sheet-cell[data-row="1"][data-col="0"]')).toHaveText('1,5');
    await expect(page.locator('.oo-sheet-cell[data-row="2"][data-col="0"]')).toHaveText('-2,25');

    await page.locator('.oo-sheet-cell[data-row="0"][data-col="1"]').click();
    await page.locator('#sheet-formula').fill('=SUM(A1:A3)');
    await page.locator('#sheet-formula').press('Enter');
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="1"]')).toHaveText('0.375');
  });
});

test('the decimal-comma option is remembered and works under an English locale too', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  await useDecimalComma(page);
  await page.reload();
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await expect(page.locator('#sheet-decimal')).toHaveValue('comma');
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').click();
  // "1,250" is 1.25 with the decimal comma and 1250 with the decimal point.
  await page.locator('#sheet-formula').fill('1,250');
  await page.locator('#sheet-formula').press('Enter');
  await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').click();
  await expect(page.locator('#sheet-selection-stats')).toContainText('sum 1,25 ·');
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.locator('#sheet-decimal').selectOption('point');
  await expect(page.locator('#sheet-selection-stats')).toContainText('sum 1,250 ·');
});
