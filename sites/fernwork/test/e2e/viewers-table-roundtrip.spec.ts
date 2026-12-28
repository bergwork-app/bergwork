import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fixturePath } from './util';

// Tables / Sheets promises "Open and edit CSV, Excel and ODS tables": what was opened and saved again must keep its
// data. A CSV keeps its delimiter and its umlauts (Excel reads a BOM'd UTF-8 file correctly, a plain one as ANSI); a
// workbook keeps its sheets, formulas, merged cells and dates; a new workbook saves what was typed, not the column
// letters. Fixtures: test/fixtures/tables (synthetic, written by LibreOffice).

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers#table');
  await expect(page.locator('#tab-table .oo-sheet')).toBeVisible();
});

const cell = (page: Page, r: number, c: number) => page.locator(`#tab-table .oo-sheet-cell[data-row="${r}"][data-col="${c}"]`);

async function exportAs(page: Page, format: string) {
  await page.locator('#tab-table [data-export]').click();
  const download = page.waitForEvent('download');
  await page.locator(`#tblv-export-${format}`).click();
  const file = await download;
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) chunks.push(Buffer.from(chunk));
  return { name: file.suggestedFilename(), bytes: Buffer.concat(chunks) };
}

async function typeInto(page: Page, r: number, c: number, text: string) {
  await cell(page, r, c).click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(cell(page, r, c)).toHaveText(text);
}

test('a German semicolon CSV saves with semicolons and readable umlauts', { tag: '@critical' }, async ({ page }) => {
  const source = Buffer.from('Name;Stadt;Betrag\r\nJürgen Weiß;Köln;12,50\r\nAnaïs;München;3,25\r\n', 'latin1');
  await page.locator('#sheet-file').setInputFiles({ name: 'kunden.csv', mimeType: 'text/csv', buffer: source });
  await expect(cell(page, 0, 0)).toHaveText('Jürgen Weiß');
  await typeInto(page, 1, 1, 'Düsseldorf');
  const { name, bytes } = await exportAs(page, 'csv');
  expect(name).toBe('kunden.csv');
  expect([...bytes.subarray(0, 3)], 'UTF-8 byte order mark, so Excel does not read it as ANSI').toEqual([0xef, 0xbb, 0xbf]);
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(3)).split(/\r?\n/).filter(Boolean);
  expect(lines).toEqual(['Name;Stadt;Betrag', 'Jürgen Weiß;Köln;12,50', 'Anaïs;Düsseldorf;3,25']);
});

test('a workbook keeps its sheets, formulas, merged title and dates when saved as XLSX', async ({ page }) => {
  await page.locator('#sheet-file').setInputFiles(fixturePath('tables/book.xlsx'));
  await expect(page.locator('#tab-table .oo-sheet-tab')).toHaveText(['Umsatz', 'Kunden']);
  // Rows and columns are the file's: row 1 is the merged title, as in Excel.
  await expect(page.locator('#tab-table .oo-sheet thead th[data-col-head="0"]')).toHaveText('A');
  await expect(cell(page, 0, 0)).toHaveText('Umsatz Quartal 3 – Bäckerei Müller');
  await expect(cell(page, 0, 0)).toHaveAttribute('colspan', '5');
  await expect(cell(page, 2, 0)).toHaveText('03/07/2026'); // the file's own date format (DD/MM/YYYY as LibreOffice wrote it)
  await expect(cell(page, 2, 4)).toHaveText('54.00');
  await expect(cell(page, 5, 4)).toHaveText('168.00');
  await typeInto(page, 3, 2, '100');

  const { name, bytes } = await exportAs(page, 'xlsx');
  expect(name).toBe('book.xlsx');
  const zip = await JSZip.loadAsync(bytes);
  const book = await zip.file('xl/workbook.xml')!.async('string');
  expect([...book.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1])).toEqual(['Umsatz', 'Kunden']);
  const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  const xmlCell = (ref: string) => sheet.match(new RegExp(`<c r="${ref}"[^>]*?(?:/>|>.*?</c>)`))?.[0] || '';
  expect(sheet).toContain('<mergeCell ref="A1:E1"/>');
  expect(xmlCell('E3'), 'formula kept').toContain('<f>C3*D3</f>');
  expect(xmlCell('E6'), 'formula kept').toContain('<f>SUM(E3:E5)</f>');
  expect(xmlCell('C4'), 'edited value is a number').toMatch(/<v>100<\/v>/);
  expect(xmlCell('C4')).not.toContain('t="s"');
  expect(xmlCell('A3'), 'a date stays a date serial, not text').toMatch(/<v>46206<\/v>/);
  // Row 1 is the file's title row, not a row of column letters.
  const strings = await zip.file('xl/sharedStrings.xml')?.async('string') || '';
  expect(xmlCell('A1') + strings).toContain('Umsatz Quartal 3 – Bäckerei Müller');
  expect(xmlCell('B1')).toBe('');
});

test('an ODS workbook opens with both sheets and its postcode keeps the leading zero', async ({ page }) => {
  await page.locator('#sheet-file').setInputFiles(fixturePath('tables/book.ods'));
  await expect(page.locator('#tab-table .oo-sheet-tab')).toHaveText(['Umsatz', 'Kunden']);
  await expect(cell(page, 4, 1)).toHaveText('Käsekuchen (Stück)');
  await page.locator('#tab-table .oo-sheet-tab', { hasText: 'Kunden' }).click();
  await expect(cell(page, 1, 2)).toHaveText('01067');
  const { name, bytes } = await exportAs(page, 'ods');
  expect(name).toBe('book.ods');
  const zip = await JSZip.loadAsync(bytes);
  const content = await zip.file('content.xml')!.async('string');
  expect(content).toContain('table:name="Umsatz"');
  expect(content).toContain('table:name="Kunden"');
  expect(content).toContain('01067');
  expect(content, 'dates stay dates').toContain('office:date-value="2026-07-03');
  expect(content, 'merged title').toContain('table:number-columns-spanned="5"');
  expect(content, 'formula kept').toContain('of:=[.C3]*[.D3]');
});

test('a new workbook saves what was typed, not the column letters', async ({ page }) => {
  await typeInto(page, 0, 0, 'Artikel');
  await typeInto(page, 0, 1, 'Preis');
  await typeInto(page, 1, 0, 'Brot');
  await typeInto(page, 1, 1, '2.5');
  const { bytes } = await exportAs(page, 'csv');
  const text = new TextDecoder().decode(bytes).replace(/^﻿/, '');
  expect(text.split(/\r?\n/).filter((line) => line.replace(/,/g, ''))).toEqual(['Artikel,Preis', 'Brot,2.5']);
});
