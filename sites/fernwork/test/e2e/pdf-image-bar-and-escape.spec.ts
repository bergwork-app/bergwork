// Finds at real images (2026-12-24): the small bar lay over the place where an image is turned, a thick orange ring stayed around it after
// Escape, and a drag that started on the bar marked the text of the whole window.
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });

for (const [where, y] of [['in the middle', 300], ['at the top of the page', 690]] as const) test(`a small image ${where} can be turned at every corner, and Escape lets go of it`, async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')));
  pdf.addPage([595, 780]).drawImage(image, { x: 250, y, width: 90, height: 70 });
  const file = info.outputPath('bild.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, file);
  await selectPdfTool(page, 'Select');
  const picture = page.locator('.oo-pdf-imagebox').first();
  const box = (await picture.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(picture).toHaveClass(/is-selected/);
  const bar = page.locator('.oo-pdf-mini-toolbar');
  await expect(bar).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('gewaehlt.png') });
  const frame = (await picture.boundingBox())!;
  for (const [x, top] of [[frame.x - 9, frame.y - 9], [frame.x + frame.width + 9, frame.y - 9], [frame.x - 9, frame.y + frame.height + 9], [frame.x + frame.width + 9, frame.y + frame.height + 9]]) {
    expect(await page.evaluate(([px, py]) => String(document.elementFromPoint(px, py)?.className), [x, top]), `the corner at ${Math.round(x)}, ${Math.round(top)}`).toContain('oo-pdf-rotate-zone');
  }
  // A drag from the bar's edge over the window marks nothing.
  const at = (await bar.boundingBox())!;
  await page.mouse.move(at.x + 3, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + 260, at.y + 220, { steps: 6 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()))).toBe('');
  await waitIdle(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.oo-pdf-imagebox.is-selected')).toHaveCount(0);
  await page.mouse.move(8, 500);
  await page.screenshot({ path: info.outputPath('nach-escape.png') });
  expect(await picture.evaluate(node => ({ focus: node === document.activeElement, outline: getComputedStyle(node).outlineColor === 'rgb(245, 158, 11)' }))).toEqual({ focus: false, outline: false });
});

test('after Escape the next Tab goes on from the object that was clicked', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')));
  const sheet = pdf.addPage([595, 780]);
  for (const y of [560, 420, 280]) sheet.drawImage(image, { x: 250, y, width: 90, height: 70 });
  const file = info.outputPath('drei.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, file);
  await selectPdfTool(page, 'Select');
  const pictures = page.locator('.oo-pdf-imagebox');
  await expect(pictures).toHaveCount(3);
  const focused = () => page.evaluate(() => [...document.querySelectorAll('.oo-pdf-imagebox')].indexOf(document.activeElement as Element));
  const box = (await pictures.nth(1).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(pictures.nth(1)).toHaveClass(/is-selected/);
  await page.keyboard.press('Escape');
  expect(await focused(), 'no object has the focus').toBe(-1);
  await page.keyboard.press('Tab');
  expect(await focused(), 'the one after it').toBe(2);
});
