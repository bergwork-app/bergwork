import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { clickAndDownload, closeToolsDrawer, layerAction, openLayers, openPropertySection, openToolbarPopover, openPdfTools, selectPdfTool, switchTab, uploadPdf } from './util';
import { waitIdle } from './support/editor';
import { measureCount, scaleButton } from './support/measure-ui';
import { createForeignMeasureFixture } from '../helpers/create-foreign-measure-fixture.mjs';

test.setTimeout(100_000);
const sheets = (page: Page) => page.locator('.oo-pdf-sheet');
const copy = (page: Page) => sheets(page).nth(1);
async function open(page: Page, info: TestInfo, file: PDFDocument) {
  const path = info.outputPath('sheet.pdf');
  writeFileSync(path, await file.save({ useObjectStreams: false }));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}
async function pagesCommand(page: Page, name: string, count: number) {
  await switchTab(page, 'document');
  await page.getByRole('button', { name, exact: true }).first().click();
  await expect(sheets(page)).toHaveCount(count);
  await closeToolsDrawer(page);
  await waitIdle(page);
}
async function key(page: Page, name: string) {
  await page.keyboard.press(name);
  await waitIdle(page);
}
const save = (page: Page) => clickAndDownload(page, () => page.keyboard.press('Control+s'), 'page-copy');

test('edits after deleting the first annotation on a duplicate stay on the chosen objects', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([580, 360]);
  const add = (Subtype: string, Rect: number[], extra = {}) => pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype, Rect, C: [0, 0, 1], F: 4, ...extra,
  }));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([
    add('Square', [50, 180, 125, 240], { IC: [1, 0, 0] }),
    add('Square', [170, 180, 245, 240], { IC: [0, 1, 0] }),
    add('Text', [310, 190, 334, 214], { Contents: PDFString.of('Note') }),
    add('FreeText', [380, 180, 500, 240], { IT: 'FreeTextCallout', CL: [350, 150, 380, 200],
      Contents: PDFString.of('Review'), DA: PDFString.of('/Helvetica 12 Tf 0 g') }),
  ]));
  await open(page, info, pdf);
  const rects = copy(page).locator('.type-rect');
  await expect(sheets(page).first().locator('.type-rect')).toHaveCount(2);
  await pagesCommand(page, 'Duplicate', 2);
  await selectPdfTool(page, 'Select');
  await rects.first().click();
  await key(page, 'Delete');
  await expect(rects).toHaveCount(1);
  await rects.click();
  await key(page, 'ArrowRight');
  await openLayers(page, 'Properties');
  const details = page.locator('.oo-pdf-layer-details').first();
  await openPropertySection(details, 'Appearance');
  await details.getByLabel('Stroke', { exact: true }).fill('#ff0000');
  await waitIdle(page);
  const painted = (await PDFDocument.load((await save(page)).bytes)).getPage(1).node.lookup(PDFName.of('Annots'), PDFArray);
  expect(painted.lookup(0, PDFDict).get(PDFName.of('C'))?.toString()).toBe('[ 1 0 0 ]');
  await copy(page).locator('.type-comment').click();
  await layerAction(page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active').first(), 'Delete');
  await waitIdle(page);
  await expect(copy(page).locator('.type-comment')).toHaveCount(0);
  await copy(page).locator('.oo-pdf-object.type-text').click();
  await key(page, 'Delete');
  await expect(copy(page).locator('.oo-pdf-object.type-text')).toHaveCount(0);
  await key(page, 'Control+z');
  await expect(copy(page).locator('.oo-pdf-object.type-text')).toHaveCount(1);
  await key(page, 'Control+Shift+z');
  await expect(copy(page).locator('.oo-pdf-object.type-text')).toHaveCount(0);
  const saved = await save(page);
  const output = await PDFDocument.load(saved.bytes);
  const [original, result] = output.getPages().map(p => p.node.lookup(PDFName.of('Annots'), PDFArray));
  expect(original.size()).toBe(4);
  expect(result.size()).toBe(1);
  const value = (list: PDFArray, i: number, name: string) => list.lookup(i, PDFDict).get(PDFName.of(name))?.toString();
  expect(value(original, 1, 'C')).toBe('[ 0 0 1 ]');
  expect(value(original, 1, 'Rect')).toBe('[ 170 180 245 240 ]');
  expect(value(result, 0, 'Subtype')).toBe('/Square');
  expect(value(result, 0, 'C')).toBe('[ 1 0 0 ]');
  expect(value(result, 0, 'Rect')).not.toBe(value(original, 1, 'Rect'));
  await uploadPdf(page, saved.path);
  await expect(rects).toHaveCount(1);
  await expect(sheets(page).first().locator('.type-rect')).toHaveCount(2);
});

