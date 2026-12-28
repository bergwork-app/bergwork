// Arabic lam and alef are one glyph. Copied or searched in the saved file they came out swapped (found 2026-12-26, 0.1.2 as well).
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { content, H, listen, saved, type, W, writeBox } from './support/text-box';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

test('a word with lam and alef is read right from the saved file, opened again and written on', async ({ page }, info) => {
  test.setTimeout(100_000);
  const fine = await listen(page), doc = await PDFDocument.create(), path = info.outputPath('plan.pdf');
  doc.addPage([W, H]);
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await writeBox(page, 'Gruß سلام', 'Montserrat');
  await fine();
  const first = await saved(page, info, 'first');
  expect(first.text.normalize('NFKC')).toContain('سلام');
  await openPdf(page, first.file);
  await selectPdfTool(page, 'Select');
  expect((await content(page))[0].text.normalize('NFKC')).toContain('سلام');
  await page.screenshot({ path: info.outputPath('opened.png') });
  await type(page, ' neu', 170);
  await fine();
  const again = await saved(page, info, 'again');
  expect(again.text.normalize('NFKC')).toContain('سلام');
  expect(again.text).toContain('neu');
});
