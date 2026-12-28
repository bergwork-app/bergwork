import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf } from './util';
import { waitIdle } from './support/editor';

// One field shown on two pages (a name at the head of every page): what is entered on the first page is the field's value,
// so the saved file shows it on both, in every program.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

for (const [what, count, value, next] of [['Latin', 2, 'Berta Größe', 'Zweiter Wert'], ['Polish', 2, 'Łukasz Dvořák', 'Жук'], ['Latin', 3, 'Berta Größe', 'Zweiter Wert']] as const) {
  test(`a field on ${count} pages: the saved file shows its ${what} value on each, entered on the first and on the last`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), field = doc.getForm().createTextField('name');
    for (let index = 0; index < count; index += 1) field.addToPage(doc.addPage([500, 220]), { x: 40, y: 100, width: 360, height: 28, font });
    field.setFontSize(14);
    field.updateAppearances(font);
    const file = info.outputPath('zwei-seiten.pdf');
    writeFileSync(file, await doc.save({ updateFieldAppearances: false }));
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    for (const [round, text] of [value, next].entries()) {
      // First on the first page, then on the last one.
      const input = page.locator('.oo-pdf-sheet').nth(round ? count - 1 : 0).locator('.oo-pdf-form-layer input[data-field-name="name"]');
      await input.scrollIntoViewIfNeeded();
      await input.click();
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(text);
      await page.keyboard.press('Tab');
      await waitIdle(page, 60_000);
      await page.waitForTimeout(1_000);
      const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `zwei-seiten-${round}`);
      const saved = info.outputPath(`gespeichert-${round}.pdf`), flat = info.outputPath(`flach-${round}.pdf`);
      writeFileSync(saved, bytes);
      execFileSync('pdftoppm', ['-r', '70', '-png', saved, info.outputPath(`seite-${round}`)]);
      execFileSync('qpdf', ['--flatten-annotations=all', saved, flat]);
      await page.screenshot({ path: info.outputPath(`schirm-${round}.png`) });
      for (const sheet of Array.from({ length: count }, (_, index) => String(index + 1))) {
        const shown = execFileSync('pdftotext', ['-f', sheet, '-l', sheet, '-layout', flat, '-'], { encoding: 'utf8' }).trim();
        expect.soft(shown, `round ${round + 1}, page ${sheet}`).toBe(text);
      }
      const again = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(again.getForm().getTextField('name').getText()).toBe(text);
    }
    await page.screenshot({ path: info.outputPath('schirm.png'), fullPage: true });
  });
}
