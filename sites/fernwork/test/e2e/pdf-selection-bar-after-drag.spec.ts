import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { gateNextCommit } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 180_000 });

const LINE = 'A line in the middle of the page';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
const rects = (page: Page) => surfaceOf(page).locator('.oo-pdf-object.type-rect');
// A rectangle by its annotation id: the DOM order changes when the stack does.
const rectIds = (page: Page) => rects(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-annotation-id')!));
const rectById = (page: Page, id: string) => surfaceOf(page).locator(`.oo-pdf-object.type-rect[data-annotation-id="${id}"]`);
const textLine = (page: Page) => surfaceOf(page).locator(`.oo-pdf-textbox[data-source-text*="middle of the page"]`).first();

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('rapid-sequences.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 520]);
  sheet.drawText(LINE, { x: 90, y: 470, size: 14, font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(surfaceOf(page).locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
}

/** `count` rectangles drawn with the Rect tool (80 × 60 px), side by side and staggered; none selected afterwards. */
async function drawRects(page: Page, count: number) {
  const sheet = (await surfaceOf(page).boundingBox())!;
  for (let index = 0; index < count; index += 1) {
    await selectPdfTool(page, 'Rect');
    const before = await revision(page);
    const from = { x: sheet.x + 100 + index * 140, y: sheet.y + 170 + index * 37 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 80, from.y + 60, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  }
  await selectAllObjects(page);
  await expect(rects(page)).toHaveCount(count);
  await page.keyboard.press('Escape');
}

/** Every queued commit and the periodic checkpoint after it have settled. */
async function settle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await page.waitForTimeout(1500);
}

const rounded = (box: { x: number; y: number; width: number; height: number }, origin: { x: number; y: number }) =>
  ({ x: Math.round(box.x - origin.x), y: Math.round(box.y - origin.y), w: Math.round(box.width), h: Math.round(box.height) });

/** Boxes of the rectangles relative to the page, by annotation id. */
async function boxesById(page: Page) {
  const origin = (await surfaceOf(page).boundingBox())!;
  const boxes: Record<string, ReturnType<typeof rounded>> = {};
  for (const id of await rectIds(page)) boxes[id] = rounded((await rectById(page, id).boundingBox())!, origin);
  return boxes;
}

/** A drag with Alt held after the press (free move: snapping does not pull it), so it lands exactly. Ctrl drops a copy. */
async function drag(page: Page, object: Locator, dx: number, dy: number) {
  const box = (await object.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
}

// Several objects selected: their bar (Arrange, Group) stands below them when there is no room above. It is placed again
// after a drag, but not before the change was in the PDF: moved down, the objects lay under it on a slow machine, and the
// next press, meant for an object, hit the bar. The drag was lost without a word (rapid-sequences, 2026-12-24: one of 20).
test('a selection dragged down is not under its bar while the change is still being written: the next drag counts', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 3);
  const start = await boxesById(page);
  const ids = Object.keys(start);
  const [first, second] = [rectById(page, ids[0]), rectById(page, ids[1])];
  await first.click();
  await second.click({ modifiers: ['Shift'] });
  await textLine(page).click({ modifiers: ['Shift'] });
  await expect(surfaceOf(page).locator('.is-selected')).toHaveCount(3);
  const bar = page.locator('.oo-pdf-selection-actions');
  const below = async () => (await bar.boundingBox())!.y - ((await second.boundingBox())!.y + 60);
  expect(await below(), 'the bar stands below the selection').toBeGreaterThan(0);
  const gate = await gateNextCommit(page);
  await drag(page, first, 0, 130);
  await expect.poll(() => gate.held(), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const box = (await first.boundingBox())!;
  const hit = await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.oo-pdf-selection-actions')),
    { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.screenshot({ path: info.outputPath('still-writing.png') });
  await drag(page, first, 40, 0);
  await gate.open();
  await settle(page);
  const end = await boxesById(page);
  const moved = { x: end[ids[0]].x - start[ids[0]].x, y: end[ids[0]].y - start[ids[0]].y };
  console.log('LEISTE', JSON.stringify({ hit, moved }));
  expect(hit, 'the bar does not cover the object').toBe(false);
  expect(Math.abs(moved.x - 40) <= 3 && Math.abs(moved.y - 130) <= 3 ? { x: 40, y: 130 } : moved, 'both drags moved it').toEqual({ x: 40, y: 130 });
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});
