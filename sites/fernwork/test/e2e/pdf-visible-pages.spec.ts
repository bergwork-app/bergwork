import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, openPagesPanel } from './util';
import { shippedDefaults } from './support/editor';

test.use({ viewport: { width: 1300, height: 1250 }, deviceScaleFactor: 2,
  storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

for (const pages of [false, true]) test(`120 pages with Pages ${pages ? 'open' : 'closed'} finish painting after Edit PDF and fast scrolling`,
  { tag: '@critical' }, async ({ page }, info) => {
    test.setTimeout(120_000);
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let number = 1; number <= 120; number++) {
      const sheet = pdf.addPage([595, 842]);
      sheet.drawText('Report / Page ' + number, { x: 45, y: 765, size: 25, font });
      for (let row = 0; row < 38; row++) sheet.drawText('Section ' + row + '    Delivery dates and quantities for the next order.',
        { x: 45, y: 700 - row * 16, size: 11, font });
    }
    await openPdfTools(page, 'document');
    // Settle the drawer before upload. A new document replaces its controls
    // and cancels any slide-in animation still running on the old drawer.
    if (pages) await openPagesPanel(page);
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
    });
    await page.waitForFunction(() => (window as any).__fernworkPdfSession?.status === 'open', null, { timeout: 45_000 });
    await page.getByRole('button', { name: 'Edit PDF', exact: true }).click();
    const sheet = (n: number) => page.locator(`.oo-pdf-sheet[data-page-index="${n - 1}"]`);
    const show = (n: number) => sheet(n).evaluate(node => node.scrollIntoView({ behavior: 'instant', block: 'center' }));
    const painted = async (n: number) => {
      const canvas = sheet(n).locator('canvas.oo-pdf-page-canvas');
      // PDF.js can already have painted the first picture. Only a PDFium result carries the revision.
      await expect(canvas).toHaveAttribute('data-render-revision', '0', { timeout: 15_000 });
      await expect(canvas).toHaveAttribute('data-render-engine', 'pdfium-session');
    };
    await show(2);
    const thumbs = page.locator('.oo-pdf-thumb');
    if (pages) {
      await expect(thumbs.first()).toBeVisible();
      await expect.poll(() => thumbs.count()).toBeLessThan(45);
    } else await expect(thumbs).toHaveCount(0);
    for (const n of [1, 2, 3]) await painted(n);
    await page.screenshot({ path: info.outputPath('start.png') });
    await show(120);
    await painted(120);
    if (pages) await expect(page.locator('.oo-pdf-thumb[data-page-index="119"] canvas')).toBeInViewport();
    await show(2);
    for (const n of [1, 2, 3]) await painted(n);
    await page.screenshot({ path: info.outputPath('returned.png') });
    if (pages) {
      await page.locator('.oo-pdf-drawer-head button[aria-label="Close"]').click();
      await expect(thumbs).toHaveCount(0);
    }
  });

test('a displaced page raster retries even without another edit or scroll', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfTileGate = ({ tile }: { tile: unknown }) => {
      if (tile) return;
      delete (window as any).__fernworkPdfTileGate;
      throw new Error('Render queue backpressure dropped page.');
    };
  });
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText('Order summary');
  await openPdfTools(page, 'document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
    name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 15_000 });
  expect(await page.evaluate(() => typeof (window as any).__fernworkPdfTileGate)).toBe('undefined');
});
