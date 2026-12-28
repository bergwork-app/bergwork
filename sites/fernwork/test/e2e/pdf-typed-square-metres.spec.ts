// "m²" typed in a shape and into a line of the file: written evenly and as one font where the text is new, the rest of an existing line
// untouched and found by the editor's search (unit: typed-square-metres.test.mjs).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, selectPdfTool } from './util';

// Saving goes to a download, not to the browser's own dialog.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 800 } });
const LINE = 'Wohnen 24,85 m';

async function start(page: Page, path: string) {
  const document = await PDFDocument.create();
  document.addPage([595, 500]).drawText(LINE, { x: 60, y: 300, size: 16, font: await document.embedFont(StandardFonts.Helvetica) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  return recorder;
}
async function save(page: Page, file: string, flat: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'metres');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  return { text: execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ').trim(), fonts: execFileSync('pdffonts', [flat], { encoding: 'utf8' }) };
}
test('typed in a shape it is one embedded font, saved as "m²"', async ({ page }, info) => {
  const recorder = await start(page, info.outputPath('plan.pdf'));
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await selectPdfTool(page, 'Rect');
  await page.mouse.move(sheet.x + 100, sheet.y + 60);
  await page.mouse.down();
  await page.mouse.move(sheet.x + 340, sheet.y + 130, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
  await page.mouse.dblclick(sheet.x + 220, sheet.y + 95);
  await page.getByRole('textbox', { name: 'Text in the shape' }).waitFor();
  await page.keyboard.type('Bad 5 m² (2 × 2,5)');
  await page.screenshot({ path: info.outputPath('schreiben.png') });
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('geschrieben.png') });
  const saved = await save(page, info.outputPath('form.pdf'), info.outputPath('form-flat.pdf'));
  expect(saved.text).toContain('Bad 5 m² (2 × 2,5)');
  expect(saved.fonts).toMatch(/LiberationSans\S*\s+CID TrueType\s+Identity-H\s+yes yes yes/u);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('typed at the end of a line of the file, the rest of the line looks as before', async ({ page }, info) => {
  const recorder = await start(page, info.outputPath('plan.pdf'));
  const line = page.locator('.oo-pdf-textbox').first();
  const box = (await line.boundingBox())!;
  // Without the last letter: its neighbour changes.
  const clip = { x: Math.floor(box.x) - 2, y: Math.floor(box.y) - 4, width: Math.floor(box.width * 0.88), height: Math.ceil(box.height) + 8 };
  const rest = async (name: string) => {
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.click(box.x + 300, box.y + 120);
    await page.mouse.move(4, 400);
    await waitIdle(page);
    await page.waitForTimeout(600);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    return decodePng(await page.screenshot({ clip, scale: 'css' }));
  };
  const before = await rest('vorher');
  await line.dblclick();
  await page.keyboard.press('End');
  await page.keyboard.type('²');
  await page.keyboard.press('Control+Enter');
  await waitIdle(page);
  const after = await rest('nachher');
  let dark = 0, changed = 0;
  for (let i = 0; i < before.rgba.length; i += 4) {
    if (before.rgba[i] < 128) dark += 1;
    if (Math.abs(before.rgba[i] - after.rgba[i]) > 60) changed += 1;
  }
  expect(dark, 'the line is in the picture').toBeGreaterThan(100);
  expect(changed, 'changed pixels').toBeLessThanOrEqual(dark * 0.02);
  const saved = await save(page, info.outputPath('zeile.pdf'), info.outputPath('zeile-flat.pdf'));
  expect(saved.text).toBe(`${LINE}²`);
  await page.keyboard.press('Control+f');
  await page.getByRole('searchbox', { name: 'Find in PDF' }).fill('85 m²');
  await expect(page.locator('.oo-pdf-search-count')).toHaveText('1/1', { timeout: 15_000 });
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
