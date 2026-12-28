import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf } from './util';

const TEXT = 'Alexandra Marie von Fernwork';

async function exported(page: Page, prefix: string) {
  return clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, prefix);
}

async function assertFullPaint(bytes: Buffer, path: string) {
  const text = execFileSync('mutool', ['draw', '-F', 'txt', path, '1'], { encoding: 'utf8' });
  expect(text.replace(/\s+/gu, ' ').trim()).toBe(TEXT);
  const pdf = await PDFDocument.load(bytes);
  const form = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  expect(form.lookup(PDFName.of('Fields'), PDFArray).size()).toBe(0);
  const annotations = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  expect(annotations.size()).toBe(1);
  const annotation = annotations.lookup(0, PDFDict);
  const appearance = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
  if (!(appearance instanceof PDFRawStream)) throw new Error('Signature has no native normal appearance stream.');
  const stream = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
  const sizes = [...stream.matchAll(/\/[^\s]+\s+([\d.]+)\s+Tf\b/gu)].map(match => Number(match[1]));
  expect(sizes.length).toBeGreaterThan(0);
  for (const size of sizes) expect(size).toBe(34);
  const rect = annotation.lookup(PDFName.of('Rect'), PDFArray);
  const bbox = appearance.dict.lookup(PDFName.of('BBox'), PDFArray);
  const number = (array: PDFArray, index: number) => array.lookup(index, PDFNumber).asNumber();
  for (const axis of [0, 1]) {
    expect(number(rect, axis + 2) - number(rect, axis)).toBeCloseTo(number(bbox, axis + 2) - number(bbox, axis), 3);
  }
}

test('long typed signature wraps on a narrow page without clipping or shrinking its font', async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const source = info.outputPath('narrow.pdf');
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  writeFileSync(source, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await selectPdfTool(page, 'Visual signature');
  await page.getByLabel('Visual signature options').getByLabel('Text').fill(TEXT);
  const box = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(before + 1);
  const editor = page.locator('.oo-pdf-object.type-signature textarea');
  if (await editor.isVisible()) await editor.press('Control+Enter');
  const saved = await exported(page, 'signature-narrow-full');
  await assertFullPaint(saved.bytes, saved.path);
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', saved.path, info.outputPath('narrow-signature')]);
  const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 320, height: 720 } });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, saved.path);
    await expect(fresh.locator('.oo-pdf-object.type-text')).toHaveAttribute('aria-label', `Text: ${TEXT}`);
    const reopened = await exported(fresh, 'signature-narrow-reopened');
    await assertFullPaint(reopened.bytes, reopened.path);
  } finally { await context.close(); }
});
