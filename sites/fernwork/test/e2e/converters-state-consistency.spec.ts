import { test, expect } from '@playwright/test';
import { clickAndDownload, resetAppState } from './util';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('auto-detects every newly loaded table instead of reusing the first format', async ({ page }) => {
  await page.goto('/tools/converters#table-convert');
  const input = page.locator('#tc-drop input[type="file"]');

  await input.setInputFiles({
    name: 'first.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,amount\nFirst,1'),
  });
  await expect(page.locator('#tc-from')).toHaveValue('auto');

  await input.setInputFiles({
    name: 'second.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([{ name: 'Second', amount: 2 }])),
  });
  await expect(page.locator('#tc-from')).toHaveValue('auto');

  const result = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Convert & download' }).click(),
    'table-redetect',
  );
  expect(result.name).toBe('second.csv');
  expect(result.bytes.toString('utf8')).toBe('name,amount\nSecond,2\n');
});

test('a document preview follows its source and an error clears as soon as the source changes', async ({ page }) => {
  await page.goto('/tools/converters#documents');
  await page.selectOption('#doc-from', 'html');
  await page.selectOption('#doc-to', 'html');
  await page.fill('#doc-in', '<h1>First</h1>');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#doc-preview-box')).toBeVisible();
  await expect(page.locator('#doc-preview-box')).toContainText('First');

  await page.fill('#doc-in', '<h1>Second</h1>');
  await expect(page.locator('#doc-preview-box')).toContainText('Second');
  await expect(page.locator('#doc-preview-box')).not.toContainText('First');

  await page.fill('#doc-in', '');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#doc-error')).toContainText('Enter some content first');
  await page.fill('#doc-in', '<h1>Valid again</h1>');
  await expect(page.locator('#doc-error')).toBeHidden();
});
