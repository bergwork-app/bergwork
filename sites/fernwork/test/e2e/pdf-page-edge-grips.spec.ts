// Grips at the right page edge, as the user meets them (shipped defaults, real mouse). The page surface clips its
// overlays (overflow: clip), so a grip past the page edge is cut off and the pointer meets the page instead:
// 1. Text tool, a click close to the right page edge: the new text box must lie whole on the page, every grip whole on
//    the page and grabbable (PDF-XChange and Acrobat keep a new text box on the page).
// 2. An arrow drawn past the right page edge: its end grip stays on the page and grabbable, and pulls the end.
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 120_000 });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('edge.pdf');
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).drawText('A line in the middle of the page', { x: 90, y: 420, size: 14,
    font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openPdfTools(page, 'document', { realRotateHandle: true });
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  return surface;
}

type Box = { x: number, y: number, width: number, height: number };
const inside = (inner: Box, outer: Box, slack = 0.5) => inner.x >= outer.x - slack && inner.y >= outer.y - slack &&
  inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;

/** Each grip: whole on the page surface, and what the pointer meets at its centre. */
async function grips(object: Locator, selector: string) {
  return object.evaluate((node, sel) => {
    const surface = node.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
    return [...node.querySelectorAll(sel)].filter(grip => grip.parentElement === node).map(grip => {
      const r = grip.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        name: grip.getAttribute('aria-label') || grip.className.toString(),
        box: { x: r.left, y: r.top, width: r.width, height: r.height },
        centre: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
        surface: { x: surface.left, y: surface.top, width: surface.width, height: surface.height },
        grabbable: !!hit && (hit === grip || grip.contains(hit)),
      };
    });
  }, selector);
}

test('a text box typed close to the right page edge lies whole on the page, every grip grabbable', async ({ page }, info) => {
  const surface = await open(page, info);
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Text');
  const before = await revision(page);
  const at = { x: sheet.x + sheet.width - 24, y: sheet.y + 200 };
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.mouse.click(at.x, at.y);
  const editor = surface.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeVisible();
  await page.keyboard.type('Edge text box', { delay: 20 });
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await selectAllObjects(page);
  const box = surface.locator('.oo-pdf-object.type-text').last();
  if (!(await box.getAttribute('class'))?.includes('is-selected')) await box.click();
  await expect(box).toHaveClass(/is-selected/);
  await page.waitForTimeout(400);
  const frame = (await box.boundingBox())!;
  const surfaceBox = (await surface.boundingBox())!;
  await page.screenshot({ path: info.outputPath('text-edge.png'), clip: {
    x: surfaceBox.x + surfaceBox.width - 320, y: frame.y - 60, width: 380, height: frame.height + 120 } });
  expect(inside(frame, surfaceBox), `text box on the page: ${JSON.stringify(frame)} in ${JSON.stringify(surfaceBox)}`).toBe(true);
  const handles = await grips(box, '.oo-pdf-resize');
  expect(handles.length).toBeGreaterThanOrEqual(4);
  for (const handle of handles) {
    expect(inside(handle.box, handle.surface), `${handle.name}: whole on the page`).toBe(true);
    expect(handle.grabbable, `${handle.name}: takes the pointer at its centre`).toBe(true);
  }
  // The east grip pulls the right edge in.
  const east = handles.find(handle => / e( |$)/.test(handle.name) || / ne( |$)/.test(handle.name))!;
  const resized = await revision(page);
  await page.mouse.move(east.centre.x, east.centre.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(east.centre.x - 30, east.centre.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(resized);
  await expect.poll(async () => (await box.boundingBox())!.width).toBeLessThan(frame.width - 15);
});

test('an arrow drawn past the right page edge keeps its end grip on the page, and the grip pulls the end', async ({ page }, info) => {
  const surface = await open(page, info);
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Arrow');
  const before = await revision(page);
  const from = { x: sheet.x + sheet.width - 180, y: sheet.y + 260 };
  const to = { x: sheet.x + sheet.width + 40, y: sheet.y + 300 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await selectAllObjects(page);
  const arrow = surface.locator('.oo-pdf-object.type-arrow').last();
  if (!(await arrow.getAttribute('class'))?.includes('is-selected')) {
    // Press on the shaft, inside the page.
    const t = 0.3;
    await page.mouse.click(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
  }
  await expect(arrow).toHaveClass(/is-selected/);
  await page.waitForTimeout(400);
  const surfaceBox = (await surface.boundingBox())!;
  await page.screenshot({ path: info.outputPath('arrow-edge.png'), clip: {
    x: surfaceBox.x + surfaceBox.width - 260, y: from.y - 80, width: 340, height: 180 } });
  const ends = await grips(arrow, '.oo-pdf-arrow-endpoint');
  expect(ends.map(end => end.name)).toEqual(['Move arrow start', 'Move arrow end']);
  for (const end of ends) {
    expect(inside(end.box, end.surface), `${end.name}: whole on the page`).toBe(true);
    expect(end.grabbable, `${end.name}: takes the pointer at its centre`).toBe(true);
  }
  // Pull the end grip 60 px to the left: the arrow's end comes onto the page by that much, its start stays.
  const end = ends[1];
  const startBefore = ends[0].centre;
  const arrowBefore = (await arrow.boundingBox())!;
  const moved = await revision(page);
  await page.mouse.move(end.centre.x, end.centre.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(end.centre.x - 60, end.centre.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(moved);
  await expect.poll(async () => (await arrow.boundingBox())!.width).toBeLessThan(arrowBefore.width - 40);
  const after = await grips(arrow, '.oo-pdf-arrow-endpoint');
  expect(Math.hypot(after[0].centre.x - startBefore.x, after[0].centre.y - startBefore.y), 'the start stays').toBeLessThan(2);
  expect(inside(after[1].box, after[1].surface), 'the end grip is on the page').toBe(true);
});
