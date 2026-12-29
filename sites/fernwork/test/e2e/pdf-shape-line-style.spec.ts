import { expect, test, type Page } from '@playwright/test';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, selectPdfTool } from './util';

// Rückmeldung 2026-12-22: shapes should behave like in PowerPoint; its Dashes: solid, dashed, dotted, dash-dot on every shape,
// from the tool bar, the mini toolbar and Properties, remembered with the tool, in the file as every program reads it.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
async function draw(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await selectPdfTool(page, tool);
  const [a, b] = [await at(page, ...from), await at(page, ...to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
}
const mini = (page: Page) => page.locator('.oo-pdf-mini-toolbar').getByRole('combobox', { name: 'Line style' });
async function dashes(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!;
  const list = Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict)).map(dict => {
    const border = dict.lookup(PDFName.of('BS'));
    const dash = border instanceof PDFDict ? border.lookup(PDFName.of('D')) : null;
    return { type: String(dict.get(PDFName.of('Subtype'))), dash: dash instanceof PDFArray ? dash.asArray().map((value: any) => value.asNumber()) : null };
  });
  return { bytes, list };
}

test('the line style of a drawn shape: picked, wider, undone, remembered, saved and reopened', { tag: '@critical' }, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await draw(page, 'Rect', [0.55, 0.12], [0.75, 0.18]);
  await expect(mini(page)).toHaveValue('solid');
  await mini(page).selectOption('dash');
  await waitIdle(page);
  await expect(mini(page)).toHaveValue('dash');
  await page.screenshot({ path: info.outputPath('gestrichelt.png') });
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await expect(mini(page)).toHaveValue('solid');
  await page.keyboard.press('Control+Shift+z');
  await waitIdle(page);
  await expect(mini(page)).toHaveValue('dash');

  // The drawing tool has its own, and keeps it.
  await selectPdfTool(page, 'Ellipse');
  const tool = page.locator('.oo-ui-bar').getByRole('combobox', { name: 'Line style' });
  await tool.selectOption('dot');
  await draw(page, 'Ellipse', [0.55, 0.22], [0.75, 0.28]);
  await draw(page, 'Arrow', [0.55, 0.32], [0.75, 0.34]);
  await expect(mini(page)).toHaveValue('dot');
  await page.screenshot({ path: info.outputPath('drei-formen.png') });
  const { bytes, list } = await dashes(page, 'linien');
  expect(list.map(item => item.type)).toEqual(['/Square', '/Circle', '/Line']);
  expect(list.map(item => item.dash)).toEqual([[8, 6], [2, 3], [2, 3]]);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);

  const file = info.outputPath('linien-wieder.pdf');
  writeFileSync(file, bytes);
  await gotoEditor(page);
  await openPdf(page, file);
  await selectPdfTool(page, 'Select');
  const rect = (await page.locator('.oo-pdf-object.type-rect').boundingBox())!;
  await page.mouse.click(rect.x + 3, rect.y + rect.height / 2);
  await expect(mini(page)).toHaveValue('dash');
  await mini(page).selectOption('solid');
  await waitIdle(page);
  expect((await dashes(page, 'linien-solid')).list.map(item => item.dash)).toEqual([null, [2, 3], [2, 3]]);
});

