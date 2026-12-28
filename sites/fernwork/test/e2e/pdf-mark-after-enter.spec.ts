// A highlighted line, Enter at its end, a new line typed: the mark got shorter with every letter of the second line. Read from the saved file.
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, H, listen, saved, settle, W } from './support/text-box';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

/** Left, right, bottom and top of every marked piece on page 1. */
async function marks(file: string) {
  const annots = (await PDFDocument.load(readFileSync(file))).getPage(0).node.Annots();
  return Array.from({ length: annots?.size() || 0 }, (_, index) => annots!.lookup(index, PDFDict)).filter(mark => mark.get(PDFName.of('Subtype')) === PDFName.of('Highlight'))
    .flatMap(mark => {
      const numbers = mark.lookup(PDFName.of('QuadPoints'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
      return Array.from({ length: numbers.length / 8 }, (_, piece) => {
        const points = numbers.slice(piece * 8, piece * 8 + 8), xs = points.filter((_, index) => index % 2 === 0), ys = points.filter((_, index) => index % 2);
        return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
      });
    });
}

test('the mark on a line stays as wide as the line when Enter adds another one', async ({ page }, info) => {
  test.setTimeout(90_000);
  const fine = await listen(page), doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), path = info.outputPath('marked.pdf');
  const sheet = doc.addPage([W, H]), text = 'A marked line', width = font.widthOfTextAtSize(text, 18), y = H - 120;
  sheet.drawText(text, { x: 60, y, size: 18, font });
  sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Highlight', C: [1, 0.9, 0], F: 4, Rect: [60, y - 4, 60 + width, y + 15],
    QuadPoints: [60, y + 15, 60 + width, y + 15, 60, y - 4, 60 + width, y - 4] })));
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  await page.mouse.dblclick(...await at(page, 100, 114), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('and a second line that is a good deal longer', { delay: 25 });
  await page.keyboard.press('Escape');
  await settle(page);
  await page.screenshot({ path: info.outputPath('after.png') });
  await fine();
  const file = await saved(page, info, 'after');
  expect(file.text).toContain('A marked line and a second line');
  const pieces = await marks(file.file);
  expect(pieces).toHaveLength(1);
  expect(Math.abs(pieces[0].left - 60)).toBeLessThan(2);
  expect(Math.abs(pieces[0].right - 60 - width), `${pieces[0].right - 60} instead of ${width} pt`).toBeLessThan(3);
  expect(Math.abs(pieces[0].bottom - y + 4)).toBeLessThan(3);
});
