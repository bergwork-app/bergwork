import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { existsSync } from 'node:fs';
import { clickAndDownload, openPagesPanel, openPdfTools, openToolbarPopover, privatePdf, resetAppState, uploadPdf, MISSING_PRIVATE_PDF } from './util';
import { calibrateLine, measureBar, measureCount, openScalePopover, scalePopover, setScale, shownScale } from './support/measure-ui';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { pageScale, scaleFromRatio } from '../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';

// PDF-A20, PDF-F10, PDF-F17 on a CAD plan with its own page-wide viewport ("1:499.50"), the plan being the second page:
// - Set scale 1:500 writes the plan's viewport and the bar shows 1:500, not the CAD label (F10);
// - Calibrate keeps a correction factor in the editor only, so it cannot fail after a page command (F17) and does not
//   change the PDF; the bar shows "1:500 · calibrated ×1.002", measurements use it, it can be reset, it survives a
//   reload of the workspace;
// - measuring and Set scale write the right page after the first page was deleted (F17);
// - the bar closes the tool (F10).

const PLAN = { width: 841.89, height: 595.28 };
// 141.732 pt = 50 mm on paper = 25 m at 1:500.
const LINE = { from: { x: 150, y: 300 }, to: { x: 291.732, y: 300 } };

async function cadPlanFixture(path: string, { letter = true } = {}) {
  const pdf = await PDFLib.PDFDocument.create();
  const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
  if (letter) pdf.addPage([595.28, 841.89]).drawText('Cover letter', { x: 72, y: 760, size: 18, font });
  const plan = pdf.addPage([PLAN.width, PLAN.height]);
  plan.drawLine({ start: LINE.from, end: LINE.to, thickness: 1 });
  plan.drawText('Plan 1:500', { x: 150, y: 330, size: 12, font });
  const context = pdf.context;
  const unit = PDFLib.PDFString.of('m');
  const cad = context.obj({ Type: 'Viewport', BBox: [10, 10, PLAN.width - 10, PLAN.height - 10] });
  cad.set(PDFLib.PDFName.of('Name'), PDFLib.PDFString.of('Layout1'));
  cad.set(PDFLib.PDFName.of('Measure'), context.obj({ Type: 'Measure', Subtype: 'RL', R: PDFLib.PDFString.of('1:499.50'),
    X: [{ Type: 'NumberFormat', U: unit, C: scaleFromRatio(499.5, 'm').factor, D: 100 }],
    D: [{ Type: 'NumberFormat', U: unit, C: 1, D: 100 }],
    A: [{ Type: 'NumberFormat', U: PDFLib.PDFString.of('sq m'), C: 1 }] }));
  plan.node.set(PDFLib.PDFName.of('VP'), context.obj([cad]));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const bar = measureBar;
const errorToasts = (page: Page) => page.locator('.toast-error');

async function chooseMeasureTool(page: Page, name: 'Distance' | 'Calibrate scale') {
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name, exact: true }).click();
  await expect(page.locator('.oo-pdf-measure-layer.is-drawing').first()).toBeVisible();
}

/** Screen position of a PDF point on the (only) page. */
async function screenPoint(page: Page, point: { x: number; y: number }, size = PLAN) {
  const box = await page.locator('.oo-pdf-measure-layer').first().boundingBox();
  if (!box) throw new Error('No measure layer.');
  const zoom = box.width / size.width;
  return { x: box.x + point.x * zoom, y: box.y + (size.height - point.y) * zoom };
}

async function drawTwoPoints(page: Page, line = LINE, size = PLAN) {
  const a = await screenPoint(page, line.from, size);
  const b = await screenPoint(page, line.to, size);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 4 });
  return b;
}

async function openPdf(page: Page, path: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

async function calibrate(page: Page, realLength: string) {
  await chooseMeasureTool(page, 'Calibrate scale');
  await expect(page.getByRole('dialog', { name: 'Calibrate scale' }).getByText('Calibrate · step 1 of 2')).toBeVisible();
  const a = await screenPoint(page, LINE.from);
  const b = await screenPoint(page, LINE.to);
  await calibrateLine(page, { a, b }, realLength);
}

async function openPlanAfterDeletingTheLetter(page: Page, path: string) {
  await openPdf(page, path);
  await openPagesPanel(page);
  await page.locator('.oo-pdf-thumb').nth(0).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.normalEditPath),
    { timeout: 60_000 }).toBe('native-page-topology');
  await page.locator('.oo-pdf-drawer.is-open .oo-pdf-drawer-head [aria-label="Close"]').click();
}