test('rounded corners: set for the tool, moved, turned, saved and reopened', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await selectPdfTool(page, 'Rect');
  const field = page.locator('.oo-ui-bar').getByLabel('Corner radius');
  await field.fill('14');
  await field.press('Enter');
  await draw(page, 'Rect', [0.55, 0.12], [0.75, 0.2]);
  const shape = page.locator('.oo-pdf-object.type-rect');
  const rounded = shape.locator('.oo-pdf-shape-picture path');
  await expect(rounded).toHaveAttribute('d', /C.*C.*C.*C/u);
  const old = (await shape.boundingBox())!;
  await page.mouse.move(old.x + old.width / 2, old.y + old.height / 2);
  await page.mouse.down();
  await page.mouse.move(old.x + old.width / 2 + 5, old.y + old.height / 2 + 80, { steps: 6 });
  await page.screenshot({ path: info.outputPath('runde-ecken-ziehen.png') });
  await page.mouse.up();
  await waitIdle(page);
  await page.screenshot({ path: info.outputPath('runde-ecken.png') });
  const { bytes } = await dashes(page, 'ecken');
  const saved = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!.lookup(0, PDFDict);
  expect((saved.lookup(PDFName.of('FWCornerRadius')) as any).decodeText()).toBe('14');
  const file = info.outputPath('ecken-wieder.pdf');
  writeFileSync(file, bytes);
  await gotoEditor(page);
  await openPdf(page, file);
  await expect(page.locator('.oo-pdf-object.type-rect .oo-pdf-shape-picture path')).toHaveAttribute('d', /C.*C.*C.*C/u);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

/** The dark pixels (the shape's own black, not the frame's blue) in a part of the page as it is shown. */
async function dark(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const picture = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) if (Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) < 110) count += 1;
    return count;
  }, picture);
}

// The frame lay on the shape's own line: whether it is dotted was hard to see just when it is being changed (2026-12-23).
test('the selection frame stands clear of the line of a shape, alone and in a group', async ({ page }, info) => {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await draw(page, 'Rect', [0.5, 0.12], [0.62, 0.2]);
  await mini(page).selectOption('dot');
  await waitIdle(page);
  await draw(page, 'Ellipse', [0.68, 0.12], [0.8, 0.2]);
  await selectPdfTool(page, 'Select');
  const shapes = { rect: page.locator('.oo-pdf-object.type-rect'), ellipse: page.locator('.oo-pdf-object.type-ellipse') };
  // The upper edge of the shape between its corner and its middle handle, with 2 px of paper above it.
  const edges = Object.fromEntries(await Promise.all(Object.entries(shapes).map(async ([name, shape]) => {
    const r = (await shape.boundingBox())!;
    return [name, { x: Math.round(r.x + r.width / 2 + 9), y: Math.round(r.y) - 2, width: Math.floor(r.width / 2 - 20), height: 9 }];
  })));
  const away = async () => {
    await page.keyboard.press('Escape');
    const free = await at(page, 0.9, 0.7);
    await page.mouse.click(free.x, free.y);
    await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(0);
    await page.waitForTimeout(200);
  };
  await away();
  const free = { rect: await dark(page, edges.rect), ellipse: await dark(page, edges.ellipse) };
  expect(Math.min(free.rect, free.ellipse), 'the lines are there').toBeGreaterThan(10);
  const press = async (name: 'rect' | 'ellipse') => {
    const r = (await shapes[name].boundingBox())!;
    await page.mouse.click(r.x + r.width / 2, r.y + 1);
    await page.mouse.move((await at(page, 0.9, 0.7)).x, (await at(page, 0.9, 0.7)).y);
  };
  for (const name of ['rect', 'ellipse'] as const) {
    await press(name);
    await expect(shapes[name]).toHaveClass(/is-selected/u);
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath(`rahmen-${name}.png`) });
    expect(Math.abs(await dark(page, edges[name]) - free[name]), `${name}: its line looks as before`).toBeLessThanOrEqual(3);
    await away();
  }
  await press('rect');
  await page.keyboard.down('Shift');
  await press('ellipse');
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath('rahmen-beide.png') });
  for (const name of ['rect', 'ellipse'] as const) {
    expect(Math.abs(await dark(page, edges[name]) - free[name]), `${name} in the group: its line looks as before`).toBeLessThanOrEqual(3);
  }
});

