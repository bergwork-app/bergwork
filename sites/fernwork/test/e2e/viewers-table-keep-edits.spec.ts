import { test, expect, type Page } from '@playwright/test';

// Edits in Tables / Sheets were lost without a word: a reload or a visit to another tool restored the file as it was
// opened, and opening another file replaced the edited one. The edited workbook is now kept in this browser (it
// replaces the stored original), and an open asks before it discards changes that were not exported.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers#table');
  await expect(page.locator('#tab-table .oo-sheet')).toBeVisible();
});

const cell = (page: Page, r: number, c: number) => page.locator(`#tab-table .oo-sheet-cell[data-row="${r}"][data-col="${c}"]`);
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text, 'latin1') });

async function edit(page: Page, r: number, c: number, text: string) {
  await cell(page, r, c).click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(cell(page, r, c)).toHaveText(text);
}

test('an edited table is still edited after a reload, with its name and CSV dialect', async ({ page }) => {
  await page.locator('#sheet-file').setInputFiles(csv('kunden.csv', 'Name;Stadt\r\nJürgen;Köln\r\n'));
  await expect(cell(page, 0, 1)).toHaveText('Köln');
  await edit(page, 0, 1, 'Ulm');
  await page.waitForTimeout(1500); // the edit is stored after a short pause
  await page.reload();
  await expect(cell(page, 0, 1)).toHaveText('Ulm');
  await expect(cell(page, 0, 0)).toHaveText('Jürgen');
  await expect(page.locator('#tblv-name')).toHaveText('kunden');
  await page.locator('#tab-table [data-export]').click();
  const download = page.waitForEvent('download');
  await page.locator('#tblv-export-csv').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('kunden.csv');
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString('utf8')).toBe('﻿Name;Stadt\r\nJürgen;Ulm\r\n');
});

test('opening another file asks before it discards unsaved edits', async ({ page }) => {
  await page.locator('#sheet-file').setInputFiles(csv('a.csv', 'x,y\n1,2\n'));
  await edit(page, 0, 0, '42');
  await page.locator('#sheet-file').setInputFiles(csv('b.csv', 'x,y\n7,8\n'));
  const dialog = page.getByRole('dialog').filter({ hasText: 'Discard changes?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0); // the dialog fades out for 140 ms before it leaves the page
  await expect(cell(page, 0, 0)).toHaveText('42');
  await page.locator('#sheet-file').setInputFiles(csv('b.csv', 'x,y\n7,8\n'));
  await dialog.getByRole('button', { name: 'Discard and open' }).click();
  await expect(cell(page, 0, 0)).toHaveText('7');
  // A file opened without edits in between does not ask.
  await page.locator('#sheet-file').setInputFiles(csv('c.csv', 'x,y\n5,6\n'));
  await expect(cell(page, 0, 0)).toHaveText('5');
  await expect(dialog).toHaveCount(0);
});
