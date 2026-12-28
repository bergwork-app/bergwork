import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { clickAndDownload, openPdfTools, switchTab, uploadPdf } from './util';
import { settle } from './support/text-over-shape';

// copied-page-shows-hidden-layers (2026-12-22): a layer somebody switched off stays off on a copied page, on pages of
// another PDF put into this one, and in merged files, on screen and in the saved file. The core's cases (state, lock,
// tree, print rules): test/unit/pdf-editor/pdf-layers-travel-with-pages.test.mjs.

const N = PDFName.of;
/** One page: a red square on the layer "Heating", a blue one on "Water"; `off` is switched off. All files use the same names. */
async function layered(info: TestInfo, title: string, off: 'red' | 'blue' = 'red') {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const [red, blue] = ['Heating', 'Water'].map(layer => context.register(context.obj({ Type: 'OCG', Name: PDFString.of(layer) })));
  const page = pdf.addPage([400, 300]);
  page.node.set(N('Resources'), context.obj({ Properties: { R: red, B: blue } }));
  page.node.set(N('Contents'), context.register(context.stream('/OC /R BDC 1 0 0 rg 40 40 120 120 re f EMC /OC /B BDC 0 0 1 rg 220 40 120 120 re f EMC')));
  pdf.catalog.set(N('OCProperties'), context.obj({ OCGs: [red, blue], D: { Order: [red, blue], OFF: [off === 'red' ? red : blue] } }));
  const file = info.outputPath(`${title}.pdf`);
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

type Shown = { red: boolean; blue: boolean };
const count = (rgb: Uint8Array, step: number): Shown => {
  let red = 0, blue = 0;
  for (let at = 0; at < rgb.length; at += step) {
    if (rgb[at] > 200 && rgb[at + 1] < 60 && rgb[at + 2] < 60) red += 1;
    if (rgb[at + 2] > 200 && rgb[at] < 60 && rgb[at + 1] < 60) blue += 1;
  }
  return { red: red > 50, blue: blue > 50 };
};
const ONLY_BLUE: Shown = { red: false, blue: true };
const ONLY_RED: Shown = { red: true, blue: false };
const BOTH: Shown = { red: true, blue: true };

/** What each page canvas on screen shows. */
async function onScreen(page: Page) {
  const sheets = page.locator('.oo-pdf-sheet');
  const pages: Shown[] = [];
  for (let index = 0; index < await sheets.count(); index += 1) {
    const canvas = sheets.nth(index).locator('canvas.oo-pdf-page-canvas').first();
    await canvas.scrollIntoViewIfNeeded();
    await settle(page);
    const pixels = await canvas.evaluate((node: HTMLCanvasElement) => {
      const copy = new OffscreenCanvas(200, 150);
      const context = copy.getContext('2d')!;
      context.drawImage(node, 0, 0, 200, 150);
      return Array.from(context.getImageData(0, 0, 200, 150).data);
    });
    pages.push(count(Uint8Array.from(pixels), 4));
  }
  return pages;
}

/** What poppler, another program, shows on each page of a file. */
function inPoppler(file: string, pages: number, info: TestInfo) {
  return Array.from({ length: pages }, (_, index) => {
    const out = info.outputPath(`poppler-${index + 1}`);
    execFileSync('pdftoppm', ['-r', '36', '-singlefile', '-f', String(index + 1), '-l', String(index + 1), file, out]);
    const image = readFileSync(`${out}.ppm`);
    return count(image.subarray(/^P6\s+\d+\s+\d+\s+\d+\s/.exec(image.toString('latin1', 0, 30))![0].length), 3);
  });
}

/** Saves, checks the file in poppler and in the editor again, and returns it. */
async function savedAndReopened(page: Page, info: TestInfo, expected: Shown[]) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'layers');
  const file = info.outputPath('saved.pdf');
  writeFileSync(file, bytes);
  expect(inPoppler(file, expected.length, info), 'saved file').toEqual(expected);
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(expected.length, { timeout: 45_000 });
  expect(await onScreen(page), 'saved file opened again').toEqual(expected);
  return PDFDocument.load(bytes);
}
const layersOf = (pdf: PDFDocument) => {
  const properties = pdf.catalog.lookup(N('OCProperties')) as any;
  return { all: properties.lookup(N('OCGs')).size(), state: properties.lookup(N('D')) };
};

async function start(page: Page) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
}

test('a duplicated page keeps the hidden layer hidden', async ({ page }, info) => {
  await start(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, await layered(info, 'A'));
  await switchTab(page, 'organize');
  await page.getByRole('button', { name: /^Duplicate$/ }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  expect(await onScreen(page)).toEqual([ONLY_BLUE, ONLY_BLUE]);
  const saved = await savedAndReopened(page, info, [ONLY_BLUE, ONLY_BLUE]);
  // One layer for the page and its copy: switched on, it shows on both.
  expect(layersOf(saved).all).toBe(2);
  layersOf(saved).state.delete(N('OFF'));
  const file = info.outputPath('switched-on.pdf');
  writeFileSync(file, await saved.save());
  expect(inPoppler(file, 2, info)).toEqual([BOTH, BOTH]);
});

test('pages added from another PDF keep their hidden layer hidden', async ({ page }, info) => {
  await start(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, await layered(info, 'A'));
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('dialog', { name: 'Add pages' }).getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  // Two files at once are merged first, then added in one step.
  await (await chooser).setFiles([await layered(info, 'B', 'blue'), await layered(info, 'C')]);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 45_000 });
  expect(await onScreen(page)).toEqual([ONLY_BLUE, ONLY_RED, ONLY_BLUE]);
  const saved = await savedAndReopened(page, info, [ONLY_BLUE, ONLY_RED, ONLY_BLUE]);
  expect(layersOf(saved).all, 'layers of the same name in different files stay apart').toBe(6);
});

test('files merged into one keep their hidden layers hidden', async ({ page }, info) => {
  await start(page);
  await openPdfTools(page, 'merge');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first()
    .setInputFiles([await layered(info, 'A'), await layered(info, 'B', 'blue')]);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 45_000 });
  expect(await onScreen(page)).toEqual([ONLY_BLUE, ONLY_RED]);
  expect(layersOf(await savedAndReopened(page, info, [ONLY_BLUE, ONLY_RED])).all).toBe(4);
});
