// A page with measurements and shapes is duplicated, its copy cropped, a shape on the copy deleted, and all of it undone. Copying and cropping both
// rewrite the page's annotations: every step has to mean the copy, and leave the first page alone.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { clickAndDownload, closeToolsDrawer, openPdfTools, selectDrawerTool, selectPdfTool, switchTab, uploadPdf } from './util';
import { waitIdle } from './support/editor';
import { createForeignMeasureFixture } from '../helpers/create-foreign-measure-fixture.mjs';

test.setTimeout(120_000);
const LEFT = 40, TOP = 30, RED = [560, 440, 640, 500], GREEN = [680, 440, 760, 500];
const sheet = (page: Page, index: number) => page.locator('.oo-pdf-sheet').nth(index);
const shapes = (page: Page, index: number) => sheet(page, index).locator('.oo-pdf-object.type-rect');
const measures = (page: Page, index: number) => sheet(page, index).locator('.oo-pdf-measure-item');
const settle = async (page: Page) => { await waitIdle(page); await page.waitForTimeout(500); await waitIdle(page); };

/** Where shapes and measurements stand on page `index`, in points from its upper left corner, and the page's size. */
const places = (page: Page, index: number) => sheet(page, index).evaluate(node => {
  const shown = node.querySelector('.oo-pdf-page-surface')! as any, surface = shown.getBoundingClientRect(), scale = surface.width / shown.pdfPageSize.width;
  if (!(scale > 0 && Number.isFinite(scale))) throw new Error('The page does not say its size.');
  const of = (selector: string) => [...node.querySelectorAll(selector)].map(item => item.getBoundingClientRect())
    .map(box => [(box.left + box.width / 2 - surface.left) / scale, (box.top + box.height / 2 - surface.top) / scale]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { size: [surface.width / scale, surface.height / scale], shapes: of('.oo-pdf-object.type-rect'), measures: of('.oo-pdf-measure-item .oo-pdf-measure-hit') };
});
type Places = Awaited<ReturnType<typeof places>>;
function same(now: Places, before: Places, [dx, dy]: [number, number], what: string) {
  for (const kind of ['shapes', 'measures'] as const) {
    expect(now[kind].length, `${what}: ${kind}`).toBe(before[kind].length);
    now[kind].forEach((place, at) => place.forEach((value, axis) => expect(Math.abs(value - before[kind][at][axis] - [dx, dy][axis]), `${what}: ${kind} ${at}`).toBeLessThan(1.5)));
  }
}
/** The squares of each page in the saved file, by their place. */
async function squares(page: Page, name: string) {
  const { path, bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), name);
  const pages = (await PDFDocument.load(bytes)).getPages();
  return { path, crop: pages.map(each => { const box = each.getCropBox(); return [box.x, box.y, box.width, box.height].map(Math.round); }),
    rects: pages.map(each => each.node.lookup(PDFName.of('Annots'), PDFArray).asArray().map((_, at) => each.node.lookup(PDFName.of('Annots'), PDFArray).lookup(at, PDFDict))
      .filter(item => item.get(PDFName.of('Subtype')) === PDFName.of('Square'))
      .map(item => item.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => Math.round(Number(value.toString()))))) };
}

async function open(page: Page, path: string) {
  const pdf = await PDFDocument.load(await createForeignMeasureFixture()), first = pdf.getPage(0);
  for (const [rect, colour] of [[RED, [1, 0, 0]], [GREEN, [0, 0.6, 0]]] as const) {
    first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [...rect], C: [0, 0, 1], IC: [...colour], F: 4 })));
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectPdfTool(page, 'Select');
  await expect(shapes(page, 0)).toHaveCount(2);
  await settle(page);
  const whole = await places(page, 0);
  // Red and green stand where the file says: what is measured here is the page, not nothing.
  same(whole, { ...whole, shapes: [RED, GREEN].map(([left, bottom, right, top]) => [(left + right) / 2, first.getHeight() - (bottom + top) / 2]) }, [0, 0], 'as opened');
  expect(whole.measures.length).toBeGreaterThan(1);
  return { whole, size: [first.getWidth(), first.getHeight()].map(Math.round) };
}
const goTo = async (page: Page, index: number) => {
  const pill = page.locator('.oo-pdf-page-pill input').first();
  await pill.fill(String(index + 1));
  await pill.press('Enter');
  await expect(pill).toHaveValue(String(index + 1));
  await sheet(page, index).scrollIntoViewIfNeeded();
  await settle(page);
};
async function duplicate(page: Page) {
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Duplicate', exact: true }).first().click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  await closeToolsDrawer(page);
  await selectPdfTool(page, 'Select');
  await settle(page);
}
/** Crops the page in sight, from its left and its upper edge as it is shown. */
async function crop(page: Page, left: number, top: number) {
  await selectDrawerTool(page, 'Crop & resize pages');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.locator('select:has(option[value="all"])').selectOption('current');
  await drawer.locator('select:has(option[value="pt"])').selectOption('pt');
  await drawer.getByLabel('left margin', { exact: true }).fill(String(left));
  await drawer.getByLabel('top margin', { exact: true }).fill(String(top));
  await drawer.getByRole('button', { name: 'Crop page', exact: true }).click();
  await expect(drawer.getByText('Crop pages: done')).toBeVisible();
  await closeToolsDrawer(page);
  await selectPdfTool(page, 'Select');
  await settle(page);
}
const undo = async (page: Page) => { await page.keyboard.press('Control+z'); await settle(page); };
const redo = async (page: Page) => { await page.keyboard.press('Control+Shift+z'); await settle(page); };

