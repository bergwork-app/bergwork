// The file holds the last change in every case: saved right after typing, worked on right after Save, undone, saved again.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

const GATE = 'The gate is closed';
const MILL = 'The mill is open';

/** Opens two lines in Edit PDF. */
async function open(page: Page) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([595, 842]);
  sheet.drawText(GATE, { x: 60, y: 740, size: 14, font });
  sheet.drawText(MILL, { x: 60, y: 700, size: 14, font });
  const fixture = test.info().outputPath('two-lines.pdf');
  writeFileSync(fixture, await pdf.save());
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
}

async function type(page: Page, line: string, added: string) {
  const box = page.locator(`.oo-pdf-textbox[data-source-text="${line}"]`).first();
  await expect(box).toBeVisible({ timeout: 30_000 });
  await box.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(added);
}

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

async function save(page: Page, name: string) {
  const download = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = test.info().outputPath(`${name}.pdf`);
  await (await download).saveAs(saved);
  return execFileSync('pdftotext', [saved, '-'], { encoding: 'utf8' }).split('\n').map(row => row.trim()).filter(Boolean).sort();
}

test.beforeEach(() => test.setTimeout(120_000));
test.afterEach(async ({ page }) => { await expect(page.getByRole('alert')).toHaveCount(0); });

test('Save right after the last key, the line still open: the file holds it', async ({ page }) => {
  await open(page);
  await type(page, GATE, ' today');
  expect(await save(page, 'typed')).toEqual([`${GATE} today`, MILL]);
});

test('worked on right after Save: every file holds the last change', async ({ page }) => {
  await open(page);
  await type(page, GATE, ' today');
  await page.keyboard.press('Control+Enter');
  expect(await save(page, 'one')).toEqual([`${GATE} today`, MILL]);

  // Undo at once.
  await page.keyboard.press('Control+z');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(1);
  expect(await save(page, 'undone')).toEqual([GATE, MILL]);

  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(2);
  expect(await save(page, 'redone')).toEqual([`${GATE} today`, MILL]);

  // The same line once more, and saved with the next key press.
  await type(page, GATE, ' too');
  expect(await save(page, 'again')).toEqual([`${GATE} today too`, MILL]);
});

test('two changes one after the other and Save at once: both are in the file', { tag: '@critical' }, async ({ page }) => {
  await open(page);
  await type(page, GATE, ' today');
  await page.keyboard.press('Control+Enter');
  await type(page, MILL, ' now');
  expect(await save(page, 'both')).toEqual([`${GATE} today`, `${MILL} now`]);
});
