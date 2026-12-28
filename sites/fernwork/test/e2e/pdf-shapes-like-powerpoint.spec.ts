import { expect, test, type Page } from '@playwright/test';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, selectPdfTool } from './util';

// Request 2026-12-22: rectangles and ellipses should behave as in PowerPoint, and did not. Real mouse and keys, shipped defaults, the rotate handle as the product shows it.
// Save downloads the file instead of opening the browser's save dialog.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

type Point = { x: number; y: number };
const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
async function drag(page: Page, from: Point, to: Point, ...keys: string[]) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const key of keys) await page.keyboard.down(key);
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  for (const key of keys) await page.keyboard.up(key);
  await waitIdle(page);
}
const box = async (page: Page, type: string, index = 0) => (await page.locator(`.oo-pdf-object.type-${type}`).nth(index).boundingBox())!;
const middle = (r: { x: number; y: number; width: number; height: number }) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const near = (a: number, b: number, tolerance = 2.5) => expect(Math.abs(a - b), `${a} ≈ ${b}`).toBeLessThanOrEqual(tolerance);
async function start(page: Page) {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  return recorder;
}
async function lines(page: Page) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'shapes');
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!;
  return Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict))
    .filter(dict => String(dict.get(PDFName.of('Subtype'))) === '/Line')
    .map(dict => dict.lookup(PDFName.of('L'), PDFArray).asArray().map((value: any) => value.asNumber()));
}

test('Shift draws a square and a straight line, Ctrl draws from the centre', { tag: '@critical' }, async ({ page }, info) => {
  const recorder = await start(page);
  await selectPdfTool(page, 'Rect');
  await drag(page, await at(page, 0.2, 0.8), await at(page, 0.4, 0.85), 'Shift');
  const square = await box(page, 'rect');
  near(square.width, square.height);
  // The size at the pointer is the square's, not the pointer's distance.
  await selectPdfTool(page, 'Rect');
  const free = await at(page, 0.75, 0.6);
  await page.keyboard.down('Shift');
  await page.mouse.move(free.x, free.y);
  await page.mouse.down();
  await page.mouse.move(free.x + 60, free.y + 20, { steps: 4 });
  await expect(page.locator('.oo-pdf-gesture-readout')).toHaveText(/^(\d+) × \1 pt$/u);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await waitIdle(page);
  await selectPdfTool(page, 'Ellipse');
  const centre = await at(page, 0.6, 0.85);
  await drag(page, centre, { x: centre.x + 60, y: centre.y + 30 }, 'Control');
  const ellipse = await box(page, 'ellipse');
  near(middle(ellipse).x, centre.x);
  near(middle(ellipse).y, centre.y);
  near(ellipse.width, 120, 5);
  await selectPdfTool(page, 'Arrow');
  const from = await at(page, 0.75, 0.8);
  await drag(page, from, { x: from.x + 110, y: from.y + 14 }, 'Shift');
  await page.screenshot({ path: info.outputPath('zeichnen.png') });
  const [[, y1, , y2]] = await lines(page);
  near(y1, y2, 0.05);
  expect(recorder.errors).toEqual([]);
});

test('a shape has eight handles; Ctrl resizes about its centre', async ({ page }, info) => {
  const recorder = await start(page);
  await selectPdfTool(page, 'Rect');
  await drag(page, await at(page, 0.4, 0.8), await at(page, 0.55, 0.88));
  const shape = page.locator('.oo-pdf-object.type-rect.is-selected');
  await expect(shape.locator('.oo-pdf-resize')).toHaveCount(8);
  const before = await box(page, 'rect');
  const grip = async (name: string) => middle((await shape.locator(`.oo-pdf-resize.${name}`).boundingBox())!);
  let g = await grip('e');
  await drag(page, g, { x: g.x + 40, y: g.y + 25 }, 'Alt');
  const wider = await box(page, 'rect');
  near(wider.x, before.x);
  near(wider.height, before.height);
  near(wider.width - before.width, 40);
  g = await grip('se');
  await drag(page, g, { x: g.x + 30, y: g.y + 20 }, 'Control');
  const grown = await box(page, 'rect');
  near(middle(grown).x, middle(wider).x);
  near(middle(grown).y, middle(wider).y);
  near(grown.width - wider.width, 60);
  await page.screenshot({ path: info.outputPath('griffe.png') });
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  near((await box(page, 'rect')).width, wider.width);
  expect(recorder.errors).toEqual([]);
});

