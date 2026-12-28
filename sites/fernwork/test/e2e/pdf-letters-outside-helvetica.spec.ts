import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { closeToolsDrawer, clickAndDownload, openPdfTools, openToolbarPopover, selectPdfTool, switchTab, uploadPdf } from './util';
import { shippedDefaults, waitIdle } from './support/editor';

// Wrong text in the file: Helvetica has no Polish ł, Czech ř, Turkish ğ, Greek or Cyrillic. A new text field wrote "ÿ" for
// each of them, a stamp "?", while the screen and the field still showed what was typed. Every way text gets into a file
// is saved here and read back with another program (Poppler), annotations drawn into the page first.
const WORDS = { Polish: 'Łódź', Czech: 'Dvořák', Turkish: 'Iğdır', Greek: 'Ωμέγα', Cyrillic: 'Жук' };
const TEXT = Object.values(WORDS).join(' ');
// No font we ship has it.
const NOWHERE = '🚧';
// Here a refused text is kept with "Try again" and "Discard"; no file is written before.
const KEEPS_TEXT = ['new text', 'a new text edited again', 'a line of the PDF', 'a text box'];

test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });
test.describe.configure({ timeout: 120_000 });

async function open(page: Page, info: TestInfo, panel = 'document') {
  const doc = await PDFDocument.create(), sheet = doc.addPage([595, 420]), font = await doc.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Zeile', { x: 60, y: 340, size: 16, font });
  const field = doc.getForm().createTextField('name');
  field.addToPage(sheet, { x: 60, y: 40, width: 420, height: 28, font });
  field.setFontSize(14);
  field.updateAppearances(font);
  const file = info.outputPath('quelle.pdf');
  writeFileSync(file, await doc.save({ updateFieldAppearances: false, useObjectStreams: false }));
  await openPdfTools(page, panel);
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}
const at = async (page: Page, x: number, y: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, zoom = box.width / 595;
  return [box.x + x * zoom, box.y + y * zoom] as const;
};
async function settle(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/u, { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.waitForTimeout(300);
}

/** Every way: puts `text` on the page. */
const WAYS: Record<string, { panel?: string; write: (page: Page, text: string) => Promise<void> }> = {
  'new text': { write: async (page, text) => {
    await selectPdfTool(page, 'Text');
    await page.mouse.click(...await at(page, 60, 150));
    await page.waitForTimeout(500);
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  } },
  'a new text edited again': { write: async (page, text) => {
    await selectPdfTool(page, 'Text');
    await page.mouse.click(...await at(page, 60, 150));
    await page.waitForTimeout(500);
    await page.keyboard.type('Feld');
    await page.keyboard.press('Control+Enter');
    await settle(page);
    await page.mouse.dblclick(...await at(page, 72, 158));
    await page.waitForTimeout(500);
    await page.keyboard.press('Control+a');
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  } },
  'a line of the PDF': { write: async (page, text) => {
    await selectPdfTool(page, 'Select');
    await page.mouse.dblclick(...await at(page, 78, 75));
    await expect(page.locator('.oo-pdf-textbox textarea, .oo-pdf-textbox [contenteditable="true"]').first()).toBeFocused({ timeout: 30_000 });
    await page.keyboard.press('Control+a');
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  } },
  'a form field': { write: async (page, text) => {
    await page.locator('.oo-pdf-form-layer input[data-field-name="name"]').click();
    await page.keyboard.insertText(text);
    await page.keyboard.press('Tab');
  } },
  'a text box': { write: async (page, text) => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Text box', exact: true }).click();
    await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Box' }).click();
    await page.mouse.click(...await at(page, 60, 150));
    await page.waitForTimeout(500);
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  } },
  'a callout': { write: async (page, text) => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Text box', exact: true }).click();
    await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Callout' }).click();
    await page.mouse.click(...await at(page, 80, 250));
    await page.mouse.click(...await at(page, 200, 180));
    const dialog = page.getByRole('dialog', { name: 'Callout text' });
    await dialog.getByRole('textbox', { name: 'Callout text' }).fill(text);
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  } },
  'a stamp with a name': { write: async (page, text) => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Stamp', exact: true }).click();
    const bar = page.getByLabel('Stamp options', { exact: true });
    await bar.getByLabel('Author', { exact: true }).fill(text);
    await page.locator('.oo-pdf-measure-layer').first().click({ position: { x: 320, y: 180 } });
    await expect(page.locator('.oo-pdf-measure-item.is-stamp')).toHaveCount(1, { timeout: 30_000 });
  } },
  'a watermark': { panel: 'watermark', write: async (page, text) => {
    await switchTab(page, 'watermark');
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill(text);
    await page.getByRole('button', { name: 'Add watermark', exact: true }).click();
    await closeToolsDrawer(page).catch(() => {});
  } },
  'a header or footer': { panel: 'pageNumbers', write: async (page, text) => {
    await switchTab(page, 'pageNumbers');
    await page.locator('.oo-pdf-drawer-panel').locator('input[placeholder="{page}"]').fill(`${text} {page}`);
    await page.getByRole('button', { name: /^Add (page numbers|header|footer)$/u }).click();
    await closeToolsDrawer(page).catch(() => {});
  } },
};

/** The text the saved file shows. */
async function shown(page: Page, info: TestInfo) {
  await page.screenshot({ path: info.outputPath('schirm.png') });
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'buchstaben');
  const file = info.outputPath('gespeichert.pdf'), flat = info.outputPath('flach.pdf');
  writeFileSync(file, bytes);
  // A field whose value is not drawn keeps the file from being flattened: a warning (exit code 3), no fault.
  execFileSync('qpdf', ['--warning-exit-0', '--flatten-annotations=all', file, flat]);
  execFileSync('pdftoppm', ['-r', '110', '-png', '-singlefile', file, info.outputPath('poppler')]);
  return execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ');
}

for (const [way, { panel, write }] of Object.entries(WAYS)) {
  test(`${way}: Polish, Czech, Turkish, Greek and Cyrillic letters are in the file`, async ({ page }, info) => {
    await open(page, info, panel);
    await write(page, TEXT);
    await settle(page);
    const text = await shown(page, info);
    for (const [language, word] of Object.entries(WORDS)) expect.soft(text, language).toContain(word);
    expect(text).not.toMatch(/ÿ/u);
  });

  test(`${way}: a character no font has is named, and nothing wrong is written`, async ({ page }, info) => {
    await open(page, info, panel);
    await write(page, `Kran ${NOWHERE}`);
    await expect(page.locator('.toast, .oo-pdf-operation-notice, [role="alert"]').filter({ hasText: NOWHERE }).first(), 'the message names it').toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: info.outputPath('meldung.png') });
    await settle(page);
    const kept = page.getByRole('alert', { name: 'Text not applied' });
    if (KEEPS_TEXT.includes(way)) {
      // What was typed stays until the user decides, with the reason: the character, not only the text it stands in.
      await expect(kept).toContainText(`the character “${NOWHERE}”`);
      await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'Nothing was saved' })).toBeVisible();
      await kept.getByRole('button', { name: 'Discard' }).click();
    }
    await expect(kept).toHaveCount(0);
    // The rest may be there or not, but no stand-in for the character.
    expect(await shown(page, info)).not.toMatch(/Kran\s?[ÿ?�□]/u);
  });
}
