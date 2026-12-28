// What lies on top takes the click (PowerPoint): a text box of ours over a small line of the page, clicked where that line runs under it, is the
// box. The smallest text won before, so the page's line was moved or deleted (comparison with PowerPoint, 2026-12-26).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 } });
const field = (page: Page) => page.evaluate(() => (document.activeElement?.tagName === 'TEXTAREA' ? (document.activeElement as HTMLTextAreaElement).value : null));

test('a click, a drag and Delete on a text box over a small line of the page take the box; beside it the line is one click away', async ({ page }, info) => {
  const doc = await PDFDocument.create(), sheetOf = doc.addPage([612, 700]), font = await doc.embedFont(StandardFonts.Helvetica), file = info.outputPath('page.pdf');
  sheetOf.drawText('small line of the page', { x: 160, y: 447, size: 6, font });
  writeFileSync(file, await doc.save());
  await openPdfTools(page, 'edit');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, scale = sheet.width / 612;
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 150 * scale, sheet.y + 246 * scale);
  await expect.poll(() => field(page), { timeout: 10_000 }).not.toBeNull();
  await page.keyboard.type('My own long note right here');
  const away = async () => { await page.mouse.click(sheet.x + 480 * scale, sheet.y + 600 * scale); await expect.poll(() => field(page)).toBeNull(); await waitIdle(page, 30_000); };
  await away();
  await selectPdfTool(page, 'Select');
  const box = page.locator('.oo-pdf-object.type-text').first(), line = page.locator('.oo-pdf-textbox[data-source-text*="small line"]').first();
  const own = (await box.boundingBox())!, under = (await line.boundingBox())!;
  const left = Math.max(own.x, under.x), right = Math.min(own.x + own.width, under.x + under.width), top = Math.max(own.y, under.y), bottom = Math.min(own.y + own.height, under.y + under.height);
  expect(right - left, 'the box lies over the line').toBeGreaterThan(20);
  expect(bottom - top).toBeGreaterThan(1);
  const point = { x: (left + right) / 2, y: (top + bottom) / 2 };

  await page.mouse.click(point.x, point.y);
  await expect(box).toHaveClass(/is-selected/);
  await expect(line).not.toHaveClass(/is-selected/);
  await away();
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 40, point.y + 80, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page, 30_000);
  expect((await box.boundingBox())!.y - own.y, 'the box was dragged').toBeGreaterThan(60);
  expect(Math.abs((await line.boundingBox())!.y - under.y), 'the line stays').toBeLessThan(2);
  await away(); // the bar of the box lies over the line
  await page.mouse.click(point.x, point.y);
  await expect(line, 'free again, the line takes the click').toHaveClass(/is-selected/);
  await page.keyboard.press('Control+z');
  await waitIdle(page, 30_000);
  await away();
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press('Delete');
  await waitIdle(page, 30_000);
  await expect(box).toHaveCount(0);
  await expect(line).toHaveCount(1);
});
