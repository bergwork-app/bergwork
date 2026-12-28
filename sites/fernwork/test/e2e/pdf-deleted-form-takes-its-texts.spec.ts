// Deleting an object that holds texts, as the text a scanner's OCR lays over a page, takes its texts along at once: their frames
// stayed and could be clicked, with nothing behind them in the file, until some later change read the page again (random walks, 2026-12-25).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openEveryday, settle } from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const texts = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.currentText).sort());

test('the texts inside a deleted object go with it, and come back with Undo', async ({ page }, info) => {
  const inner = await PDFDocument.create(), sheet = inner.addPage([300, 160]), small = await inner.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Portez ce vieux whisky', { x: 10, y: 120, size: 14, font: small }); sheet.drawText('au juge blond qui fume', { x: 10, y: 20, size: 14, font: small });
  const pdf = await PDFDocument.create(), whole = pdf.addPage([595, 420]);
  whole.drawPage(await pdf.embedPage(sheet), { x: 60, y: 60 });
  whole.drawText('Menge', { x: 60, y: 330, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
  const file = info.outputPath('scan.pdf'); writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, file);
  const all = ['Menge', 'Portez ce vieux whisky', 'au juge blond qui fume'];
  await expect.poll(() => texts(page)).toEqual(all);
  // Between its two lines a click takes the object itself.
  const box = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!, scale = box.width / 595;
  await page.mouse.click(box.x + 130 * scale, box.y + (420 - 137) * scale);
  await expect(page.locator('.oo-pdf-native-object.type-form.is-selected')).toHaveCount(1);
  await page.keyboard.press('Delete'); await settle(page);
  await expect.poll(() => texts(page)).toEqual(['Menge']);
  await page.keyboard.press('Control+z'); await settle(page);
  await expect.poll(() => texts(page)).toEqual(all);
  await page.keyboard.press('Control+y'); await settle(page);
  await expect.poll(() => texts(page)).toEqual(['Menge']);
});
