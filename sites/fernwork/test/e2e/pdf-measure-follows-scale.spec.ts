import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { calibrateLine, measureCount, scaleButton, setScale } from './support/measure-ui';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

// Report 2026-12-22: one measurement kept its old value after the scale was set. A measurement drawn before the
// page's scale was set or calibrated kept its old value. With the explicit choice to recalculate, each measurement shows what the page measures with
// now: on the page, in the saved file and after opening it again; Undo takes scale and values back together.
// Save downloads the file instead of opening the browser's save dialog.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
const tool = async (page: Page, name: string) => (await openToolbarPopover(page, 'Markup')).getByRole('button', { name, exact: true }).click();

/** Selects the first measurement with the mouse and reads the value its chip shows. */
async function value(page: Page) {
  await selectPdfTool(page, 'Select');
  const hit = page.locator('.oo-pdf-measure-hit').first();
  await expect(hit).toBeAttached();
  const box = (await hit.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  const text = await page.locator('.oo-pdf-measure-chip strong').innerText();
  await page.keyboard.press('Escape');
  return text.replace(',', '.');
}

test('a measurement follows the scale and calibration when explicitly included', { tag: '@critical' }, async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await tool(page, 'Distance');
  const [a, b] = [await at(page, 0.2, 0.9), await at(page, 0.6, 0.9)];
  await page.keyboard.down('Control'); // without snapping
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up('Control');
  await waitIdle(page);

  await setScale(page, '100', 'existing');
  await page.keyboard.press('Escape');
  const at100 = parseFloat(await value(page));
  await tool(page, 'Distance');
  await setScale(page, '200', 'existing');
  await page.keyboard.press('Escape');
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(at100 * 2, 1);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(at100, 1);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(at100 * 2, 1);

  await tool(page, 'Calibrate scale');
  await page.keyboard.down('Control');
  await calibrateLine(page, { a, b }, '50', 'm', 'existing');
  await page.keyboard.up('Control');
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(50, 1);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(at100 * 2, 1);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(50, 1);
  await page.screenshot({ path: info.outputPath('kalibriert.png') });

  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'measure-follows-scale');
  const [item] = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0].items;
  expect(item.value).toBeCloseTo(50, 1);
  expect(item.contents).toMatch(/^(49[.,]9|50[.,]0)/u);
  const path = info.outputPath('saved.pdf');
  writeFileSync(path, bytes);
  await openPdf(page, path);
  await expect.poll(async () => parseFloat(await value(page))).toBeCloseTo(50, 1);
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

// The file's measurements are read in the background after opening. That reading put the file's old scale over the one just
// set: the page showed 1 : 100 and measured with it, the saved file said 1 : 250 (found 2026-12-23 by reading the code).
const REAL = (ratio: number) => 200 * ratio * 0.0254 / 72; // the file's own line is 200 pt long
async function planWithScale(file: string) {
  const document = await PDFLib.PDFDocument.create(), sheet = document.addPage([600, 400]), { context } = document;
  const format = (factor: number, unit: string) => [{ Type: 'NumberFormat', U: PDFLib.PDFString.of(unit), C: factor, D: 1000 }];
  const measure = { Type: 'Measure', Subtype: 'RL', R: PDFLib.PDFString.of('1:100'), X: format(100 * 0.0254 / 72, 'm'), D: format(1, 'm'), A: format(1, 'm2') };
  sheet.node.set(PDFLib.PDFName.of('VP'), context.obj([{ Type: 'Viewport', BBox: [0, 0, 600, 400], Measure: measure }] as any));
  const look = context.register(context.flateStream('1 0 0 RG 2 w 0 5 m 200 5 l S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 10], Resources: {} }));
  sheet.node.set(PDFLib.PDFName.of('Annots'), context.obj([context.register(context.obj({ Type: 'Annot', Subtype: 'Line', F: 4, Rect: [100, 95, 300, 105],
    L: [100, 100, 300, 100], IT: 'LineDimension', C: [1, 0, 0], BS: { W: 2 }, Contents: PDFLib.PDFString.of('7.056 m'), Measure: measure, AP: { N: look } } as any))]));
  writeFileSync(file, await document.save({ useObjectStreams: false }));
}
/** Opens the plan with a reading that waits for `finishReading`, and enters 1 : 250 while it runs. */
async function scaleWhileReading(page: Page, file: string) {
  await planWithScale(file);
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage, state = (window as any).__reading = { asked: 0, answered: 0 };
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.type !== 'extractAnnotations') return (send as any).call(this, message, ...rest);
      state.asked += 1;
      (window as any).__finishReading = () => { state.answered += 1; (send as any).call(this, message, ...rest); };
    } as any;
  });
  await gotoEditor(page);
  await openPdf(page, file);
  await tool(page, 'Distance');
  await setScale(page, '250');
  // The native measurement may be available before the background annotation scan has replied.
  const keep = page.getByRole('button', { name: 'New measurements only' });
  if (await keep.isVisible()) await keep.click();
  await expect(scaleButton(page), 'the scale entered shows at once').toContainText('1 : 250', { timeout: 2_000 });
  expect(await page.evaluate(() => (window as any).__reading), 'the file is still being read').toEqual({ asked: 1, answered: 0 });
}
const finishReading = (page: Page) => page.evaluate(() => (window as any).__finishReading());
async function savedPage(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const [saved] = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages;
  return { ratio: Math.round(saved.viewports[0].scale.ratio), values: saved.items.map((item: any) => Math.round(item.value * 10) / 10) };
}
const original = Math.round(REAL(100) * 10) / 10;
const own = Math.round(REAL(250) * 10) / 10;

