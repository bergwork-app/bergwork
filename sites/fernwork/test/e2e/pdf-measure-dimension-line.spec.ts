import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

// Request 2026-12-22 on dimension chains: they snap to points, can be moved afterwards but only parallel to themselves,
// and their text size is adjustable. As in CAD: the measured points stay, the line moves across them, extension lines grow.
// Save downloads the file instead of opening the browser's save dialog.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

type Point = { x: number; y: number };
const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
const tool = async (page: Page, group: 'Add' | 'Markup', name: string) =>
  (await openToolbarPopover(page, group)).getByRole('button', { name, exact: true }).click();
async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await waitIdle(page);
}
const centre = async (page: Page, selector: string, index = 0) => {
  const box = (await page.locator(selector).nth(index).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const points = '.oo-pdf-measure-handle:not(.is-add)';
const saved = async (page: Page, name: string) => {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  return { bytes, items: (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0].items };
};

test('a dimension snaps to a drawn shape and its line moves only parallel to itself', { tag: '@critical' }, async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await tool(page, 'Add', 'Rect');
  // On the free paper beside the title, clear of the floating bars.
  await drag(page, await at(page, 0.55, 0.14), await at(page, 0.85, 0.2));
  const rect = (await page.locator('.oo-pdf-object.type-rect').boundingBox())!;

  await tool(page, 'Markup', 'Distance');
  const mark = page.locator('.oo-pdf-measure-snap');
  await page.mouse.move(rect.x + rect.width / 2 + 3, rect.y + 4, { steps: 3 });
  await expect(mark).toHaveAttribute('data-snap', 'middle');
  await page.mouse.move(rect.x + 4, rect.y + 4, { steps: 3 });
  await expect(mark).toHaveAttribute('data-snap', 'end');
  await page.mouse.click(rect.x + 4, rect.y + 4);
  await page.mouse.move(rect.x + rect.width - 4, rect.y + 4, { steps: 4 });
  await expect(mark).toHaveAttribute('data-snap', 'end');
  await page.screenshot({ path: info.outputPath('1-fang.png') });
  await page.mouse.click(rect.x + rect.width - 4, rect.y + 4);
  await waitIdle(page);

  await selectPdfTool(page, 'Select');
  const line = await centre(page, '.oo-pdf-measure-hit');
  await page.mouse.click(line.x - rect.width / 5, line.y);
  await expect(page.locator(points)).toHaveCount(2);
  const before = [await centre(page, points, 0), await centre(page, points, 1)];
  const value = await page.locator('.oo-pdf-measure-chip strong').innerText();
  // Pulled up and sideways: only the part across the line counts.
  await drag(page, { x: line.x - rect.width / 5, y: line.y }, { x: line.x - rect.width / 5 + 45, y: line.y - 40 });
  const after = [await centre(page, points, 0), await centre(page, points, 1)];
  expect(after).toEqual(before);
  expect(await page.locator('.oo-pdf-measure-chip strong').innerText()).toBe(value);
  await page.screenshot({ path: info.outputPath('2-parallel.png') });
  const first = await saved(page, 'dimension-offset');
  expect(first.items).toHaveLength(1);
  expect(Math.abs(first.items[0].points[0].y - first.items[0].points[1].y)).toBeLessThan(0.05);
  expect(first.items[0].dimension.offset).toBeGreaterThan(15);

  // Undo puts the line back on its points, Redo moves it out again.
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  expect((await saved(page, 'dimension-undo')).items[0].dimension.offset).toBeCloseTo(0, 3);
  await page.keyboard.press('Control+Shift+z');
  await waitIdle(page);
  const path = info.outputPath('saved.pdf');
  writeFileSync(path, first.bytes);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  await expect(page.locator('.oo-pdf-measure-hit')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('3-neu-geoeffnet.png') });
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

test('a chain shows each section; points go in and out; its style is set and remembered', async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await tool(page, 'Markup', 'Dimension chain');
  await page.keyboard.down('Alt');
  for (const x of [0.5, 0.65, 0.9]) {
    const p = await at(page, x, 0.17);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.click(p.x, p.y);
  }
  await page.keyboard.up('Alt');
  await page.keyboard.press('Enter');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  const pick = await at(page, 0.54, 0.17);
  await page.mouse.click(pick.x, pick.y);
  await expect(page.locator(points)).toHaveCount(3);

  // The small handle in a section puts a point in; Delete takes the picked one out.
  const add = await centre(page, '.oo-pdf-measure-handle.is-add', 1);
  await drag(page, add, { x: add.x + 20, y: add.y });
  await expect(page.locator(points)).toHaveCount(4);
  const second = await centre(page, points, 1);
  await page.mouse.click(second.x, second.y);
  await page.keyboard.press('Delete');
  await expect(page.locator(points)).toHaveCount(3);

  await page.getByRole('button', { name: 'Measurement style' }).click();
  const panel = page.getByRole('dialog', { name: 'Measurement style' });
  await panel.getByRole('textbox', { name: 'Size' }).fill('18');
  await panel.getByRole('textbox', { name: 'Size' }).press('Enter');
  await waitIdle(page);
  await panel.getByRole('combobox', { name: 'Ends' }).selectOption('arrow');
  await waitIdle(page);
  await panel.getByRole('combobox', { name: 'Decimals' }).selectOption('1');
  await waitIdle(page);
  await page.screenshot({ path: info.outputPath('4-stil.png') });
  await panel.getByRole('button', { name: 'Use for new measurements' }).click();
  await page.keyboard.press('Escape');
  const { items } = await saved(page, 'chain');
  expect(items).toHaveLength(1);
  expect(items[0].kind).toBe('chain');
  expect(items[0].points).toHaveLength(3);
  expect(items[0].dimension).toMatchObject({ fontSize: 18, ends: 'arrow', precision: 1 });

  // The next one starts with that style, also after a reload.
  const stored = await page.evaluate(() => Object.values(localStorage).find(value => value.includes('"dimension"')));
  expect(JSON.parse(stored!).dimension).toMatchObject({ fontSize: 18, ends: 'arrow', precision: 1 });

  // The chip's own Delete button, with the mouse.
  await page.mouse.click(pick.x, pick.y);
  await page.locator('.oo-pdf-measure-chip').getByRole('button', { name: 'Delete measurement' }).click();
  await expect(page.locator('.oo-pdf-measure-hit')).toHaveCount(0);
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

test('a distance that became a chain comes back with Undo and can be edited on, after Redo too', async ({ page }) => {
  test.setTimeout(120_000);
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await tool(page, 'Markup', 'Distance');
  await page.keyboard.down('Alt');
  for (const x of [0.5, 0.9]) { const p = await at(page, x, 0.17); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); }
  await page.keyboard.up('Alt');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  const pick = await at(page, 0.56, 0.17);
  await page.mouse.click(pick.x, pick.y);
  await expect(page.locator(points)).toHaveCount(2);
  // The point put in writes another PDF annotation (PolyLine for Line): Undo and Redo change which object it is.
  const add = await centre(page, '.oo-pdf-measure-handle.is-add');
  await drag(page, add, { x: add.x + 30, y: add.y });
  await expect(page.locator(points)).toHaveCount(3);
  const pull = async () => {
    await page.keyboard.press('Escape');
    const line = (await page.locator('.oo-pdf-measure-hit').boundingBox())!;
    const grab = { x: line.x + 30, y: line.y + line.height / 2 };
    await page.mouse.click(grab.x, grab.y);
    await expect(page.locator('.oo-pdf-measure-chip')).toBeVisible();
    await drag(page, grab, { x: grab.x, y: grab.y - 30 });
  };
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await pull();
  let { items } = await saved(page, 'chain-undone');
  expect(items.map((item: any) => [item.kind, item.points.length])).toEqual([['distance', 2]]);
  expect(Math.abs(items[0].dimension.offset)).toBeGreaterThan(15);
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await page.keyboard.press('Control+Shift+z');
  await waitIdle(page);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await expect(page.locator('.oo-pdf-measure-hit')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await waitIdle(page);
  await pull();
  ({ items } = await saved(page, 'chain-redone'));
  expect(items.map((item: any) => item.kind)).toEqual(['distance']);
  expect(Math.abs(items[0].dimension.offset)).toBeGreaterThan(15);
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

test('the chosen chain keeps its grips above the area drawn along the same edge', async ({ page }) => {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  const draw = async (name: string, vertices: number[][]) => {
    await tool(page, 'Markup', name);
    await page.keyboard.down('Alt');
    for (const [x, y] of vertices) {
      const p = await at(page, x, y);
      await page.mouse.click(p.x, p.y);
    }
    await page.keyboard.up('Alt');
    await page.keyboard.press('Enter');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
  };
  await draw('Dimension chain', [[0.35, 0.3], [0.55, 0.3], [0.8, 0.3]]);
  const line = await at(page, 0.41, 0.3);
  await drag(page, line, { x: line.x + 25, y: line.y - 40 });
  await draw('Area', [[0.35, 0.3], [0.8, 0.3], [0.8, 0.5], [0.35, 0.5]]);
  await page.mouse.click(line.x, line.y - 40);
  await expect(page.locator(points)).toHaveCount(3);
  const mid = await centre(page, points, 1);
  const area = page.locator('.oo-pdf-measure-item:not(.is-dimension) .oo-pdf-measure-hit');
  const before = await area.getAttribute('d');
  await drag(page, mid, { x: mid.x + 35, y: mid.y });
  await expect(page.locator(points)).toHaveCount(3);
  expect((await centre(page, points, 1)).x).toBeGreaterThan(mid.x + 25);
  await expect(area).toHaveAttribute('d', before!);
});

// Request 2026-12-26: taken in the middle a dimension moves, chosen or not. The grip for a new point sat right there and turned it into a chain.
for (const [name, from, to] of [['long', [0.5, 0.17], [0.9, 0.17]], ['short', [0.6, 0.17], [0.67, 0.17]], ['upright', [0.6, 0.12], [0.6, 0.3]]] as const) {
  test(`a ${name} dimension taken in its middle moves, chosen or not; the plus beside it adds a point`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, await planFixture());
    await tool(page, 'Markup', 'Distance');
    await page.keyboard.down('Alt');
    for (const [x, y] of [from, to]) { const p = await at(page, x, y); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); }
    await page.keyboard.up('Alt');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    const upright = from[0] === to[0], middle = await at(page, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
    const pulled = upright ? { x: middle.x + 30, y: middle.y } : { x: middle.x, y: middle.y + 30 };
    // First not chosen; back with Undo; then chosen (the drag before chose it).
    for (const when of ['not chosen', 'chosen']) {
      await expect(page.locator(points)).toHaveCount(when === 'chosen' ? 2 : 0);
      if (when === 'chosen') await page.screenshot({ path: info.outputPath(`${name}-chosen.png`) });
      await page.keyboard.down('Alt');
      await drag(page, middle, pulled);
      await page.keyboard.up('Alt');
      const { items } = await saved(page, `moved-${when.replace(' ', '-')}`);
      expect(items.map((item: any) => [item.kind, item.points.length]), when).toEqual([['distance', 2]]);
      expect(Math.abs(items[0].dimension.offset), when).toBeGreaterThan(10);
      await page.keyboard.press('Control+z');
      await waitIdle(page);
      // Undo may let the dimension go.
      if (!await page.locator(points).count()) await page.mouse.click(middle.x, middle.y);
      await expect(page.locator(points)).toHaveCount(2);
    }

    // The plus: named, and clear of the line's own reach, the ends and the value field.
    const plus = page.locator('.oo-pdf-measure-handle.is-add');
    await expect(plus).toHaveCount(1);
    await expect(plus.locator('title')).toHaveText('Add a point');
    const grip = (await plus.boundingBox())!, spot = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    // On the other side than the value: below, and left of a line drawn downwards.
    expect(upright ? middle.x - spot.x : spot.y - middle.y).toBeGreaterThan(10);
    expect(upright ? Math.abs(spot.x - middle.x) - grip.width / 2 : Math.abs(spot.y - middle.y) - grip.height / 2).toBeGreaterThan(6);
    for (const other of [page.locator(points).nth(0), page.locator(points).nth(1), page.locator('.oo-pdf-measure-chip')]) {
      const box = (await other.boundingBox())!;
      expect(box.x >= grip.x + grip.width || grip.x >= box.x + box.width || box.y >= grip.y + grip.height || grip.y >= box.y + box.height).toBe(true);
    }
    await page.keyboard.down('Alt');
    await drag(page, spot, pulled);
    await page.keyboard.up('Alt');
    await expect(page.locator(points)).toHaveCount(3);
    const { items } = await saved(page, 'added');
    expect(items.map((item: any) => [item.kind, item.points.length])).toEqual([['chain', 3]]);
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}
