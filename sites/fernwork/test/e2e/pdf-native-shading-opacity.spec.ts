import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, openPropertySection, clickDocTab } from './util';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

async function fixture(path: string) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([260, 140]), ctx = pdf.context;
  const fn = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }));
  const shading = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [20, 0, 120, 0], Function: fn, Extend: [true, true] }));
  const target = ctx.register(ctx.obj({ Type: 'ExtGState', ca: .4, CA: .8, BM: 'Multiply' }));
  const sibling = ctx.register(ctx.obj({ Type: 'ExtGState', ca: .3, CA: .6 }));
  page.node.set(PDFName.of('Resources'), ctx.obj({
    Shading: { Sh0: shading }, ExtGState: { Target: target, Sibling: sibling },
  }));
  page.node.addContentStream(ctx.register(ctx.flateStream(
    '/Target gs /Sh0 sh q /Sibling gs 0 1 0 rg 180 30 40 30 re f Q',
  )));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
async function shadingRow(page: Page) {
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  if (!await inspector.isVisible()) await openLayers(page);
  await expect(inspector).toBeVisible();
  const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
  if (await original.isVisible()) await original.click();
  const rows = inspector.getByRole('tree', { name: 'PDF layers' }).getByRole('treeitem').filter({ hasText: /Shading/i });
  await expect(rows).toHaveCount(1);
  const row = rows.first();
  await row.locator('.oo-pdf-layer-row').click();
  await openPropertySection(row, 'Appearance');
  return row;
}
async function channels(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const states = pdf.getPage(0).node.Resources()?.lookup(PDFName.of('ExtGState'), PDFDict);
  return (states?.values() || []).map(value => {
    const state = pdf.context.lookup(value, PDFDict);
    return [
      state.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber() ?? 1,
      state.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber() ?? 1,
    ];
  });
}

test('unbounded Shading opacity uses the pure stable-ID UI payload and survives export plus cold reopen', async ({ page }, testInfo) => {
  const source = testInfo.outputPath('unbounded-shading-opacity.pdf');
  await fixture(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  let row = await shadingRow(page), slider = row.getByLabel('Opacity', { exact: true });
  const before = await revision(page);
  await slider.fill('0.7');
  await slider.blur();
  await expect.poll(() => revision(page)).toBe(before + 1);
  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'unbounded-shading-opacity');
  const exportedChannels = await channels(exported.bytes);
  expect(exportedChannels.some(([fill, stroke]) => Math.abs(fill - .7) < 1e-6 && Math.abs(stroke - .7) < 1e-6)).toBe(true);
  expect(exportedChannels.some(([fill, stroke]) => Math.abs(fill - .3) < 1e-6 && Math.abs(stroke - .6) < 1e-6)).toBe(true);

  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  row = await shadingRow(page); slider = row.getByLabel('Opacity', { exact: true });
  await expect(slider).toHaveValue('0.7');
});
