// A link with a border and no colour (/C) shows no frame, as in poppler, MuPDF and Acrobat; PDFium's own form drawing
// gives it a blue one. A border whose colour the file names is drawn (interne Notiz link-without-colour-gets-blue-border).
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openPdfTools, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1200, height: 900 } });

test('a link border without a colour is not drawn, one with a colour is; the saved file keeps both links as they were', async ({ page }, info) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([612, 420]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const link = (y: number, entries: Record<string, unknown>) => {
    sheet.drawText('A linked paragraph', { x: 80, y: y + 10, size: 14, font });
    sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [70, y, 260, y + 30],
      A: { S: 'URI', URI: 'x' }, ...entries } as any)));
  };
  link(300, { Border: [0, 0, 1] });
  link(200, {});
  link(100, { Border: [0, 0, 2], C: [1, 0, 0] });
  const file = info.outputPath('links.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  /** Coloured points in the band of each link: [without colour, without border entry, red]. */
  const coloured = async () => {
    const png = decodePng(await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').screenshot());
    const count = [0, 0, 0];
    for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
      const at = (y * png.width + x) * 4, [r, g, b] = [png.rgba[at], png.rgba[at + 1], png.rgba[at + 2]];
      const up = 420 - y / png.height * 420, band = [300, 200, 100].findIndex(bottom => up > bottom - 6 && up < bottom + 36);
      if (band >= 0 && x / png.width * 612 < 280 && Math.max(r, g, b) - Math.min(r, g, b) > 60) count[band] += 1;
    }
    return count.map(value => value > 20);
  };
  await expect.poll(coloured, { timeout: 15_000 }).toEqual([false, false, true]);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'links');
  const saved = (await PDFDocument.load(bytes)).getPage(0).node.Annots()!;
  expect(saved.size()).toBe(3);
  expect(Array.from({ length: 3 }, (_, index) => String(saved.lookup(index)).match(/\/(Border|C|F) [^/>]*/g)?.map(entry => entry.trim().replace(/\s+/g, ' '))))
    .toEqual([['/Border [ 0 0 1 ]'], undefined, ['/Border [ 0 0 2 ]', '/C [ 1 0 0 ]']]);
});