test('a duplicate has editable measurements, polygons, clouds, stamps and a scale until the page is deleted', async ({ page }, info) => {
  const pdf = await PDFDocument.load(await createForeignMeasureFixture()), sheet = pdf.getPage(0);
  const annotations = sheet.node.lookup(PDFName.of('Annots'), PDFArray);
  const Measure = annotations.lookup(0, PDFDict).get(PDFName.of('Measure'))!;
  sheet.node.set(PDFName.of('VP'), pdf.context.obj([{ Type: 'Viewport', BBox: [0, 0, 842, 596], Measure }]));
  const appearance = (ops: string) => ({ N: pdf.context.register(pdf.context.flateStream(ops,
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 80], Resources: {} })) });
  annotations.push(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Polygon', IT: 'PolygonCloud',
    Rect: [330, 140, 430, 220], Vertices: [330, 140, 430, 140, 430, 220, 330, 220], BE: { S: 'C', I: 1 }, F: 4,
    AP: appearance('1 0 0 RG 2 w 1 1 98 78 re S') })));
  annotations.push(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Stamp', Name: 'Approved',
    Rect: [350, 345, 440, 390], F: 4, AP: appearance('0 .5 .3 rg 0 0 100 80 re f 1 G 6 w 15 45 m 40 20 l 85 65 l S') })));
  await open(page, info, pdf);
  const items = (index: number) => sheets(page).nth(index).locator('.oo-pdf-measure-item');
  const distance = async () => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Distance', exact: true }).click();
    await expect(scaleButton(page)).toContainText('1 mm = 500 mm');
  };
  const csv = async () => {
    await distance();
    await measureCount(page).click();
    const file = await clickAndDownload(page, () => page.getByRole('button', { name: 'Export as CSV' }).click(), 'copy');
    await page.keyboard.press('Escape');
    await selectPdfTool(page, 'Select');
    return file.bytes.toString().trim().split(/\r?\n/).slice(1).map(row => row.split(/[,;]/)[0]);
  };
  await distance();
  await expect(items(0)).toHaveCount(4);
  await selectPdfTool(page, 'Select');
  await pagesCommand(page, 'Duplicate', 2);
  await expect(items(1)).toHaveCount(4);
  await key(page, 'Control+z');
  await expect(sheets(page)).toHaveCount(1);
  await key(page, 'Control+Shift+z');
  await expect(items(1)).toHaveCount(4);
  expect(await csv()).toEqual(['1', '2']);
  await copy(page).scrollIntoViewIfNeeded();
  for (const [x, y] of [[195, 300], [500, 300], [380, 140]]) {
    const box = (await copy(page).locator('.oo-pdf-page-surface').boundingBox())!;
    await page.mouse.click(box.x + x * box.width / 841.89, box.y + (1 - y / 595.28) * box.height);
    await expect(copy(page).locator('.oo-pdf-measure-item.is-selected')).toHaveCount(1);
    await key(page, 'Delete');
    await expect(items(1)).toHaveCount(3);
    await key(page, 'Control+z');
    await expect(items(1)).toHaveCount(4);
  }
  const stamp = copy(page).locator('.is-stamp .oo-pdf-measure-hit');
  await stamp.click();
  await expect(copy(page).locator('.is-stamp.is-selected')).toHaveCount(1);
  const box = (await stamp.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
  await expect.poll(async () => (await stamp.boundingBox())!.x).toBeGreaterThan(box.x + 25);
  await key(page, 'Delete');
  await expect(items(1)).toHaveCount(3);
  await key(page, 'Control+z');
  await expect(items(1)).toHaveCount(4);
  const saved = await save(page);
  const [first, second] = (await PDFDocument.load(saved.bytes)).getPages();
  const stampRect = (p: typeof first) => p.node.lookup(PDFName.of('Annots'), PDFArray).lookup(3, PDFDict).get(PDFName.of('Rect'))?.toString();
  expect(stampRect(first)).toBe('[ 350 345 440 390 ]');
  expect(stampRect(second)).not.toBe(stampRect(first));
  await expect(page.locator('.oo-pdf-page-pill input').first()).toHaveValue('2');
  await pagesCommand(page, 'Delete page', 1);
  expect(await csv()).toEqual(['1']);
  await key(page, 'Control+z');
  await expect(sheets(page)).toHaveCount(2);
  expect(await csv()).toEqual(['1', '2']);
  await key(page, 'Control+Shift+z');
  await expect(sheets(page)).toHaveCount(1);
  expect(await csv()).toEqual(['1']);
  await uploadPdf(page, saved.path);
  // A fresh file opens in Pan. Select exposes the editable handles for the saved annotations.
  await expect(page.locator('.oo-pdf-viewport')).toHaveClass(/\btool-pan\b/);
  await selectPdfTool(page, 'Select');
  await expect(items(1)).toHaveCount(4);
  expect(await csv()).toEqual(['1', '2']);
});
