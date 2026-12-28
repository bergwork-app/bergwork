// F24 (mobile round 2, interne Notiz form-multiline-auto-size-huge): a multiline text field with an automatic font
// size (DA "/Helv 0 Tf") whose picture was drawn at the height of the box (pdf-lib draws an empty multiline field at
// 87 pt in a 100 pt field) showed the typing at that size: one giant letter. PDFium regenerates the field at 12 pt
// at most on the first edit (and Acrobat starts at 12 pt), so typing shows that size.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

async function makeForm(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const form = pdf.getForm();
  page.drawText('Vorname', { x: 50, y: 746, size: 12, font });
  form.createTextField('vorname').addToPage(page, { x: 160, y: 740, width: 330, height: 22 });
  page.drawText('Bemerkung', { x: 50, y: 680, size: 12, font });
  const note = form.createTextField('bemerkung');
  note.enableMultiline();
  note.addToPage(page, { x: 160, y: 590, width: 330, height: 100 });
  // A true automatic size: pdf-lib itself writes the size it computed ("87 Tf"), so set the DA afterwards.
  for (const field of [form.getTextField('vorname'), note]) field.acroField.setDefaultAppearance('/Helv 0 Tf 0 g');
  writeFileSync(path, await pdf.save({ updateFieldAppearances: false }));
}

async function openForm(page: Page, path: string, baseURL: string) {
  await page.addInitScript(() => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('fw-consent-dismissed', '1'); } catch {}
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
  });
  await page.setViewportSize({ width: 1200, height: 1000 });
  await page.goto(`${baseURL}/tools/pdf-tools#document`);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

// Font size of the field's editing box in page points (CSS px / zoom).
async function pointSize(field: Locator) {
  return field.evaluate((node) => {
    const sheet = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
    return Number.parseFloat(getComputedStyle(node).fontSize) / (sheet.width / 595);
  });
}

test('an auto-size multiline field types at a readable size, not the height of the field', async ({ page, baseURL }, info) => {
  const file = info.outputPath('multiline.pdf');
  await makeForm(file);
  await openForm(page, file, baseURL!);
  const note = page.getByRole('textbox', { name: 'bemerkung' });
  await expect(note).toBeVisible({ timeout: 30_000 });
  await note.click();
  await expect(note).toBeFocused();
  await page.keyboard.type('Zeile eins');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Zeile zwei');
  await expect.poll(() => pointSize(note)).toBeLessThanOrEqual(12.5);
  // Leaving the field keeps the size (the field's picture is drawn with it).
  await page.getByRole('textbox', { name: 'vorname' }).click();
  await note.click();
  await expect(note).toBeFocused();
  await expect.poll(() => pointSize(note)).toBeLessThanOrEqual(12.5);
  await expect(note).toHaveValue('Zeile eins\nZeile zwei');
});