test('a selection turns with the mouse and scales from every corner, its arrow too', { tag: '@critical' }, async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await start(page);
  await selectPdfTool(page, 'Rect');
  await drag(page, await at(page, 0.3, 0.55), await at(page, 0.4, 0.62));
  await selectPdfTool(page, 'Arrow');
  await drag(page, await at(page, 0.5, 0.65), await at(page, 0.65, 0.65), 'Shift');
  const [[ax1, , ax2]] = await lines(page);
  await selectPdfTool(page, 'Select');
  await drag(page, await at(page, 0.25, 0.5), await at(page, 0.72, 0.72));
  const frame = page.locator('.oo-pdf-multi-selection');
  await expect(frame).toBeVisible();
  await expect(page.locator('.oo-pdf-multi-grips > .oo-pdf-resize')).toHaveCount(4);

  // From the top left corner: the bottom right one stays.
  const before = (await frame.boundingBox())!;
  await drag(page, { x: before.x, y: before.y }, { x: before.x + before.width / 4, y: before.y + before.height / 4 });
  const smaller = (await frame.boundingBox())!;
  near(smaller.x + smaller.width, before.x + before.width, 4);
  near(smaller.width / before.width, 0.75, 0.05);
  const [[sx1, , sx2]] = await lines(page);
  near((sx2 - sx1) / (ax2 - ax1), 0.75, 0.05);

  // Just outside a corner, as with one shape: a quarter turn, stepped by Shift.
  const c = middle(smaller);
  const grab = { x: smaller.x + smaller.width + 12, y: smaller.y - 12 };
  const r = { x: grab.x - c.x, y: grab.y - c.y };
  await drag(page, grab, { x: c.x - r.y, y: c.y + r.x }, 'Shift');
  await page.screenshot({ path: info.outputPath('gedreht.png') });
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCSS('transform', /matrix\(0, 1, -1, 0|matrix\(-?\d?\.?\d*e-\d+, 1/);
  const [[tx1, ty1, tx2, ty2]] = await lines(page);
  near(tx1, tx2, 0.5);
  near(Math.abs(ty2 - ty1), sx2 - sx1, 0.5);
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  const [[ux1, uy1, , uy2]] = await lines(page);
  near(uy1, uy2, 0.1);
  near(ux1, sx1, 0.1);
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

test('a click on a shape\'s edge takes the shape, not the text under it; Ctrl+drag drops a copy', { tag: '@critical' }, async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await start(page);
  // Right over a line of the page's text.
  await selectPdfTool(page, 'Select');
  const text = (await page.locator('.oo-pdf-textbox').first().boundingBox())!;
  await selectPdfTool(page, 'Rect');
  await drag(page, { x: text.x + 4, y: text.y + text.height / 2 }, { x: text.x + 104, y: text.y + text.height / 2 + 60 });
  const away = await at(page, 0.95, 0.95);
  await page.mouse.click(away.x, away.y);
  const rect = await box(page, 'rect');
  const edge = { x: rect.x + 24, y: rect.y + 1 };
  await page.mouse.click(edge.x, edge.y);
  await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);

  // The copy lands where the pointer let go, the original stays; pressed straight away, without selecting first.
  await page.mouse.click(away.x, away.y);
  await page.keyboard.down('Control');
  await drag(page, edge, { x: edge.x + 83, y: edge.y + 91 });
  await page.keyboard.up('Control');
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(2);
  const [a, b] = [await box(page, 'rect', 0), await box(page, 'rect', 1)].sort((p, q) => p.y - q.y);
  near(a.x, rect.x);
  near(a.y, rect.y);
  near(b.x - a.x, 83, 8); // the drop may snap
  near(b.y - a.y, 91, 8);

  // Shift+click adds the other shape, again over the text; Ctrl+drag copies both.
  await page.mouse.click(away.x, away.y);
  await page.mouse.click(edge.x, edge.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(b.x + b.width - 20, b.y + b.height - 1);
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);
  await page.keyboard.down('Control');
  await drag(page, edge, { x: edge.x + 170, y: edge.y + 40 });
  await page.keyboard.up('Control');
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(4);
  await page.screenshot({ path: info.outputPath('kopiert.png') });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(2);
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

test('the bar of a shape is away while it is dragged, also when the drag selects it', async ({ page }) => {
  const recorder = await start(page), bar = page.locator('.oo-pdf-mini-toolbar');
  await selectPdfTool(page, 'Ellipse');
  await drag(page, await at(page, 0.6, 0.8), await at(page, 0.75, 0.88));
  await selectPdfTool(page, 'Select');
  for (const selected of [false, true]) {
    if (!selected) {
      await page.keyboard.press('Escape');
      const free = await at(page, 0.92, 0.7);
      await page.mouse.click(free.x, free.y);
      await expect(page.locator('.oo-pdf-object.type-ellipse.is-selected')).toHaveCount(0);
      await expect(bar).toHaveCount(0);
    }
    const ellipse = await box(page, 'ellipse'), c = middle(ellipse);
    // On its line between two handles: at the top there is one once it is selected.
    const edge = { x: c.x - ellipse.width / 2 * Math.SQRT1_2 + 1, y: c.y - ellipse.height / 2 * Math.SQRT1_2 + 1 };
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(edge.x - step * 8, edge.y - step * 3);
      await page.waitForTimeout(40);
      if (step > 1) await expect(bar.filter({ visible: true }), `step ${step}, ${selected ? 'selected' : 'not selected'} before`).toHaveCount(0, { timeout: 100 });
    }
    await page.mouse.up();
    await waitIdle(page);
    await expect(bar).toBeVisible();
    near((await box(page, 'ellipse')).x, ellipse.x - 64, 14);
  }
  expect(recorder.errors).toEqual([]);
});

test('a freehand drawing scales at its handles; the tools keep their last look after a reload', async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await start(page);
  await selectPdfTool(page, 'Rect');
  const bar = page.getByRole('toolbar', { name: 'Rect options' });
  await bar.getByLabel('Stroke color').fill('#cc0000');
  await bar.getByRole('textbox', { name: 'Stroke width' }).fill('5');
  await bar.getByRole('textbox', { name: 'Stroke width' }).press('Enter');
  await selectPdfTool(page, 'Draw');
  const from = await at(page, 0.55, 0.12);
  await drag(page, from, { x: from.x + 120, y: from.y + 50 });
  await selectPdfTool(page, 'Select');
  await page.mouse.click(from.x + 60, from.y + 25);
  const drawing = page.locator('.oo-pdf-object.type-draw.is-selected');
  await expect(drawing.locator('.oo-pdf-resize')).toHaveCount(8);
  const before = await box(page, 'draw');
  const grip = middle((await drawing.locator('.oo-pdf-resize.se').boundingBox())!);
  await drag(page, grip, { x: grip.x + 60, y: grip.y + 40 });
  const after = await box(page, 'draw');
  near(after.x, before.x);
  near(after.width - before.width, 60);
  near(after.height - before.height, 40);
  // The stroke itself grew with its box: its lower end is still on the ink.
  await page.mouse.click((await at(page, 0.95, 0.95)).x, (await at(page, 0.95, 0.5)).y);
  await page.mouse.click(after.x + after.width - 4, after.y + after.height - 4);
  await expect(drawing).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('freihand.png') });

  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-page-surface'), undefined, { timeout: 60_000 });
  await selectPdfTool(page, 'Rect');
  await expect(bar.getByLabel('Stroke color')).toHaveValue('#cc0000');
  await expect(bar.getByRole('textbox', { name: 'Stroke width' })).toHaveValue('5');
  expect(recorder.errors).toEqual([]);
});
