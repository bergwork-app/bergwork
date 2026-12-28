import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { decodePDFRawStream, PDFDocument, PDFDict, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import { availableCommand, clickAndDownload, openPdfTools, uploadPdf } from './util';

// Quotes, dashes and bullets typed into a form field came out as boxes and in a Chinese substitute font that was not even
// embedded (interne Notiz form-fields-wrong-punctuation). The unit test form-field-look-after-filling checks more fonts.
const TYPED = '„Größe“ – 5 € • it’s … Š';

test('quotes, dashes and bullets typed into a form field are drawn and saved in the font of the field', async ({ page }, info) => {
  const doc = await PDFDocument.create(), sheet = doc.addPage([420, 300]), font = await doc.embedFont(StandardFonts.Helvetica);
  const field = doc.getForm().createTextField('name');
  field.addToPage(sheet, { x: 30, y: 200, width: 360, height: 30, font }); field.setFontSize(14); field.updateAppearances(font);
  const file = info.outputPath('form.pdf');
  writeFileSync(file, await doc.save({ updateFieldAppearances: false }));

  await page.setViewportSize({ width: 1280, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const input = page.locator('.oo-pdf-form-layer input[data-field-name="name"]');
  await input.click();
  await page.keyboard.insertText(TYPED);
  await page.keyboard.press('Tab');
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn input[data-field-name="name"]')).toHaveCount(1, { timeout: 15_000 });
  await expect(input).toHaveValue(TYPED);
  await info.attach('field.png', { body: await page.locator('.oo-pdf-sheet').first().screenshot(), contentType: 'image/png' });

  const { path, bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'form-saved');
  const saved = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
  const fonts = saved.context.enumerateIndirectObjects().map(([, object]) => object).filter((object): object is PDFDict => object instanceof PDFDict && object.get(PDFName.of('Type')) === PDFName.of('Font'));
  expect(fonts.map(entry => String(entry.get(PDFName.of('Encoding')))).filter(encoding => /GBK|GB1|UniGB/.test(encoding)), 'no Chinese font in the file').toEqual([]);
  const widget = saved.getForm().getTextField('name').acroField.getWidgets()[0].dict;
  const look = widget.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream;
  const content = Buffer.from(decodePDFRawStream(look).decode()).toString('latin1');
  expect(new Set([...content.matchAll(/\/(\S+)\s+[\d.]+\s+Tf/g)].map(match => match[1])).size, content).toBe(1);

  // A second program reads and draws the same. Without it this part counts as skipped in the report, not as passed.
  await test.step('poppler', async () => {
    test.skip(!availableCommand('pdftotext', ['-v']) || !availableCommand('pdftoppm', ['-v']), 'NOT MEASURED: poppler is missing, the saved file was read by no second program');
    const text = spawnSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }).stdout;
    expect(text.replace(/\s+/g, ' ').trim()).toContain(TYPED);
    expect(spawnSync('pdffonts', [path], { encoding: 'utf8' }).stdout).not.toMatch(/GBK|GB1/);
    spawnSync('pdftoppm', ['-r', '96', '-png', '-singlefile', path, info.outputPath('poppler')]);
    await info.attach('poppler.png', { path: info.outputPath('poppler.png'), contentType: 'image/png' });
  });
});
