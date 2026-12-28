// Ctrl+A and Ctrl+C with Pan after a paragraph was changed: it stood before the heading in the copied text (click test C1, 2026-12-26).
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, H, listen, settle, W } from './support/text-box';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });

test('the page is copied in the order it is read, the changed paragraph in its place', async ({ page }, info) => {
  test.setTimeout(90_000);
  const fine = await listen(page), doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), path = info.outputPath('page.pdf');
  const sheet = doc.addPage([W, H]);
  for (const [text, y, size] of [['Heading', 340, 22], ['First paragraph', 290, 14], ['Second paragraph', 240, 14], ['Closing words', 120, 14]] as const) sheet.drawText(text, { x: 60, y, size, font });
  doc.addPage([W, H]).drawText('Next page', { x: 60, y: 340, size: 22, font });
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  await page.mouse.dblclick(...await at(page, 80, H - 244), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('goes on here', { delay: 25 });
  await page.keyboard.press('Escape');
  await settle(page);
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Pan');
  await page.keyboard.press('Control+f');
  const search = page.getByRole('searchbox', { name: 'Find in PDF' });
  await search.fill('Heading');
  await page.keyboard.press('End');
  await page.keyboard.press('Control+a');
  expect(await search.evaluate((field: HTMLInputElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, 7]);
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 380, 320));
  await expect(page.locator('.oo-pdf-reading-text').first()).toBeAttached();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  const page1 = ['Heading', 'First paragraph', 'Second paragraph', 'goes on here', 'Closing words'];
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).trim().split(/\s*\n\s*/u)).toEqual(page1);
  await fine();
});
