import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { clickAndDownload, openPdfTools, openToolbarPopover, resetAppState, uploadPdf } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { createForeignMeasureFixture, FOREIGN_LINE, FOREIGN_LINE_MARK } from '../helpers/create-foreign-measure-fixture.mjs';

// Undo of a move of a measurement another program wrote (PDF-XChange style, its own /AP) gives back that program's
// picture, not Fernwork's (pdf note undo-foreign-annotation-appearance): the measure layer reads the /AP as a fragment
// before it rewrites the measurement, the Undo imports it again. The saved file carries the original drawing; Redo
// shows Fernwork's picture again.

const settled = async (page: Page) => {
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
};
// The distance only (the fixture's foreign polygon is a measure-layer item too).
const measurements = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-measure-item[data-measure-id^="measure"]');

async function lineAppearance(bytes: Uint8Array) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const annots = document.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'), PDFLib.PDFArray);
  for (let index = 0; index < annots.size(); index += 1) {
    const annotation = annots.lookup(index, PDFLib.PDFDict);
    if (String(annotation.get(PDFLib.PDFName.of('Subtype'))) !== '/Line') continue;
    const normal = document.context.lookup(annotation.lookup(PDFLib.PDFName.of('AP'), PDFLib.PDFDict).get(PDFLib.PDFName.of('N')));
    // A re-imported fragment wraps the original content in Form XObjects (two levels): collect nested forms too.
    const contents: string[] = [];
    const collect = (stream: PDFLib.PDFRawStream, depth: number) => {
      contents.push(Buffer.from(PDFLib.decodePDFRawStream(stream).decode()).toString('latin1'));
      if (depth >= 4) return;
      const xobjects = stream.dict.lookupMaybe(PDFLib.PDFName.of('Resources'), PDFLib.PDFDict)
        ?.lookupMaybe(PDFLib.PDFName.of('XObject'), PDFLib.PDFDict);
      for (const key of xobjects?.keys() || []) {
        const form = xobjects!.lookup(key);
        if (form instanceof PDFLib.PDFRawStream) collect(form, depth + 1);
      }
    };
    collect(normal as PDFLib.PDFRawStream, 0);
    return contents.join('\n');
  }
  throw new Error('No line annotation.');
}

test('Undo of a move of another program\'s measurement brings its own appearance back', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('foreign-measure.pdf');
  writeFileSync(fixture, await createForeignMeasureFixture());
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  // The Distance tool shows the measure layer; Select edits its items.
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Distance', exact: true }).click();
  await expect(measurements(page)).toHaveCount(1, { timeout: 30_000 });
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  const sheet = page.locator('.oo-pdf-sheet').first();
  await sheet.screenshot({ path: testInfo.outputPath('1-original.png') });

  const box = (await measurements(page).first().boundingBox())!;
  const start = { x: box.x + box.width * 0.3, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 80, { steps: 12 });
  await page.mouse.up();
  await settled(page);
  // The dimension line moves away from its measured points, joined by extension lines (Rückmeldung 2026-12-22).
  await expect.poll(async () => { const now = (await measurements(page).first().boundingBox())!; return now.y + now.height; }, { timeout: 30_000 })
    .toBeGreaterThan(box.y + box.height + 40);
  await sheet.screenshot({ path: testInfo.outputPath('2-moved.png') });

  await page.keyboard.press('Control+z');
  await expect.poll(async () => { const now = (await measurements(page).first().boundingBox())!; return Math.abs(now.y - box.y) + Math.abs(now.height - box.height); }, { timeout: 30_000 }).toBeLessThan(2);
  await settled(page);
  await page.waitForTimeout(300);
  await sheet.screenshot({ path: testInfo.outputPath('3-undone.png') });

  const undone = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'foreign-measure-undo');
  const undoneBytes = new Uint8Array(undone.bytes);
  const [item] = (await readMeasureData(PDFLib, undoneBytes)).pages[0].items;
  // The original points (the /L writer stores 32-bit floats: 291.732 comes back as 291.73199).
  [FOREIGN_LINE.from, FOREIGN_LINE.to].forEach((point, index) => {
    expect(item.points[index].x).toBeCloseTo(point.x, 2);
    expect(item.points[index].y).toBeCloseTo(point.y, 2);
  });
  // The other program's drawing, not Fernwork's.
  expect(await lineAppearance(undoneBytes)).toContain(FOREIGN_LINE_MARK);

  await page.keyboard.press('Control+Shift+z');
  // The dimension line moves away from its measured points, joined by extension lines (Rückmeldung 2026-12-22).
  await expect.poll(async () => { const now = (await measurements(page).first().boundingBox())!; return now.y + now.height; }, { timeout: 30_000 })
    .toBeGreaterThan(box.y + box.height + 40);
  await settled(page);
  const redone = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'foreign-measure-redo');
  expect(await lineAppearance(new Uint8Array(redone.bytes))).not.toContain(FOREIGN_LINE_MARK);
});
