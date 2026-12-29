import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { clickAndDownload, openPdfTools, resetAppState, selectAllObjects, uploadPdf } from './util';
import {
  createForeignShapeFixture, FOREIGN_CIRCLE_MARK, FOREIGN_CIRCLE_RECT, FOREIGN_SQUARE_MARK, FOREIGN_SQUARE_RECT,
} from '../helpers/create-foreign-shape-fixture.mjs';

// Moving a Square or Circle another program wrote (PDF-XChange style, its own /AP) keeps that program's drawing
// (pdf note undo-foreign-square-circle-appearance): a pure move goes as `translate`, /Rect moves and the /AP stays.
// Before, every move sent bounds and the worker drew PDFium's plain box instead (the blue diagonal was gone). Undo,
// Redo, the saved file and a cold reopen all keep the drawing. A resize draws PDFium's box; its Undo brings the
// other program's drawing back.

const settled = async (page: Page) => {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/u, { timeout: 60_000 });
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
};

type Shape = { rect: number[]; appearance: string };

async function shapes(bytes: Uint8Array) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const annots = document.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'), PDFLib.PDFArray);
  const found: Record<string, Shape> = {};
  for (let index = 0; index < annots.size(); index += 1) {
    const annotation = annots.lookup(index, PDFLib.PDFDict);
    const subtype = String(annotation.get(PDFLib.PDFName.of('Subtype')));
    if (subtype !== '/Square' && subtype !== '/Circle') continue;
    const rect = annotation.lookup(PDFLib.PDFName.of('Rect'), PDFLib.PDFArray).asArray()
      .map(value => (value as PDFLib.PDFNumber).asNumber());
    const normal = document.context.lookup(annotation.lookup(PDFLib.PDFName.of('AP'), PDFLib.PDFDict).get(PDFLib.PDFName.of('N')));
    // A re-imported fragment wraps the original content in Form XObjects: collect nested forms too.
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
    found[subtype.slice(1).toLowerCase()] = { rect, appearance: contents.join('\n') };
  }
  return found as { square: Shape; circle: Shape };
}

// Position within 3 pt of the pointer move (snapping may round it), size exact.
const expectRect = (actual: number[], expected: readonly number[], dx = 0, dy = 0) => {
  const tolerance = dx || dy ? 3 : 0.5;
  expect(Math.abs(actual[0] - (expected[0] + dx))).toBeLessThan(tolerance);
  expect(Math.abs(actual[1] - (expected[1] + dy))).toBeLessThan(tolerance);
  expect(actual[2] - actual[0]).toBeCloseTo(expected[2] - expected[0], 1);
  expect(actual[3] - actual[1]).toBeCloseTo(expected[3] - expected[1], 1);
};

async function drag(page: Page, object: Locator, dx: number, dy: number) {
  const box = (await object.boundingBox())!;
  const start = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.7 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 12 });
  await page.mouse.up();
  await settled(page);
  await expect.poll(async () => {
    const now = (await object.boundingBox())!;
    return Math.abs(now.x - box.x - dx) < 4 && Math.abs(now.y - box.y - dy) < 4;
  }, { timeout: 30_000 }).toBe(true);
}

