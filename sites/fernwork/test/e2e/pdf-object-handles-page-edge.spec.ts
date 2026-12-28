import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, scrollClearOfFloatingToolbar, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { shippedDefaults } from './support/editor';

// The page surface clips its overlays (overflow: clip). The resize handles of a shape, an image and a new text box
// stuck out 6 px past the object, so at the right (or top) page edge they were cut off and their centre hit the page:
// such an object could not be pulled by those corners (session 2026-11-18, review point 6, finding C; text frames got
// the same rule in f754457a2). At the edge a handle now moves inward just enough to stay whole on the page.

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.describe.configure({ timeout: 180_000 });

type Kind = 'rect' | 'image' | 'text';

// 120 x 80 px of plain blue.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAAAg0lEQVR42u3QQQ0AAAgEoEtiMBMbyxbOBxsJSPVwIApEi0a0aNEWRItG' +
  'tGjRFkSLRrRo0YgWjWjRohEtGtGiRSNaNKJFi0a0aESLFo1o0YgWLRrRohEtWjSiRSNatGhEi0a0aNGIFo1o0aIRLRrRokUjWjSiRYtGtGhEixaNaNGI' +
  '/mMBfhPis9N0aUgAAAAASUVORK5CYII=', 'base64');

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function open(page: Page, testInfo: TestInfo) {
  const file = testInfo.outputPath('edge.pdf');
  const doc = await PDFDocument.create();
  const pdfPage = doc.addPage([595, 842]);
  pdfPage.drawText('A line in the middle of the page', { x: 90, y: 420, size: 14,
    font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  return surface;
}

async function create(page: Page, surface: Locator, kind: Kind) {
  const box = (await surface.boundingBox())!;
  const before = await revision(page);
  if (kind === 'rect') {
    await selectPdfTool(page, 'Rect');
    await page.mouse.move(box.x + box.width * 0.5, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + 200, { steps: 6 });
    await page.mouse.up();
  } else if (kind === 'image') {
    await page.locator('.oo-pdf-shell input[type="file"][accept*="image/"]').first()
      .setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: PNG });
    // The image tool takes a click once the file is read.
    await expect(page.locator('.oo-pdf-shell').getByText('blue.png', { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(500);
    await page.mouse.click(box.x + box.width * 0.6, box.y + 160);
  } else {
    await selectPdfTool(page, 'Text');
    await page.mouse.click(box.x + box.width * 0.55, box.y + 160);
    const editor = surface.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.fill('Edge box');
    await editor.press('Control+Enter');
  }
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await selectAllObjects(page);
  const object = surface.locator(`.oo-pdf-object.type-${kind}`).last();
  await expect(object).toBeVisible();
  return object;
}

async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 6 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
  await page.mouse.up();
}

for (const kind of ['rect', 'image', 'text'] as Kind[]) {
  test(`a ${kind} at the top right page corner keeps its handles whole on the page and grabbable`, async ({ page }, testInfo) => {
    const surface = await open(page, testInfo);
    const object = await create(page, surface, kind);
    if (!(await object.getAttribute('class'))?.includes('is-selected')) await object.click();
    await expect(object).toHaveClass(/is-selected/);
    await page.waitForTimeout(500);

    // Move it into the top right corner of the page (the body, not a handle).
    const sheet = (await surface.boundingBox())!;
    const box = (await object.boundingBox())!;
    const before = await revision(page);
    await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      sheet.x + sheet.width - (box.x + box.width) - 0.5, sheet.y - box.y + 0.5);
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    await expect.poll(async () => {
      const at = (await object.boundingBox())!;
      return Math.max(sheet.x + sheet.width - (at.x + at.width), at.y - sheet.y);
    }, { message: 'the object touches the right and the top page edge', timeout: 20_000 }).toBeLessThan(2);
    if (!(await object.getAttribute('class'))?.includes('is-selected')) await object.click();
    await expect(object).toHaveClass(/is-selected/);
    await scrollClearOfFloatingToolbar(page, object);
    const at = (await object.boundingBox())!;
    const surfaceBox = (await surface.boundingBox())!;
    await page.screenshot({ path: testInfo.outputPath(`edge-${kind}.png`), clip: {
      x: surfaceBox.x + surfaceBox.width - Math.max(260, at.width + 60), y: Math.max(0, surfaceBox.y - 40),
      width: Math.max(300, at.width + 100), height: at.height + 120 } });

    // Every handle shown lies whole on the page, and its centre takes the pointer (a handle that would sit on another
    // one is rendered hidden, data-page-edge, page-edge-grips-last).
    const handles = object.locator(':scope > .oo-pdf-resize:not([data-page-edge="hidden"])');
    expect(await handles.count()).toBeGreaterThanOrEqual(4);
    for (const handle of await handles.all()) {
      const name = String(await handle.getAttribute('class'));
      const rect = (await handle.boundingBox())!;
      expect(rect.x + rect.width, `${name}: inside the right page edge`).toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width + 0.5);
      expect(rect.y, `${name}: inside the top page edge`).toBeGreaterThanOrEqual(surfaceBox.y - 0.5);
      expect(rect.x, `${name}: inside the left page edge`).toBeGreaterThanOrEqual(surfaceBox.x - 0.5);
      const hit = await handle.evaluate((node: Element) => {
        const r = node.getBoundingClientRect();
        const element = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (element?.closest('.oo-pdf-resize') === node) return 'handle';
        return element?.className?.toString() || element?.tagName || 'nothing';
      });
      expect(hit, `${name}: takes the pointer at its centre`).toBe('handle');
    }

    // And the NE corner really pulls: moved left and down, the object gets narrower and lower at the top, the west and
    // south edges stay (a text frame grows downwards when its text wraps).
    const ne = (await object.locator(':scope > .oo-pdf-resize.ne').boundingBox())!;
    const pullDown = Math.min(24, at.height * 0.4);
    const resized = await revision(page);
    await drag(page, { x: ne.x + ne.width / 2, y: ne.y + ne.height / 2 }, -40, pullDown);
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(resized);
    await expect.poll(async () => (await object.boundingBox())!.width, { message: 'NE pulls the east edge', timeout: 20_000 })
      .toBeLessThan(at.width - 25);
    const after = (await object.boundingBox())!;
    // A text box is as high as its text: there the north edge only must not run away.
    if (kind === 'text') expect(after.y - at.y, 'NE keeps the north edge on the box').toBeGreaterThan(-1);
    else expect(after.y - at.y, 'NE pulls the north edge').toBeGreaterThan(pullDown * 0.5);
    expect(Math.abs(after.x - at.x), 'the west edge stays').toBeLessThan(2);
    const south = after.y + after.height - at.y - at.height;
    // Made narrower, "Edge box" takes two lines, and the frame grows downwards by the second one (PDF-D1).
    if (kind === 'text') {
      expect(south, 'the south edge goes down with the second line').toBeGreaterThan(at.height * 0.5);
      expect(south, 'by one line only').toBeLessThan(at.height + 2);
    } else expect(Math.abs(south), 'the south edge stays').toBeLessThan(2);
  });
}
