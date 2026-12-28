// The selection in the on-page editor is one bar per line, as wide as the text (it was a slanted sliver from the first letter to the last),
// and on a page with /Rotate the caret, the selection and a click follow the line the user reads (found 2026-12-26).
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { listen, saved, settle } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 90_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const FIRST = 'Rent for the garden shed', SECOND = 'and a second line', SIZE = 20;
/** A page of 420 × 400 as it is seen, with one level line at 60, 120 from the top left. */
async function open(page: Page, info: TestInfo, turn: number) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), path = info.outputPath('plan.pdf');
  const sheet = doc.addPage(turn % 180 ? [400, 420] : [420, 400]), [x, y] = ({ 0: [60, 280], 90: [120, 60], 270: [280, 360] } as any)[turn];
  sheet.setRotation(degrees(turn));
  sheet.drawText(FIRST, { x, y, size: SIZE, font, rotate: degrees(turn) });
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  const place = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, zoom = place.width / 420;
  return { at: (px: number, py: number) => [place.x + px * zoom, place.y + py * zoom] as const, zoom, width: (text: string) => font.widthOfTextAtSize(text, SIZE) * zoom };
}
const shapes = (page: Page, kind: string) => page.locator(`[data-text-edit-renderer="pdfium-caret"] ${kind}`).evaluateAll(nodes => nodes.map(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return { x, y, width, height };
}));
const field = (page: Page) => page.evaluate(() => { const area = document.activeElement as HTMLTextAreaElement; return { text: area.value, from: area.selectionStart, to: area.selectionEnd }; });

for (const turn of [0, 90, 270]) {
  test(`two lines on a page turned by ${turn}°: bars, caret and click`, async ({ page }, info) => {
    const fine = await listen(page), { at, zoom, width } = await open(page, info, turn);
    await page.mouse.dblclick(...await at(100, 115), { delay: 25 });
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(SECOND, { delay: 40 });
    await page.waitForTimeout(1_500);
    const height = SIZE * 1.12 * zoom;
    const [caret] = await shapes(page, 'polyline.oo-pdf-positioned-caret');
    await page.screenshot({ path: info.outputPath('caret.png') });
    expect(caret.width, 'the caret stands upright').toBeLessThan(3);
    expect(Math.abs(caret.height - height)).toBeLessThan(4);
    expect(Math.abs(caret.x - at(60, 0)[0] - width(SECOND)), 'behind the last letter').toBeLessThan(6);
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath('selected.png') });
    const bars = (await shapes(page, 'polygon.oo-pdf-positioned-selection')).sort((a, b) => a.y - b.y);
    expect(bars).toHaveLength(2);
    for (const [index, text] of [FIRST, SECOND].entries()) {
      expect(Math.abs(bars[index].width - width(text)), `line ${index + 1} is marked as wide as it is`).toBeLessThan(6);
      expect(Math.abs(bars[index].height - height)).toBeLessThan(4);
      expect(Math.abs(bars[index].x - at(60, 0)[0])).toBeLessThan(4);
    }
    expect(bars[1].y - bars[0].y, 'one below the other').toBeGreaterThan(SIZE * zoom);
    // A click between "Rent" and "for" in the first line, one behind "and" in the second.
    await page.mouse.click(at(60, 0)[0] + width('Rent '), bars[0].y + height / 2);
    await expect.poll(async () => (await field(page)).from).toBeGreaterThanOrEqual(4);
    expect((await field(page)).to).toBeLessThanOrEqual(5);
    await page.mouse.click(at(60, 0)[0] + width('and '), bars[1].y + height / 2);
    await expect.poll(async () => (await field(page)).from).toBeGreaterThanOrEqual(FIRST.length + 4);
    expect((await field(page)).to).toBeLessThanOrEqual(FIRST.length + 5);
    await page.keyboard.press('Escape');
    await settle(page);
    await fine();
    const file = await saved(page, info, 'two-lines');
    expect(file.text).toContain(FIRST);
    expect(file.text).toContain(SECOND);
  });
}
