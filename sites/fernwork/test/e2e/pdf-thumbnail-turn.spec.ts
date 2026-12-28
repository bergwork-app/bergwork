import { test, expect } from '@playwright/test';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { openPdfTools, switchTab } from './util';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

for (const width of [1280, 390]) test('Pages shows the same turn as the PDF at ' + width, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 800 });
  if (width === 390) await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  const doc = await PDFDocument.create();
  const first = doc.addPage([300, 450]);
  first.drawRectangle({ x: 0, y: 360, width: 75, height: 90, color: rgb(1, 0, 0) });
  first.drawText('Top', { x: 10, y: 380 });
  first.setRotation(degrees(90));
  await openPdfTools(page, 'document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first()
    .setInputFiles({ name: 'turned.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await switchTab(page, 'document');
  const thumb = page.locator('.oo-pdf-thumb canvas').first();
  const corners = () => thumb.evaluate((canvas: HTMLCanvasElement) => {
    const red = (x: number, y: number) => {
      const [r, g] = canvas.getContext('2d')!.getImageData(canvas.width * x, canvas.height * y, 1, 1).data;
      return r > 210 && g < 40;
    };
    return [canvas.width > canvas.height, red(0.94, 0.06), red(0.94, 0.94)];
  });
  // The blue selection ring is a 2 px shadow outside the sheet. Neither the
  // preview nor its grid cell may clip it, in either orientation.
  const checkFrame = async () => {
    const room = await thumb.evaluate(canvas => {
      const r = canvas.getBoundingClientRect();
      return ['.oo-pdf-thumb-preview', '.oo-pdf-thumb'].map(selector => {
        const cell = canvas.closest(selector)!.getBoundingClientRect();
        return Math.min(r.x - cell.x, r.y - cell.y, cell.right - r.right, cell.bottom - r.bottom);
      });
    });
    expect.soft(Math.min(...room)).toBeGreaterThanOrEqual(2);
  };
  await expect.poll(corners).toEqual([true, true, false]);
  await page.screenshot({ path: info.outputPath('opened.png') });
  await checkFrame();
  await page.getByRole('button', { name: 'Rotate all right', exact: true }).click();
  await expect.poll(corners).toEqual([false, false, true]);
  await page.screenshot({ path: info.outputPath('turned.png') });
  await checkFrame();
});
