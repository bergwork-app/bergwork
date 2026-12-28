import { expect, Locator, Page, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clickAndDownload, openPdfTools, uploadPdf, selectAllObjects, openDetails } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function fixture(path: string) {
  const pdf = await PDFDocument.create(); const sheet = pdf.addPage([600, 480]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.drawText('ASPECT FONT NORM', { x: 60, y: 390, size: 20, font });
  const image = await pdf.embedPng(readFileSync(resolve('test/fixtures/images/img-blue.png')));
  sheet.drawImage(image, { x: 100, y: 160, width: 120, height: 80 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function resizeSouthEast(page: Page, object: Locator, dx: number, dy: number) {
  const handle = object.locator('.oo-pdf-resize.se'); await expect(handle).toBeVisible();
  const box = await handle.boundingBox(); if (!box) throw new Error('Resize handle has no bounds.');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 }); await page.mouse.up();
}

async function textScale(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const groups = new Map<number, any[]>();
  for (const item of (await (await doc.getPage(1)).getTextContent()).items as any[]) {
    if (!item.str || !Array.isArray(item.transform)) continue;
    const length = Math.hypot(item.transform[0], item.transform[1]) || 1;
    const normal = Math.round((
      -item.transform[1] * item.transform[4] + item.transform[0] * item.transform[5]
    ) / length * 1000) / 1000;
    groups.set(normal, [...(groups.get(normal) || []), item]);
  }
  const matching = [...groups.values()].filter(items => items.map(item => item.str).join('') === 'ASPECT FONT NORM');
  expect(matching).toHaveLength(1);
  const scales = matching[0].map(item => Math.hypot(item.transform[0], item.transform[1]));
  for (const candidate of scales) expect(candidate).toBeCloseTo(scales[0], 5);
  await doc.destroy(); return scales[0];
}

test('image numeric and handle resizing honor linked/unlinked ratio while text glyph scale stays fixed', async ({ page }, info) => {
  test.setTimeout(120_000); const source = info.outputPath('aspect.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await selectAllObjects(page);
  const image = page.locator('.oo-pdf-imagebox').first(); await image.dblclick();
  const layer = page.locator('.oo-pdf-layer-item.is-active').first(); await expect(layer).toContainText('Image');
  await openDetails(layer.locator('.oo-pdf-geometry-section'));
  const width = layer.getByLabel('Width', { exact: true }); const height = layer.getByLabel('Height', { exact: true });
  const proportions = layer.getByRole('checkbox', { name: 'Keep proportions' }); await expect(proportions).toBeChecked();
  const w0 = Number(await width.inputValue()); const h0 = Number(await height.inputValue()); let before = await revision(page);
  await width.fill(String(w0 + 60)); await width.press('Enter'); await expect.poll(() => revision(page)).toBe(before + 1);
  const linkedW = Number(await width.inputValue()); const linkedH = Number(await height.inputValue());
  expect(linkedW / linkedH).toBeCloseTo(w0 / h0, 2);

  await proportions.uncheck(); const unlockedH = Number(await height.inputValue()); before = await revision(page);
  await width.fill(String(linkedW + 40)); await width.press('Enter'); await expect.poll(() => revision(page)).toBe(before + 1);
  expect(Number(await height.inputValue())).toBeCloseTo(unlockedH, 3);

  await proportions.check(); await image.click(); const handleBefore = await image.boundingBox(); before = await revision(page);
  await resizeSouthEast(page, image, 48, 6); await expect.poll(() => revision(page)).toBe(before + 1);
  const handleAfter = await image.boundingBox();
  expect(handleAfter!.width / handleAfter!.height).toBeCloseTo(handleBefore!.width / handleBefore!.height, 1);

  const baseline = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'aspect-before-text');
  const scale = await textScale(baseline.bytes); const text = page.locator('.oo-pdf-textbox').first(); await text.click(); before = await revision(page);
  await resizeSouthEast(page, text, 70, 12); await expect.poll(() => revision(page)).toBe(before + 1);
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'aspect-after-text');
  expect(await textScale(exported.bytes)).toBeCloseTo(scale, 3);
});
