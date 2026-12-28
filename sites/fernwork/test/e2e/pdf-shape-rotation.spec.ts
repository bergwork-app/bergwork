import { test, expect } from '@playwright/test';
import { writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFStream } from 'pdf-lib';
import { availableCommand, clickAndDownload, openPdfTools, uploadPdf, selectAllObjects, selectPdfTool } from './util';

// Green ink bounding box of a P6 PPM rendered by mutool (72 dpi => 1 pt = 1 px).
function greenInkBounds(ppm: Buffer) {
  const header = ppm.toString('latin1', 0, 50).split(/\s+/);
  const width = Number(header[1]);
  const height = Number(header[2]);
  let offset = 0; let fields = 0;
  while (fields < 4) { while (/\s/.test(String.fromCharCode(ppm[offset]))) offset++; while (!/\s/.test(String.fromCharCode(ppm[offset]))) offset++; fields++; }
  offset++;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = offset + (y * width + x) * 3;
    const r = ppm[i], g = ppm[i + 1], b = ppm[i + 2];
    if (g > 80 && g > r + 40 && g > b + 40) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

test('a drawn rectangle rotated by 30 degrees exports and reopens rotated', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  test.skip(!availableCommand('mutool', ['-v']), 'mutool is required to rasterize the export.');
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectPdfTool(page, 'Rect');
  // New shapes default to a black stroke; the raster check below looks for green ink.
  await page.getByRole('toolbar', { name: 'Rect options' }).getByLabel('Stroke color').fill('#15803d');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const rect = (await surface.boundingBox())!;
  await page.mouse.move(rect.x + 120, rect.y + 120);
  await page.mouse.down();
  await page.mouse.move(rect.x + 320, rect.y + 200, { steps: 6 });
  await page.mouse.up();
  const obj = page.locator('.oo-pdf-object.type-rect').first();
  await expect(obj).toBeVisible();
  await selectAllObjects(page);
  await obj.click();
  const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  const before = await revision();
  const handle = page.locator('.oo-pdf-rotate-handle').first();
  await handle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(revision, { timeout: 30_000 }).toBeGreaterThan(before);
  // Live overlay: the whole frame rotates about its centre.
  await expect(obj).toHaveCSS('transform', /matrix\(0\.86/);

  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'shape-rotation');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = doc.getPages()[0].node.Annots()!;
  let square: any = null;
  for (let i = 0; i < annots.size(); i++) {
    const dict = annots.lookup(i, PDFDict);
    if (dict.get(PDFName.of('Subtype'))?.toString() === '/Square') square = dict;
  }
  expect(square).toBeTruthy();
  const rectArr = square.lookup(PDFName.of('Rect'), PDFArray).asArray().map((v: any) => v.asNumber());
  const stream = square.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream) as any;
  const matrix = stream.dict.lookup(PDFName.of('Matrix'), PDFArray).asArray().map((v: any) => v.asNumber());
  const bbox = stream.dict.lookup(PDFName.of('BBox'), PDFArray).asArray().map((v: any) => v.asNumber());
  // 200 x 80 box rotated 30 degrees: hull 213.2 x 169.3, BBox stays the box.
  expect(Math.abs(rectArr[2] - rectArr[0])).toBeCloseTo(200 * Math.cos(Math.PI / 6) + 80 * Math.sin(Math.PI / 6), 0);
  expect(Math.abs(rectArr[3] - rectArr[1])).toBeCloseTo(200 * Math.sin(Math.PI / 6) + 80 * Math.cos(Math.PI / 6), 0);
  expect(Math.abs(bbox[2] - bbox[0])).toBeCloseTo(200, 0);
  expect(Math.abs(bbox[3] - bbox[1])).toBeCloseTo(80, 0);
  expect(matrix[0]).toBeCloseTo(Math.cos(Math.PI / 6), 2);
  expect(Math.abs(matrix[1])).toBeCloseTo(Math.sin(Math.PI / 6), 2);

  const pdfPath = testInfo.outputPath('shape-rotation.pdf');
  writeFileSync(pdfPath, bytes);
  const ppmPath = testInfo.outputPath('shape-rotation.ppm');
  // mutool exits 1 when it only warned (e.g. missing ICC support); the file decides.
  spawnSync('mutool', ['draw', '-o', ppmPath, '-r', '72', pdfPath, '1']);
  expect(readFileSync(ppmPath).length).toBeGreaterThan(1000);
  const ink = greenInkBounds(readFileSync(ppmPath));
  expect(ink.width).toBeGreaterThan(205);
  expect(ink.width).toBeLessThan(222);
  expect(ink.height).toBeGreaterThan(160);
  expect(ink.height).toBeLessThan(178);

  // Reopen the export: the upright box and the angle come back.
  await uploadPdf(page, pdfPath);
  const reopened = page.locator('.oo-pdf-object.type-rect').first();
  await expect(reopened).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => reopened.evaluate((node: HTMLElement) => Math.round(parseFloat(node.style.width))), { timeout: 30_000 }).toBeGreaterThan(190);
  await expect(reopened).toHaveCSS('transform', /matrix\(0\.86/);
});
