import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('New workbook clears imported filters and starts a fresh undo history', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  await page.locator('#sheet-file').setInputFiles({
    name: 'old.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Value\nOld,42\n'),
  });
  await expect(page.locator('#sheet-status')).toContainText('old · comma · UTF-8');

  await page.locator('#sheet-filter').evaluate((button: HTMLButtonElement) => button.click());
  await page.locator('.oo-dialog-input').fill('missing');
  await page.getByRole('dialog').getByRole('button', { name: 'Apply filter' }).click();
  await expect(page.locator('.oo-sheet-cell')).toHaveCount(0);

  await page.locator('#tblv-editor-host .gv-file').click();
  await page.locator('#tblv-new').click();
  await page.getByRole('dialog').getByRole('button', { name: 'New workbook' }).click();
  await expect(page.locator('.oo-sheet-cell')).toHaveCount(360);
  await expect(page.locator('#sheet-status')).not.toContainText('comma · UTF-8');

  await page.locator('#sheet-undo').click();
  await expect(page.locator('#sheet-status')).toContainText('workbook');
  await expect(page.locator('#sheet-wrap')).not.toContainText('Old');
});

test('a failed workbook open keeps the current workbook name and contents', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  await page.locator('#sheet-file').setInputFiles({
    name: 'good.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Value\nKeep me,42\n'),
  });
  await expect(page.locator('#sheet-status')).toContainText('good · comma · UTF-8');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="1"]')).toHaveText('42');

  await page.locator('#sheet-file').setInputFiles({
    name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{not json'),
  });
  await expect(page.getByRole('alert').last()).toContainText(/Unexpected token|JSON/);
  await expect(page.locator('#sheet-status')).toContainText('good · comma · UTF-8');
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="1"]')).toHaveText('42');
});
