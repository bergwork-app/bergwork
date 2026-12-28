// A measured area reads "12,3 m²" evenly: its caption's font is embedded (engine/caption-font.js). A file saved before that keeps its look
// until the scale changes, and its value is read and calculated anew like any other (unit: measure-caption-font.test.mjs).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { measureCount, scaleButton, scalePopover, setScale } from './support/measure-ui';
import { clickAndDownload, openToolbarPopover } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

/** Sets the scale with the area tool in hand. A tool in hand stays there, also when another file is opened: chosen again it would be put down. */
async function areaAtScale(page: Page, ratio: string, scope?: 'existing') {
  const drawing = page.locator('.oo-pdf-measure-layer.is-drawing').first();
  if (!await drawing.isVisible()) await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Area', exact: true }).click();
  await expect(drawing).toBeVisible();
  await setScale(page, ratio, scope);
  if (await scalePopover(page).isVisible()) await scaleButton(page).click();
  await expect(scalePopover(page)).toHaveCount(0);
  await expect(drawing).toBeVisible();
}
const fontsOf = (file: string) => execFileSync('pdffonts', [file], { encoding: 'utf8' }).split('\n').slice(2).filter(Boolean).map(line => line.split(/\s+/u)[0].replace(/^[A-Z]{6}\+/u, ''));
async function save(page: Page, file: string) {
  await waitIdle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'area');
  writeFileSync(file, bytes);
  const flat = file.replace('.pdf', '-flat.pdf');
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  const [item] = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0].items;
  return { value: item.value, fonts: fontsOf(flat), text: execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ').trim() };
}
/** The file as the version before wrote it: Helvetica, not embedded. */
async function asBefore(from: Uint8Array, file: string) {
  const document = await PDFLib.PDFDocument.load(from, { updateMetadata: false });
  let changed = 0;
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFLib.PDFRawStream)) continue;
    const fonts = object.dict.lookupMaybe(PDFLib.PDFName.of('Resources'), PDFLib.PDFDict)?.lookupMaybe(PDFLib.PDFName.of('Font'), PDFLib.PDFDict);
    if (!fonts?.has(PDFLib.PDFName.of('Helv'))) continue;
    fonts.set(PDFLib.PDFName.of('Helv'), document.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
    changed += 1;
  }
  expect(changed).toBe(1);
  writeFileSync(file, await document.save({ useObjectStreams: false }));
}

test('an area is captioned evenly; a file of the version before is read and calculated anew', async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await recordToasts(page);
  const document = await PDFLib.PDFDocument.create();
  document.addPage([595, 500]);
  const plan = info.outputPath('plan.pdf');
  writeFileSync(plan, await document.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, plan);
  await areaAtScale(page, '100');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.keyboard.down('Control'); // without snapping
  for (const [x, y] of [[0.2, 0.3], [0.7, 0.3], [0.7, 0.7], [0.2, 0.7]]) {
    await page.mouse.move(sheet.x + sheet.width * x, sheet.y + sheet.height * y, { steps: 3 });
    await page.mouse.click(sheet.x + sheet.width * x, sheet.y + sheet.height * y);
  }
  await page.keyboard.up('Control');
  await page.keyboard.press('Enter');
  await expect(measureCount(page)).toContainText('1 measurement', { timeout: 30_000 });
  await waitIdle(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('flaeche.png') });
  const now = await save(page, info.outputPath('jetzt.pdf'));
  expect(now.text).toMatch(/^\d+[.,]\d+ m²$/u);
  expect(now.fonts).toEqual(['LiberationSans']);

  await asBefore(new Uint8Array(readFileSync(info.outputPath('jetzt.pdf'))), info.outputPath('vorher.pdf'));
  await openPdf(page, info.outputPath('vorher.pdf'));
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('vorher.png') });
  await areaAtScale(page, '200', 'existing');
  const rescaled = await save(page, info.outputPath('umgestellt.pdf'));
  expect(rescaled.value / now.value).toBeCloseTo(4, 3);
  expect(rescaled.fonts).toEqual(['LiberationSans']);
  await page.screenshot({ path: info.outputPath('umgestellt.png') });
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