test('a scale set while the file is still being read shows at once and stays; only new measurements follow it', async ({ page }, info) => {
  test.setTimeout(120_000);
  await scaleWhileReading(page, info.outputPath('plan.pdf'));
  await page.keyboard.press('Escape');
  // A measurement taken meanwhile: with the new scale, and marked as not final.
  const [a, b] = [await at(page, 1 / 6, 0.5), await at(page, 1 / 2, 0.5)]; // 200 pt
  await page.keyboard.down('Control');
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await expect(page.locator('.oo-pdf-measure-readout')).toContainText(/17[.,]6\d* m …/u);
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up('Control');
  await page.screenshot({ path: info.outputPath('waehrend-des-lesens.png') });
  await finishReading(page);
  await waitIdle(page);
  await page.waitForTimeout(1_500);
  await expect(scaleButton(page), 'once everything is read').toContainText('1 : 250');
  await expect(measureCount(page)).toContainText('2 measurements');
  await page.screenshot({ path: info.outputPath('nach-dem-lesen.png') });
  expect(await savedPage(page, 'massstab-gewinnt')).toEqual({ ratio: 250, values: [original, own] });
});

test('saved while the file is still being read: the scale entered is in the file', async ({ page }, info) => {
  test.setTimeout(120_000);
  await scaleWhileReading(page, info.outputPath('plan.pdf'));
  const written = savedPage(page, 'massstab-beim-lesen');
  await page.waitForTimeout(1_500);
  await finishReading(page);
  expect(await written).toEqual({ ratio: 250, values: [original] });
});

test('a reading that never answers does not keep the scale entered', async ({ page }, info) => {
  test.setTimeout(120_000);
  await scaleWhileReading(page, info.outputPath('plan.pdf'));
  await waitIdle(page).catch(() => {});
  expect(await savedPage(page, 'massstab-ohne-lesen')).toMatchObject({ ratio: 250 });
  await expect(scaleButton(page)).toContainText('1 : 250');
});

// The engine is busy for seconds with a dense plan just opened (3 s until the first scale showed, 2026-12-23).
test('scales entered while the engine is busy show at once, the last one stays, and Undo takes them back one by one', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.type === 'readAnnotations' && (window as any).__busy) setTimeout(() => (send as any).call(this, message, ...rest), 3_000);
      else (send as any).call(this, message, ...rest);
    } as any;
  });
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await tool(page, 'Distance');
  await expect(scaleButton(page)).toContainText('Scale not set');
  await waitIdle(page);
  await page.evaluate(() => {
    const w = window as any, shown: string[] = w.__shown = []; w.__busy = true;
    new MutationObserver(() => {
      const text = document.querySelector('.oo-pdf-measure-options .oo-pdf-measure-scale')?.textContent || '';
      if (text && text !== shown.at(-1)) shown.push(text);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  for (const ratio of ['500', '250']) {
    await setScale(page, ratio);
    await expect(scaleButton(page)).toContainText(`1 : ${ratio}`, { timeout: 1_000 });
  }
  await waitIdle(page);
  await page.waitForTimeout(14_000); // both written
  expect(await page.evaluate(() => (window as any).__shown), 'no step back to the first while both are written').toEqual(['1 : 500', '1 : 250']);
  await page.evaluate(() => { (window as any).__busy = false; });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(scaleButton(page)).toContainText('1 : 500');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(scaleButton(page)).toContainText('Scale not set');
});
