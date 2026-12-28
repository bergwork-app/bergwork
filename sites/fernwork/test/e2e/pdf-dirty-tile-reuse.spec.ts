import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, setSelectableType } from './util';

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

// Colour of the tile pixel under a page point (PDF points, top-left origin).
async function tilePixelAt(page: Page, xPt: number, yPt: number) {
  return page.evaluate(({ xPt, yPt }) => {
    const surface = document.querySelector('.oo-pdf-page-surface') as HTMLElement;
    const rect = surface.getBoundingClientRect();
    const clientX = rect.x + (xPt / 2400) * rect.width;
    const clientY = rect.y + (yPt / 1600) * rect.height;
    for (const node of document.querySelectorAll('canvas.oo-pdf-page-tile.is-ready')) {
      const canvas = node as HTMLCanvasElement;
      const box = canvas.getBoundingClientRect();
      if (clientX < box.x || clientX >= box.right || clientY < box.y || clientY >= box.bottom) continue;
      const px = Math.floor((clientX - box.x) / box.width * canvas.width);
      const py = Math.floor((clientY - box.y) / box.height * canvas.height);
      const data = canvas.getContext('2d')!.getImageData(px, py, 1, 1).data;
      return { r: data[0], g: data[1], b: data[2], carried: canvas.dataset.rasterCarried ?? null };
    }
    return null;
  }, { xPt, yPt });
}

test('a move re-renders only the tiles it touches and carries the rest', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('two-rects.pdf');
  const doc = await PDFDocument.create();
  // Large enough (3 Mpx) that the viewer tiles the page at 100 %.
  const pdfPage = doc.addPage([2400, 1600]);
  // A: top-left (moved). B: far away (untouched).
  pdfPage.drawRectangle({ x: 100, y: 1500, width: 120, height: 60, color: rgb(0.85, 0.1, 0.1) });
  pdfPage.drawRectangle({ x: 900, y: 900, width: 200, height: 120, color: rgb(0.1, 0.2, 0.85) });
  writeFileSync(fixture, await doc.save({ useObjectStreams: false }));

  await page.setViewportSize({ width: 1400, height: 1000 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await expect.poll(() => page.locator('canvas.oo-pdf-page-tile.is-ready').count(), { timeout: 30_000 }).toBeGreaterThan(2);
  await setSelectableType(page, 'Paths', true);

  // Scroll so both the moved rectangle's tile and other tiles are mounted.
  const moved = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await moved.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await tilePixelAt(page, 160, 70))?.r ?? 0, { timeout: 30_000 }).toBeGreaterThan(180);
  await moved.focus();
  const before = await revision(page);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(2500);

  const tiles = await page.evaluate(() => [...document.querySelectorAll('canvas.oo-pdf-page-tile.is-ready')].map(node => ({
    carried: (node as HTMLCanvasElement).dataset.rasterCarried ?? null,
    revision: (node as HTMLCanvasElement).dataset.renderRevision,
  })));
  // Some tiles were carried over, and at least one (the one under the move) was rendered fresh.
  expect(tiles.some(tile => tile.carried !== null)).toBe(true);
  expect(tiles.some(tile => tile.carried === null)).toBe(true);
  // Every mounted tile reports the committed revision, carried or not.
  const current = String(await revision(page));
  expect(tiles.every(tile => tile.revision === current)).toBe(true);

  // Pixels are right: the vacated strip is paper again, the new position is red.
  const vacated = await tilePixelAt(page, 108, 70);
  const occupied = await tilePixelAt(page, 250, 70);
  expect(vacated && vacated.r > 240 && vacated.g > 240 && vacated.b > 240).toBe(true);
  expect(occupied && occupied.r > 180 && occupied.g < 90).toBe(true);
});