test('the corner radius of a finished rectangle: changed in its bar, undone, redone, saved', async ({ page }, info) => {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await draw(page, 'Rect', [0.55, 0.12], [0.75, 0.2]);
  const field = page.locator('.oo-pdf-mini-toolbar').getByLabel('Corner radius');
  await expect(field).toHaveValue('0');
  await field.fill('14');
  await field.press('Enter');
  await waitIdle(page);
  await expect(field).toHaveValue('14');
  await expect(page.locator('.oo-pdf-object.type-rect .oo-pdf-shape-picture path')).toHaveAttribute('d', /C.*C.*C.*C/u);
  await page.screenshot({ path: info.outputPath('radius-leiste.png') });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitIdle(page);
  await expect(field).toHaveValue('0');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitIdle(page);
  await expect(field).toHaveValue('14');
  const { bytes } = await dashes(page, 'radius');
  const saved = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!.lookup(0, PDFDict);
  expect((saved.lookup(PDFName.of('FWCornerRadius')) as any).decodeText()).toBe('14');
  // An ellipse has no corners.
  await draw(page, 'Ellipse', [0.55, 0.25], [0.75, 0.32]);
  await expect(mini(page)).toBeVisible();
  await expect(field).toHaveCount(0);
});

// Neither moves nor grows by a new style; taken for a move by nothing at all, it was shown and never written.
for (const [name, tool, type] of [['an arrow', 'Arrow', 'arrow'], ['a freehand line', 'Draw', 'draw']]) {
  test(`${name} already in the file: a new width and line style are saved, and undone`, async ({ page }, info) => {
    await gotoEditor(page);
    await openPdf(page, await planFixture());
    await draw(page, tool, [0.55, 0.32], [0.75, 0.4]);
    // The width stands in /BS, or in /Border as PDFium writes it for a solid line.
    const saved = async (file: string) => {
      const { bytes } = await dashes(page, file);
      const shape = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!.lookup(0, PDFDict);
      const style = shape.lookup(PDFName.of('BS')) as PDFDict | undefined, border = shape.lookup(PDFName.of('Border')) as PDFArray | undefined;
      return { bytes, look: { width: Number(style?.get(PDFName.of('W')) ?? border?.get(2)), dashed: String(style?.get(PDFName.of('S'))) === '/D' },
        frame: shape.lookup(PDFName.of('Rect'), PDFArray).asArray().map(Number), line: (shape.lookup(PDFName.of('L')) as PDFArray | undefined)?.asArray().map(Number) };
    };
    const before = await saved('vorher');
    const file = info.outputPath('vorher.pdf');
    writeFileSync(file, before.bytes);
    await gotoEditor(page);
    await openPdf(page, file);
    await selectPdfTool(page, 'Select');
    // Saving closes the bar: the shape is picked anew for each change.
    const pick = async () => {
      await page.keyboard.press('Escape');
      await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(0);
      const shape = (await page.locator(`.oo-pdf-object.type-${type}`).boundingBox())!;
      await page.mouse.click(shape.x + shape.width / 2, shape.y + shape.height / 2);
      await expect(mini(page)).toHaveValue('solid');
    };
    await pick();
    const width = page.locator('.oo-pdf-mini-toolbar').getByLabel('Width', { exact: true });
    await width.fill('7');
    await width.press('Enter');
    await waitIdle(page);
    const wide = await saved('breiter');
    expect(wide.look).toEqual({ width: 7, dashed: false });
    if (wide.line) {
      // The head reaches four stroke widths to each side; a frame that stayed as it was cut it off.
      expect(Math.min(wide.frame[2] - Math.max(wide.line[0], wide.line[2]), Math.min(wide.line[1], wide.line[3]) - wide.frame[1])).toBeGreaterThanOrEqual(28);
      wide.line.forEach((value, index) => expect(value, 'its ends stay').toBeCloseTo(before.line![index], 1));
    }
    await pick();
    await mini(page).selectOption('dash');
    await waitIdle(page);
    expect((await saved('gestrichelt')).look).toEqual({ width: 7, dashed: true });
    for (let step = 0; step < 2; step += 1) { await page.keyboard.press('Control+z'); await waitIdle(page); }
    expect((await saved('zurueck')).look).toEqual(before.look);
  });
}
