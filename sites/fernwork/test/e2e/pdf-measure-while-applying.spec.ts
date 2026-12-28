import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { clickAndDownload, openPdfTools, openToolbarPopover, resetAppState, uploadPdf } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { measureBar, measureCount, scaleButton, setScale } from './support/measure-ui';

// PDF-F19: a measurement set while "Applying change" (Set scale, Calibrate) still runs must show the new scale once it
// lands, and a measurement of length 0 (the second click on the first point) is not saved.
// The plan is a plain page (no scale in the file): 141.732 pt = 50 mm on paper = 25.00 m at 1:500.

const PLAN = { width: 841.89, height: 595.28 };
const LINE = { from: { x: 150, y: 300 }, to: { x: 291.732, y: 300 } };

async function plainPlan(path: string) {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([PLAN.width, PLAN.height]);
  page.drawLine({ start: LINE.from, end: LINE.to, thickness: 1 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function openPlan(page: Page, path: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Distance', exact: true }).click();
  await expect(page.locator('.oo-pdf-measure-layer.is-drawing').first()).toBeVisible();
}

async function screenPoint(page: Page, point: { x: number; y: number }) {
  const box = await page.locator('.oo-pdf-measure-layer').first().boundingBox();
  if (!box) throw new Error('No measure layer.');
  const zoom = box.width / PLAN.width;
  return { x: box.x + point.x * zoom, y: box.y + (PLAN.height - point.y) * zoom };
}

const settled = async (page: Page) => {
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
};

test('a measurement placed while the scale is being written shows the new scale (PDF-F19)', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('plain-plan.pdf');
  await plainPlan(fixture);
  await openPlan(page, fixture);

  // Enter writes the scale (a queued PDF change); the line is drawn at once, while "Applying change" still shows.
  // A slowed CPU keeps the write running long enough for both clicks to land before it does.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 8 });
  await setScale(page, '500');
  const a = await screenPoint(page, LINE.from);
  const b = await screenPoint(page, LINE.to);
  await page.keyboard.down('Control'); // no snapping
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up('Control');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  await settled(page);
  await expect(scaleButton(page)).toContainText('1 : 500', { timeout: 60_000 });
  await expect(measureCount(page)).toContainText('1 measurement', { timeout: 60_000 });

  // The measurement the PDF holds says 25.00 m, not the 50 mm of the old 1:1 scale.
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'f19');
  const data = await readMeasureData(PDFLib, new Uint8Array(download.bytes));
  const items = data.pages[0].items;
  expect(items).toHaveLength(1);
  expect(items[0].value).toBeCloseTo(25, 1);
});

test('a measurement of length 0 is not saved (PDF-F19)', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('plain-plan.pdf');
  await plainPlan(fixture);
  await openPlan(page, fixture);
  const a = await screenPoint(page, LINE.from);
  await page.keyboard.down('Control');
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(a.x, a.y);
  await page.keyboard.up('Control');
  await settled(page);
  await page.waitForTimeout(1000);
  await expect(measureCount(page)).toContainText('0 measurements');
  await expect(measureBar(page)).toBeVisible();
});