const save = async (page: Page, name: string) => new Uint8Array((await clickAndDownload(page,
  () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).bytes);

test('moving another program\'s square and circle keeps its drawing through Undo, Redo, save and reopen', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const fixture = testInfo.outputPath('foreign-shapes.pdf');
  writeFileSync(fixture, await createForeignShapeFixture());
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  const sheet = page.locator('.oo-pdf-sheet').first();
  const square = sheet.locator('.oo-pdf-object.type-rect').first();
  const circle = sheet.locator('.oo-pdf-object.type-ellipse').first();
  await expect(square).toBeVisible({ timeout: 30_000 });
  await expect(circle).toBeVisible();
  await sheet.screenshot({ path: testInfo.outputPath('1-original.png') });
  // Page points per screen pixel (the page is 600 pt wide).
  const scale = 600 / (await sheet.locator('.oo-pdf-page-surface').first().boundingBox())!.width;

  await drag(page, square, 60, 40);
  await drag(page, circle, -50, 30);
  await page.keyboard.press('Escape');
  await sheet.screenshot({ path: testInfo.outputPath('2-moved.png') });
  const moved = await shapes(await save(page, 'foreign-shapes-moved'));
  expectRect(moved.square.rect, FOREIGN_SQUARE_RECT, 60 * scale, -40 * scale);
  expectRect(moved.circle.rect, FOREIGN_CIRCLE_RECT, -50 * scale, -30 * scale);
  expect(moved.square.appearance).toContain(FOREIGN_SQUARE_MARK);
  expect(moved.circle.appearance).toContain(FOREIGN_CIRCLE_MARK);

  await page.keyboard.press('Control+z');
  await settled(page);
  await page.keyboard.press('Control+z');
  await settled(page);
  const undone = await shapes(await save(page, 'foreign-shapes-undone'));
  expectRect(undone.square.rect, FOREIGN_SQUARE_RECT);
  expectRect(undone.circle.rect, FOREIGN_CIRCLE_RECT);
  expect(undone.square.appearance).toContain(FOREIGN_SQUARE_MARK);
  expect(undone.circle.appearance).toContain(FOREIGN_CIRCLE_MARK);
  await sheet.screenshot({ path: testInfo.outputPath('3-undone.png') });

  await page.keyboard.press('Control+Shift+z');
  await settled(page);
  await page.keyboard.press('Control+Shift+z');
  await settled(page);
  const redoneBytes = await save(page, 'foreign-shapes-redone');
  const redone = await shapes(redoneBytes);
  expectRect(redone.square.rect, FOREIGN_SQUARE_RECT, 60 * scale, -40 * scale);
  expectRect(redone.circle.rect, FOREIGN_CIRCLE_RECT, -50 * scale, -30 * scale);
  expect(redone.square.appearance).toContain(FOREIGN_SQUARE_MARK);
  expect(redone.circle.appearance).toContain(FOREIGN_CIRCLE_MARK);

  // Cold reopen of the saved file: its square moves again and still carries the other program's drawing.
  const savedPath = testInfo.outputPath('foreign-shapes-redone.pdf');
  writeFileSync(savedPath, redoneBytes);
  await uploadPdf(page, savedPath);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  const reopenedSheet = page.locator('.oo-pdf-sheet').first();
  const reopenedSquare = reopenedSheet.locator('.oo-pdf-object.type-rect').first();
  await expect(reopenedSquare).toBeVisible({ timeout: 30_000 });
  await selectAllObjects(page);
  await drag(page, reopenedSquare, 0, 50);
  const again = await shapes(await save(page, 'foreign-shapes-reopened'));
  expectRect(again.square.rect, FOREIGN_SQUARE_RECT, 60 * scale, -90 * scale);
  expect(again.square.appearance).toContain(FOREIGN_SQUARE_MARK);
  await reopenedSheet.screenshot({ path: testInfo.outputPath('4-reopened-moved.png') });
});

// A resize draws PDFium's box (the user reshaped it); its Undo puts the other program's drawing back, read as a fragment
// before the change, at its old /Rect. Redo is the resized box again.
test('Undo of a resize of another program\'s square brings its drawing back', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('foreign-shapes.pdf');
  writeFileSync(fixture, await createForeignShapeFixture());
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  const sheet = page.locator('.oo-pdf-sheet').first();
  const square = sheet.locator('.oo-pdf-object.type-rect').first();
  await expect(square).toBeVisible({ timeout: 30_000 });
  await square.click();
  await expect(square).toHaveClass(/is-selected/u);
  const handle = (await square.locator('.oo-pdf-resize.se').first().boundingBox())!;
  const at = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(at.x + 50, at.y + 30, { steps: 10 });
  await page.mouse.up();
  await settled(page);
  const resized = await shapes(await save(page, 'foreign-square-resized'));
  expect(resized.square.rect[2] - resized.square.rect[0]).toBeGreaterThan(FOREIGN_SQUARE_RECT[2] - FOREIGN_SQUARE_RECT[0] + 20);
  await sheet.screenshot({ path: testInfo.outputPath('5-resized.png') });

  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await settled(page);
  const undone = await shapes(await save(page, 'foreign-square-resize-undone'));
  expectRect(undone.square.rect, FOREIGN_SQUARE_RECT);
  expect(undone.square.appearance).toContain(FOREIGN_SQUARE_MARK);
  await sheet.screenshot({ path: testInfo.outputPath('6-resize-undone.png') });

  await page.keyboard.press('Control+Shift+z');
  await settled(page);
  const redone = await shapes(await save(page, 'foreign-square-resize-redone'));
  expect(redone.square.rect[2] - redone.square.rect[0]).toBeCloseTo(resized.square.rect[2] - resized.square.rect[0], 1);
  expect(redone.square.appearance).not.toContain(FOREIGN_SQUARE_MARK);
});
