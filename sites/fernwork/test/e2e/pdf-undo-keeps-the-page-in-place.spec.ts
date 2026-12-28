// Random runs of 2026-12-26 (neu-16, neu-30): after Undo or Redo to the end the page lay 400 to 650 px beside the middle, half out of
// the window. Every step brought the changed object into view sideways too: one beside the page pushed a page that fits aside, and
// nothing brought it back. A page that fits the window stays where it lies; on a wider one the change still comes into view.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1000, height: 900 } });
test.setTimeout(120_000);
const settle = async (page: Page) => { await waitIdle(page, 30_000); await page.waitForTimeout(500); };
const sheet = (page: Page) => page.locator('.oo-pdf-sheet').first();
const shape = (page: Page) => page.locator('.oo-pdf-object.type-rect').first();
const left = async (page: Page) => Math.round((await sheet(page).boundingBox())!.x);

async function open(page: Page, info: TestInfo, width: number) {
  const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
  pdf.addPage([width, 600]);
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await settle(page);
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.keyboard.down('Alt');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 15 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await settle(page);
}
/** A rectangle on the page; returns points of its left and right edge, clear of the grips. */
async function draw(page: Page, x: number, y: number, width: number) {
  await selectPdfTool(page, 'Rect');
  await drag(page, { x, y }, { x: x + width, y: y + 80 });
  await selectPdfTool(page, 'Select');
  await expect(shape(page)).toBeVisible();
  return edges(page);
}
async function edges(page: Page) {
  const box = (await shape(page).boundingBox())!, y = box.y + box.height * 0.27;
  return { left: { x: box.x + 1.5, y }, right: { x: box.x + box.width - 1.5, y } };
}

for (const side of ['right', 'left'] as const) {
  test(`Undo and Redo of a drag beyond the ${side} edge of the window leave the page where it lies`, async ({ page }, info) => {
    await open(page, info, 420);
    const at = (await sheet(page).boundingBox())!, grip = await draw(page, at.x + 20, 300, 370);
    // A shape keeps a strip on its page, so it reaches out of the window by its own width.
    await drag(page, side === 'right' ? grip.left : grip.right, { x: side === 'right' ? at.x + at.width - 30 : at.x + 30, y: 450 });
    const before = await left(page), moved = (await shape(page).boundingBox())!;
    expect(side === 'right' ? moved.x + moved.width - 1000 : -moved.x, 'the shape reaches out of the window').toBeGreaterThan(20);
    for (const key of ['Control+z', 'Control+y', 'Control+z', 'Control+z', 'Control+y', 'Control+y']) {
      await page.keyboard.press(key);
      await settle(page);
      expect.soft(await left(page), key).toBe(before);
    }
  });
}

test('on a page wider than the window Undo still brings the change into view', async ({ page }, info) => {
  await open(page, info, 3000);
  await page.keyboard.press('Control+1');
  await settle(page);
  const view = page.locator('.oo-pdf-viewport');
  await sheet(page).evaluate(node => node.scrollIntoView({ inline: 'start', block: 'center' }));
  await settle(page);
  const at = (await sheet(page).boundingBox())!, grip = await draw(page, Math.max(at.x, 0) + 500, 300, 120);
  await drag(page, grip.left, { x: grip.left.x + 100, y: 420 });
  await page.keyboard.press('Escape');
  await view.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await settle(page);
  await expect(shape(page)).not.toBeInViewport();
  await page.keyboard.press('Control+z');
  await settle(page);
  await expect(shape(page)).toBeInViewport();
});