test('a page with measurements and shapes: duplicated, the copy cropped, a shape deleted there, undone', async ({ page }, info) => {
  const { whole, size } = await open(page, info.outputPath('page.pdf'));
  await duplicate(page);
  await goTo(page, 1);
  same(await places(page, 1), whole, [0, 0], 'the copy');
  await crop(page, LEFT, TOP);
  await goTo(page, 1);
  const cropped = await places(page, 1);
  same(cropped, whole, [-LEFT, -TOP], 'the cropped copy');
  expect(cropped.size.map(Math.round)).toEqual([size[0] - LEFT, size[1] - TOP]);

  await shapes(page, 1).first().click();
  await page.keyboard.press('Delete');
  await expect(shapes(page, 1)).toHaveCount(1);
  await settle(page);
  await expect(shapes(page, 0)).toHaveCount(2);
  same({ ...(await places(page, 1)) }, { ...cropped, shapes: cropped.shapes.slice(1) }, [0, 0], 'after Delete');
  const deleted = await squares(page, 'deleted');
  expect(deleted.rects).toEqual([[RED, GREEN], [GREEN]]);
  expect(deleted.crop).toEqual([[0, 0, ...size], [LEFT, 0, size[0] - LEFT, size[1] - TOP]]);

  await undo(page);
  await expect(shapes(page, 1)).toHaveCount(2);
  same(await places(page, 1), cropped, [0, 0], 'Delete undone');
  expect((await squares(page, 'undone')).rects).toEqual([[RED, GREEN], [RED, GREEN]]);
  await undo(page);
  same(await places(page, 1), whole, [0, 0], 'the crop undone');
  await undo(page);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1);
  same(await places(page, 0), whole, [0, 0], 'the copy undone');

  // The saved file opened again: the same objects at the same places.
  await uploadPdf(page, deleted.path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectPdfTool(page, 'Select');
  await sheet(page, 1).scrollIntoViewIfNeeded();
  await expect(shapes(page, 1)).toHaveCount(1);
  await settle(page);
  same(await places(page, 1), { ...cropped, shapes: cropped.shapes.slice(1) }, [0, 0], 'opened again');
});

test('cropped first, then duplicated: the copy is the cropped page, and what is deleted there is the copy\'s', async ({ page }, info) => {
  const { whole } = await open(page, info.outputPath('page.pdf'));
  await crop(page, LEFT, TOP);
  await duplicate(page);
  await goTo(page, 1);
  const copy = await places(page, 1);
  same(copy, whole, [-LEFT, -TOP], 'the copy of the cropped page');
  await shapes(page, 1).first().click();
  await page.keyboard.press('Delete');
  await expect(shapes(page, 1)).toHaveCount(1);
  await settle(page);
  expect((await squares(page, 'copied')).rects).toEqual([[RED, GREEN], [GREEN]]);
  await undo(page);
  await undo(page);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1);
  same(await places(page, 0), whole, [-LEFT, -TOP], 'the copy undone');
  await undo(page);
  same(await places(page, 0), whole, [0, 0], 'the crop undone');
});

test('cropped twice: both margins count, and each Undo takes one back', async ({ page }, info) => {
  const { whole, size } = await open(page, info.outputPath('page.pdf'));
  await crop(page, LEFT, TOP);
  await crop(page, 25, 15);
  const twice = await places(page, 0);
  same(twice, whole, [-LEFT - 25, -TOP - 15], 'cropped twice');
  expect(twice.size.map(Math.round)).toEqual([size[0] - LEFT - 25, size[1] - TOP - 15]);
  await undo(page);
  same(await places(page, 0), whole, [-LEFT, -TOP], 'one Undo');
  await undo(page);
  same(await places(page, 0), whole, [0, 0], 'two Undos');
  await redo(page);
  await redo(page);
  same(await places(page, 0), whole, [-LEFT - 25, -TOP - 15], 'both done again');
  expect((await squares(page, 'twice')).rects).toEqual([[RED, GREEN]]);
});

test('duplicated, then the first page cropped, with an Undo in between: the copy stays as it was', async ({ page }, info) => {
  const { whole, size } = await open(page, info.outputPath('page.pdf'));
  await duplicate(page);
  await goTo(page, 0);
  await crop(page, LEFT, TOP);
  await goTo(page, 0);
  same(await places(page, 0), whole, [-LEFT, -TOP], 'the first page');
  await undo(page);
  same(await places(page, 0), whole, [0, 0], 'the crop undone');
  await redo(page);
  await goTo(page, 0);
  same(await places(page, 0), whole, [-LEFT, -TOP], 'the crop done again');
  await shapes(page, 0).first().click();
  await page.keyboard.press('Delete');
  await expect(shapes(page, 0)).toHaveCount(1);
  await goTo(page, 1);
  await expect(shapes(page, 1)).toHaveCount(2);
  same(await places(page, 1), whole, [0, 0], 'the copy');
  const saved = await squares(page, 'first');
  expect(saved.rects).toEqual([[GREEN], [RED, GREEN]]);
  expect(saved.crop).toEqual([[LEFT, 0, size[0] - LEFT, size[1] - TOP], [0, 0, ...size]]);
});

test('the full crop warning is in view before scrolling at 1280 × 840', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  await open(page, info.outputPath('crop.pdf'));
  await selectDrawerTool(page, 'Crop & resize pages');
  const drawer = page.locator('.oo-pdf-drawer');
  await expect(drawer.getByText(/^Cropping only hides the edge/)).toBeInViewport({ ratio: 1 });
});
