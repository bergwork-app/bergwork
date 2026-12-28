// Two finds of the user's tour on fernwork.net (2026-12-24): the text of a new text box was pale grey while it was typed, and a text in a
// shape was refused in every file whose first page has transparency; the file could not be saved then.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, selectPdfTool } from './util';

test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });

async function start(page: Page, path: string) {
  const document = await PDFDocument.create(), font = await document.embedFont(StandardFonts.Helvetica);
  const title = document.addPage([595, 300]);
  title.drawText('Title', { x: 60, y: 240, size: 20, font });
  title.drawRectangle({ x: 60, y: 60, width: 160, height: 90, color: rgb(0.1, 0.3, 0.8), opacity: 0.4 });
  document.addPage([595, 300]).drawText('Second page', { x: 60, y: 240, size: 12, font });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, path);
  return recorder;
}
const sheet = async (page: Page, index: number) => (await page.locator('.oo-pdf-page-surface').nth(index).boundingBox())!;
/** The dark pixels of a place, and how dark its letters are: 0 black, 255 white (the mean of its darkest pixels). */
async function letters(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const { rgba } = decodePng(await page.screenshot({ clip, scale: 'css' }));
  const grey = Array.from({ length: rgba.length / 4 }, (_, i) => (rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]) / 3).sort((a, b) => a - b);
  const darkest = grey.slice(0, 40);
  return { count: grey.filter(value => value < 110).length, darkest: darkest.reduce((sum, value) => sum + value, 0) / darkest.length };
}

test('a new text box shows its text while typing as dark as afterwards', async ({ page }, info) => {
  const recorder = await start(page, info.outputPath('datei.pdf'));
  const first = await sheet(page, 0);
  await selectPdfTool(page, 'Text');
  await page.mouse.click(first.x + 320, first.y + 80);
  const field = page.locator('.oo-pdf-object textarea.oo-pdf-inline-textarea');
  await expect(field).toBeFocused();
  await page.keyboard.type('Grundstück 25 m²', { delay: 40 });
  // PDFium draws the letters once its first picture is there; both ways of drawing have to be readable.
  const box = (await field.boundingBox())!;
  const inside = { x: Math.ceil(box.x) + 6, y: Math.ceil(box.y) + 4, width: Math.floor(box.width) - 12, height: Math.max(8, Math.floor(Math.min(box.height, 40)) - 8) };
  await expect(field).toHaveAttribute('data-text-edit-renderer', 'pdfium', { timeout: 15_000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('beim-tippen.png') });
  const typing = await letters(page, inside);
  // The frame and the handles stand clear of the letters, as at a drawn shape: 3 px of paper around the box, no handle over it.
  const object = (await page.locator('.oo-pdf-object.type-text.is-selected').boundingBox())!;
  for (const handle of await page.locator('.oo-pdf-object.type-text.is-selected > .oo-pdf-resize:visible').all()) {
    const at = (await handle.boundingBox())!;
    const over = Math.min(at.x + at.width, object.x + object.width) - Math.max(at.x, object.x), down = Math.min(at.y + at.height, object.y + object.height) - Math.max(at.y, object.y);
    expect(Math.min(over, down), 'how far a handle reaches into the box').toBeLessThanOrEqual(1);
  }
  expect(await page.locator('.oo-pdf-object.type-text.is-selected').evaluate(node => {
    const frame = getComputedStyle(node, '::before');
    return { line: frame.borderTopWidth, gap: frame.top, outline: getComputedStyle(node).outlineStyle, field: getComputedStyle(node.querySelector('textarea')!).boxShadow };
  })).toEqual({ line: '1px', gap: '-4px', outline: 'none', field: 'none' });
  await page.keyboard.press('Control+Enter');
  await waitIdle(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('gewaehlt.png') });
  await page.keyboard.press('Escape');
  await page.mouse.click(first.x + 500, first.y + 250);
  await page.waitForTimeout(600);
  await page.screenshot({ path: info.outputPath('danach.png') });
  const done = await letters(page, inside);
  expect(done.count, 'the text is in the picture').toBeGreaterThan(60);
  expect(typing.darkest, `darkest while typing ${typing.darkest}, afterwards ${done.darkest}`).toBeLessThan(done.darkest + 35);
  expect(typing.count / done.count, `dark pixels while typing ${typing.count}, afterwards ${done.count}`).toBeGreaterThan(0.7);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('a text in a shape is taken and saved although the first page is transparent', async ({ page }, info) => {
  const recorder = await start(page, info.outputPath('datei.pdf'));
  // An object of the transparent page is moved: from then on the editor knows that page 1 is transparent.
  await selectPdfTool(page, 'Select');
  const first = await sheet(page, 0);
  await page.mouse.click(first.x + 140, first.y + 195);
  await page.keyboard.press('Shift+ArrowRight');
  await waitIdle(page);
  await page.keyboard.press('Escape');
  const second = await sheet(page, 1);
  await selectPdfTool(page, 'Rect');
  await page.mouse.move(second.x + 200, second.y + 60);
  await page.mouse.down();
  await page.mouse.move(second.x + 400, second.y + 130, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
  await page.mouse.dblclick(second.x + 300, second.y + 95);
  await page.getByRole('textbox', { name: 'Text in the shape' }).waitFor();
  await page.keyboard.type('Eingang West');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('form.png') });
  await expect(page.getByRole('alert', { name: 'Text not applied' })).toHaveCount(0);
  // The bar grew by the text's colour and size: it moves left instead of being squeezed at the window's edge.
  const bar = page.locator('.oo-pdf-mini-toolbar');
  const [whole, size, opacity] = [await bar.boundingBox(), await bar.getByRole('textbox', { name: 'Text size' }).or(bar.getByLabel('Text size')).first().boundingBox(),
    await bar.locator('.oo-pdf-mini-opacity').boundingBox()];
  expect(whole!.x + whole!.width, 'the bar is in the window').toBeLessThanOrEqual(1273);
  expect(opacity!.width, 'the opacity control has its width').toBeGreaterThan(70);
  expect(opacity!.x, 'beside the size, not over it').toBeGreaterThanOrEqual(size!.x + size!.width);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'transparent');
  const file = info.outputPath('gespeichert.pdf'), flat = info.outputPath('flach.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  expect(execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8' })).toContain('Eingang West');
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