test('scale and calibration on a CAD plan after deleting the first page', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('cad-plan.pdf');
  await cadPlanFixture(fixture);
  await openPlanAfterDeletingTheLetter(page, fixture);

  await chooseMeasureTool(page, 'Distance');
  await expect(bar(page)).toContainText('1 : 499.50');

  // Change scale: a property of the plan, written into its own viewport.
  await setScale(page, '500');
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 500');
  await expect(bar(page).locator('.oo-pdf-measure-scale')).not.toContainText('499');
  await expect(errorToasts(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(scalePopover(page)).toHaveCount(0);

  // A distance measured now uses 1:500: 25.00 m.
  await drawTwoPoints(page);
  await expect(page.locator('.oo-pdf-measure-readout')).toContainText(/25[.,]00 m/u);
  await page.keyboard.press('Escape');

  // Calibrate: the line is really 25.05 m. The editor keeps ×1.002; nothing is written, nothing can fail.
  const revisionBefore = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision);
  await calibrate(page, '25.05');
  await expect(errorToasts(page)).toHaveCount(0);
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 500');
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('×1.002');
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(revisionBefore);

  // Measuring multiplies the factor in: 25.05 m.
  const b = await drawTwoPoints(page);
  await expect(page.locator('.oo-pdf-measure-readout')).toContainText(/25[.,]05 m/u);
  await page.mouse.click(b.x, b.y);
  await expect(measureCount(page)).toContainText('1 measurement');
  await expect(errorToasts(page)).toHaveCount(0);

  // The saved PDF has the plan's scale 1:500 in its one viewport and the measurement; no calibration in it.
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'calibration');
  const bytes = new Uint8Array(download.bytes);
  const data = await readMeasureData(PDFLib, bytes);
  expect(data.pages).toHaveLength(1);
  expect(data.pages[0].viewports).toHaveLength(1);
  expect(pageScale(data.pages[0].viewports)?.label).toBe('1:500');
  expect(data.pages[0].items).toHaveLength(1);
  expect(data.pages[0].items[0].value).toBeCloseTo(25.05, 2);

  // Reset: back to the plan's scale alone.
  await (await openScalePopover(page)).getByRole('button', { name: 'Reset', exact: true }).click();
  await scalePopover(page).getByRole('button', { name: 'New measurements only' }).click();
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 500');
  await expect(bar(page).locator('.oo-pdf-measure-scale')).not.toContainText('×');

  // Close ends the tool.
  await bar(page).getByRole('button', { name: 'Close measure tool', exact: true }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator('.oo-pdf-measure-layer.is-drawing')).toHaveCount(0);
});

// The factor is kept with the workspace (not in the PDF): it is back after a reload. (Reloading after a page delete
// fails to restore the session on main as well, see TODO inbox; so this one opens the plan alone.)
test('a calibration survives a reload of the workspace', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('cad-plan.pdf');
  await cadPlanFixture(fixture, { letter: false });
  await openPdf(page, fixture);
  await calibrate(page, '25.05');
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 499.50 · ×1.003');
  await page.waitForTimeout(1500); // the workspace is written after a short debounce
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await chooseMeasureTool(page, 'Distance');
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 499.50 · ×1.003');
});

// PDF-F17 as Florian met it: on the dense plan the re-inspection after the delete never finished (PDF-F15), and the
// next PDF write after it failed with "Couldn't change this object because the page changed".
test('dense plan A: set the scale and measure after deleting the first page', async ({ page }) => {
  const densePlanA = privatePdf('dense-plan-a');
  test.skip(!existsSync(densePlanA), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  await openPlanAfterDeletingTheLetter(page, densePlanA);
  await chooseMeasureTool(page, 'Distance');
  await setScale(page, '500');
  // Wait for the outcome, whichever it is, then require success.
  await expect.poll(async () => await errorToasts(page).count() ||
    (await bar(page).locator('.oo-pdf-measure-scale').textContent())?.includes('1 : 500'), { timeout: 240_000 }).toBeTruthy();
  const lastError = await page.evaluate(() => (window as any).__fernworkLastLivePdfError || null);
  expect(await errorToasts(page).allTextContents(), JSON.stringify(lastError)).toEqual([]);
  await expect(bar(page).locator('.oo-pdf-measure-scale')).toContainText('1 : 500');
  await page.keyboard.press('Escape');
  // 50 mm on paper in the middle of the window, without snapping (Ctrl): 25.00 m at 1:500.
  const zoomLabel = await page.getByRole('button', { name: /^\d+%$/ }).first().textContent();
  const zoom = Number.parseInt(String(zoomLabel), 10) / 100;
  const start = { x: 500, y: 420 };
  await page.keyboard.down('Control');
  await page.mouse.click(start.x, start.y);
  await page.mouse.move(start.x + 141.732 * zoom, start.y, { steps: 4 });
  await expect(page.locator('.oo-pdf-measure-readout')).toContainText(/25[.,]00 m/u);
  await page.mouse.click(start.x + 141.732 * zoom, start.y);
  await page.keyboard.up('Control');
  await expect(measureCount(page)).toContainText('1 measurement', { timeout: 60_000 });
  await expect(errorToasts(page)).toHaveCount(0);
});
