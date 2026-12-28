// A text box of ours follows the pointer while it is moved, alone and together with a shape. The page draws it, so its frame went alone and the
// text jumped at release; in a selection of several not even the frame moved (text-box-stays-behind-while-dragged). As drawn shapes since
// 2026-12-22 (pdf-shape-follows-pointer.spec.ts).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, degrees } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1280, height: 900 } });
test.setTimeout(90_000);
type Point = { x: number; y: number };
const SIZE = 700;
const at = async (page: Page, x: number, y: number): Promise<Point> => {
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: sheet.x + sheet.width * x / SIZE, y: sheet.y + sheet.height * y / SIZE };
};
// Frames, handles and bars are not the picture that is compared; the rectangle is red, only the letters are dark.
const CHROME = `.oo-pdf-object, .oo-pdf-multi-selection { outline-color: transparent !important; box-shadow: none !important; background: transparent !important; border-color: transparent !important }
  .oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-zone, .oo-pdf-mini-toolbar, .oo-pdf-selection-actions, .oo-pdf-stack-chip, .oo-pdf-pointer-chip,
  [class*="snap"], [class*="guide"], [class*="outline"] { opacity: 0 !important }`;
/** Dark pixels around a point of the page. */
async function letters(page: Page, middle: Point) {
  const image = decodePng(await page.screenshot({ clip: { x: Math.round(middle.x - 75), y: Math.round(middle.y - 18), width: 150, height: 36 }, scale: 'css' }));
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) if (Math.max(image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]) < 120) count += 1;
  return count;
}

for (const [name, together, turn] of [['alone', false, 0], ['together with a shape', true, 0], ['together with a shape on a turned page', true, 90]] as const) {
  test(`a text box ${name} moves with the pointer and does not stay behind`, async ({ page }, info) => {
    const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
    pdf.addPage([SIZE, SIZE]).setRotation(degrees(turn));
    writeFileSync(file, await pdf.save());
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, file);
    if (together) {
      await selectPdfTool(page, 'Rect');
      const from = await at(page, 80, 100), to = await at(page, 300, 220);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
      await waitIdle(page);
    }
    await selectPdfTool(page, 'Text');
    const spot = await at(page, 110, 140);
    await page.mouse.click(spot.x, spot.y);
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.keyboard.type('WWWWWWW');
    await page.keyboard.press('Escape');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    await page.keyboard.press('Escape');
    await page.addStyleTag({ content: CHROME });
    const text = page.locator('.oo-pdf-object.type-text').first(), box = (await text.boundingBox())!, middle = { x: box.x + 60, y: box.y + box.height / 2 };
    if (together) await page.keyboard.press('Control+a'); else await page.mouse.click(middle.x, middle.y);
    await expect(text).toHaveClass(/is-selected/);
    await waitIdle(page);
    await page.waitForTimeout(500);
    const before = await letters(page, middle), by = { x: 170, y: 240 }, there = { x: middle.x + by.x, y: middle.y + by.y };
    expect(before, 'the letters are there').toBeGreaterThan(200);
    expect(await letters(page, there)).toBe(0);

    const grab = together ? await at(page, 81, 200) : middle;
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + by.x, grab.y + by.y, { steps: 12 });
    await expect.poll(async () => [await letters(page, middle) === 0, Math.abs(await letters(page, there) - before) < before * 0.35],
      { message: 'held: gone from the old place, drawn at the pointer', timeout: 6_000 }).toEqual([true, true]);
    await page.screenshot({ path: info.outputPath('gezogen.png') });
    await page.mouse.up();
    for (let look = 0; look < 6; look += 1) {
      expect(await letters(page, middle), `after the release, look ${look}: not back at the old place`).toBe(0);
      expect(await letters(page, there), `after the release, look ${look}: at the new place`).toBeGreaterThan(before * 0.6);
    }
    await waitIdle(page);
    expect(Math.abs(await letters(page, there) - before), 'the page draws the same letters there').toBeLessThan(before * 0.1);
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await expect.poll(async () => Math.abs(await letters(page, middle) - before)).toBeLessThan(before * 0.1);
    expect(await letters(page, there)).toBe(0);
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
  });
}
