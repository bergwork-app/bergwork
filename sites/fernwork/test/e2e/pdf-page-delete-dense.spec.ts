import { expect, test, type Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { openPagesPanel, openPdfTools, privatePdf, resetAppState, uploadPdf, closeToolsDrawer, MISSING_PRIVATE_PDF } from './util';
import { tempo } from '../support/tempo';

// PDF-F15 / PDF-F16: deleting a page of a plan whose other page is a dense vector map. Removing a page does not
// change the surviving page's content, yet its re-inspection searched every object of the page for each of its
// bindings (quadratic): on dense plan A (43,518 objects) the inspection ran for minutes, the shell's request timed
// out after 45 s, and every tile render queued behind it timed out too, so zooming in stayed blurry.

const densePlanA = privatePdf('dense-plan-a');

/** Page 1: a short letter. Page 2: `paths` separate stroked lines (one PDFium path object each), a synthetic map. */
async function densePlanFixture(path: string, paths = 12_000) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const letter = pdf.addPage([595.32, 841.92]);
  letter.drawText('Cover letter', { x: 72, y: 760, size: 18, font });
  const plan = pdf.addPage([595.32, 841.92]);
  const ops: string[] = ['0.2 w'];
  // A deterministic scatter of short lines, every one its own path object, all distinct.
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let index = 0; index < paths; index += 1) {
    const x = 20 + random() * 555, y = 20 + random() * 800;
    ops.push(`${x.toFixed(2)} ${y.toFixed(2)} m ${(x + 2 + random() * 8).toFixed(2)} ${(y + random() * 8).toFixed(2)} l S`);
  }
  const stream = pdf.context.flateStream(ops.join('\n'));
  plan.node.set(PDFName.of('Contents'), pdf.context.register(stream));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function openAndWaitForInspection(page: Page, file: string, pageCount: number) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
  // Both pages inspected: the plan page has bindings that the delete has to carry over.
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.inspectedPageCount || 0),
    { timeout: 120_000 }).toBe(pageCount);
}

/** Deletes the first page; returns the milliseconds until the page change, its re-inspection included, is done. */
async function deleteFirstPage(page: Page) {
  const warnings: string[] = [];
  page.on('console', message => {
    if (/timed out|could not be inspected|inspection failed/iu.test(message.text())) warnings.push(message.text());
  });
  await openPagesPanel(page);
  await page.locator('.oo-pdf-thumb').nth(0).click();
  const messung = tempo.start();
  const started = Date.now();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.normalEditPath),
    { timeout: 240_000, intervals: [100] }).toBe('native-page-topology');
  const elapsed = Date.now() - started;
  const timing = await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.timing);
  console.log(`[page delete] ${elapsed} ms`, JSON.stringify(timing));
  await closeToolsDrawer(page);
  messung.ende();
  return { elapsed, timing, warnings, messung };
}

/** Zooms in on the remaining page and waits for sharp tiles (PDF-F16). */
async function expectSharpTilesAfterZoom(page: Page) {
  await page.locator('.oo-pdf-sheet').first().hover();
  // Zoom until the page is drawn in tiles (a cheap page stays one sharp raster for longer).
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Control');
    await page.waitForTimeout(250);
    if (step >= 3 && await page.locator('canvas.oo-pdf-page-tile').count()) break;
  }
  await expect.poll(() => page.locator('canvas.oo-pdf-page-tile.is-ready').count(), { timeout: 30_000 }).toBeGreaterThan(0);
}

test('deleting a page next to a dense plan page is quick and the plan zooms sharp', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const file = testInfo.outputPath('dense-plan.pdf');
  await densePlanFixture(file);
  await openAndWaitForInspection(page, file, 2);
  const { elapsed, timing, warnings, messung } = await deleteFirstPage(page);
  // Before the fix the re-inspection alone took about 35 s for these 12,000 lines; now well under 2 s.
  messung.unter(`inspection ${JSON.stringify(timing)}`, timing?.inspectionMs, 8_000);
  messung.unter('page deleted', elapsed, 20_000);
  expect(warnings).toEqual([]);
  // The surviving page was inspected again (its objects stay editable).
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages?.[0]?.objectCount || 0),
    { timeout: 30_000 }).toBeGreaterThan(11_000);
  await expectSharpTilesAfterZoom(page);
});

test('deleting the first page of dense plan A is quick and the plan zooms sharp', async ({ page }) => {
  test.skip(!existsSync(densePlanA), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  await openAndWaitForInspection(page, densePlanA, 2);
  const { elapsed, timing, warnings, messung } = await deleteFirstPage(page);
  // Before: the inspection request timed out after 45 s (and kept the worker busy for 150 s). Now about 5 s, the
  // cold inspection of the 43,518-object page, as when the file is opened.
  messung.unter(`inspection ${JSON.stringify(timing)}`, timing?.inspectionMs, 25_000);
  messung.unter('page deleted', elapsed, 40_000);
  expect(warnings).toEqual([]);
  await expectSharpTilesAfterZoom(page);
});
