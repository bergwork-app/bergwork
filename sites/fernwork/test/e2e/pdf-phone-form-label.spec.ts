// F08/F29 and F24 on a phone (interne Notiz phone-form-field-with-label): a focused form field was zoomed to
// readable text and centred, which cut its label ("Vorname") off at the left; now the field keeps the label all the
// room readable text leaves; an automatic-size multiline field was
// measured with its old 87 pt picture at the focus, so it was not zoomed and its typing showed at 7–11 px.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

test.use({ viewport: { width: 412, height: 786 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

// Labels at x 50 pt, fields at x 160 pt (as the Android walk's form).
async function form(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const fields = pdf.getForm();
  page.drawText('Vorname', { x: 50, y: 746, size: 12, font });
  fields.createTextField('vorname').addToPage(page, { x: 160, y: 740, width: 330, height: 22 });
  page.drawText('Bemerkung', { x: 50, y: 680, size: 12, font });
  const note = fields.createTextField('bemerkung');
  note.enableMultiline();
  note.addToPage(page, { x: 160, y: 590, width: 330, height: 100 });
  for (const field of fields.getFields()) (field.acroField as any).setDefaultAppearance('/Helv 0 Tf 0 g');
  writeFileSync(path, await pdf.save({ updateFieldAppearances: false }));
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

// Where the field's label starts on screen: 110 pt left of the field at the current zoom.
const labelLeft = (page: Page, name: string) => page.evaluate((field) => {
  const node = document.querySelector(`[data-field-name="${field}"]`)!;
  const sheet = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
  return node.getBoundingClientRect().left - 110 * (sheet.width / 595);
}, name);

test('a focused field on a phone shows its label beside it', async ({ page }, info) => {
  const file = info.outputPath('form.pdf');
  await form(file);
  await open(page, file);
  const field = page.locator('[data-field-name=vorname]');
  await expect(field).toBeAttached({ timeout: 30_000 });
  await field.tap();
  await expect(field).toBeFocused();
  await page.keyboard.type('Max');
  await expect.poll(() => field.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  // Readable text first (16 px): the 330 pt field then takes most of the width, the label gets all that is left: the
  // field stands at the right edge, whole, with the rest of the window for the label (before: centred, label cut).
  await expect.poll(async () => {
    const box = (await field.boundingBox())!;
    return Math.round(412 - (box.x + box.width));
  }, { message: 'room right of the field' }).toBeLessThanOrEqual(12);
  const box = (await field.boundingBox())!;
  expect(box.x, 'room left of the field for its label').toBeGreaterThanOrEqual(36);
  expect(await labelLeft(page, 'vorname')).toBeLessThan(box.x);
});

test('an automatic-size multiline field is zoomed to readable text after the first key', async ({ page }, info) => {
  const file = info.outputPath('form.pdf');
  await form(file);
  await open(page, file);
  const note = page.locator('[data-field-name=bemerkung]');
  await expect(note).toBeAttached({ timeout: 30_000 });
  await note.tap();
  await expect(note).toBeFocused();
  await page.keyboard.type('Zeile eins');
  await expect.poll(() => note.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(15);
  // At a readable size the field is wider than the phone: its left edge, where the text starts, is in view.
  const box = (await note.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x).toBeLessThan(40);
});
