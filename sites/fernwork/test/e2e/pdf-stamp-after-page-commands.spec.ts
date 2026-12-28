import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { clickAndDownload, openPagesPanel, openPdfTools, openToolbarPopover, resetAppState, uploadPdf, closeToolsDrawer } from './util';

// PDF-F17: stamps, callouts, shapes, measurements and page scales are written with pdf-lib into a checkpoint and
// address their page by its index in the native document. After a page command the projected page list exists before
// the worker has committed it; a write in that window must still land on the page the user clicked. Each page here
// has its own width, so the saved file tells which page got the stamp. The stamp follows the page command at once,
// without waiting for the command to settle.

const WIDTHS = [400, 500, 600];

async function threePages(path: string) {
  const pdf = await PDFLib.PDFDocument.create();
  const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
  for (const [index, width] of WIDTHS.entries()) {
    pdf.addPage([width, 300]).drawText(`Page ${'ABC'[index]}`, { x: 40, y: 250, size: 24, font });
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function open(page: Page, path: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await openPagesPanel(page);
}

/** Stamps the last sheet, then saves; returns [width of each page, whether it has a stamp]. */
async function stampLastSheetAndSave(page: Page) {
  await closeToolsDrawer(page);
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Stamp', exact: true }).click();
  const sheet = page.locator('.oo-pdf-sheet').last();
  await sheet.scrollIntoViewIfNeeded();
  await sheet.locator('.oo-pdf-measure-layer').click({ position: { x: 120, y: 120 } });
  await expect(sheet.locator('.oo-pdf-measure-item.is-stamp')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.toast-error')).toHaveCount(0);
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'stamp-after-page-command');
  const pdf = await PDFLib.PDFDocument.load(download.bytes);
  return pdf.getPages().map(item => {
    const annots = item.node.lookup(PDFLib.PDFName.of('Annots'));
    const stamped = annots instanceof PDFLib.PDFArray && annots.asArray().some(ref => {
      const dict = pdf.context.lookup(ref);
      return dict instanceof PDFLib.PDFDict && String(dict.get(PDFLib.PDFName.of('Subtype'))) === '/Stamp';
    });
    return [Math.round(item.getWidth()), stamped] as const;
  });
}

test('a stamp after deleting the first page lands on the page clicked', { tag: '@critical' }, async ({ page }, testInfo) => {
  const path = testInfo.outputPath('three.pdf');
  await threePages(path);
  await open(page, path);
  await page.locator('.oo-pdf-thumb').nth(0).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  expect(await stampLastSheetAndSave(page)).toEqual([[500, false], [600, true]]);
});

test('a stamp after moving the last page up lands on the page clicked', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('three.pdf');
  await threePages(path);
  await open(page, path);
  await page.locator('.oo-pdf-thumb').nth(2).click();
  await page.getByRole('button', { name: 'Move up', exact: true }).click();
  // A, C, B: the last sheet is now B.
  expect(await stampLastSheetAndSave(page)).toEqual([[400, false], [600, false], [500, true]]);
});

test('a stamp after rotating a page lands on the page clicked', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('three.pdf');
  await threePages(path);
  await open(page, path);
  await page.locator('.oo-pdf-thumb').nth(2).click();
  await page.getByRole('button', { name: 'Rotate page right', exact: true }).first().click();
  expect(await stampLastSheetAndSave(page)).toEqual([[400, false], [500, false], [600, true]]);
});

test('a stamp after inserting a blank page in front lands on the page clicked', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('three.pdf');
  await threePages(path);
  await open(page, path);
  await page.locator('.oo-pdf-thumb').nth(0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Insert blank page before' }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(4, { timeout: 30_000 });
  const pages = await stampLastSheetAndSave(page);
  expect(pages.map(([, stamped]) => stamped)).toEqual([false, false, false, true]);
  expect(pages.slice(1).map(([width]) => width)).toEqual(WIDTHS);
});
