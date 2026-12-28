import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { openPdfTools, switchTab, uploadPdf } from './util';

async function createProtectedFixture(path: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 300]).drawText('PROTECTED PAGE ONE');
  pdf.addPage([400, 300]).drawText('PROTECTED PAGE TWO');
  const outlines = PDFDict.withContext(pdf.context);
  outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlines.set(PDFName.of('Count'), PDFNumber.of(0));
  pdf.catalog.set(PDFName.of('Outlines'), pdf.context.register(outlines));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

test('native form duplication stays live without protected-structure removal', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('protected-consolidation.pdf');
  const pdf = await PDFDocument.create();
  const fixturePage = pdf.addPage([400, 300]);
  fixturePage.drawText('PROTECTED FORM PAGE');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const field = pdf.getForm().createTextField('protected.value');
  field.setText('Fernwork');
  field.addToPage(fixturePage, { x: 40, y: 150, width: 220, height: 35, font });
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);

  await switchTab(page, 'organize');
  await page.getByRole('button', { name: /^Duplicate$/ }).click();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 45_000 });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  await expect(page.getByRole('status', { name: 'Page order needs a choice' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);
});

test('cross-document import keeps the explicit form-structure choice', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const destination = testInfo.outputPath('structured-import-destination.pdf');
  const donor = testInfo.outputPath('structured-import-donor.pdf');
  const pdf = await PDFDocument.create();
  const fixturePage = pdf.addPage([400, 300]);
  fixturePage.drawText('FORM IMPORT DESTINATION');
  const field = pdf.getForm().createTextField('import.owner');
  field.addToPage(fixturePage, { x: 40, y: 150, width: 220, height: 35 });
  writeFileSync(destination, await pdf.save({ useObjectStreams: false }));
  const donorPdf = await PDFDocument.create();
  donorPdf.addPage([400, 300]).drawText('IMPORTED PAGE');
  writeFileSync(donor, await donorPdf.save({ useObjectStreams: false }));

  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, destination);
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(donor);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 45_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'unavailable');
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
  const choice = page.getByRole('status', { name: 'Page order needs a choice' });
  await expect(choice).toContainText('interactive forms/signature fields');
});

test('native page reorder keeps an ordinary PDF in its live session', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('ordinary-reorder.pdf');
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 300]).drawText('ORDINARY PAGE ONE');
  pdf.addPage([400, 300]).drawText('ORDINARY PAGE TWO');
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  const originalPageIds = await page.locator('.oo-pdf-sheet').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id')));

  await switchTab(page, 'organize');
  await page.getByRole('button', { name: 'Move down', exact: true }).click();

  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 45_000 });
  await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fernworkLastPdfConsolidation || null)).toBeNull();
  await expect.poll(() => page.locator('.oo-pdf-sheet').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id'))))
    .toEqual([originalPageIds[1], originalPageIds[0]]);
});

test('native protected reorder stays live without asking to remove structures', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('protected-reorder.pdf');
  await createProtectedFixture(fixture);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  const originalPageIds = await page.locator('.oo-pdf-sheet').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id')));

  await switchTab(page, 'organize');
  await page.getByRole('button', { name: 'Move down', exact: true }).click();
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();

  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 45_000 });
  await expect(page.getByRole('status', { name: 'Page order needs a choice' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  await expect.poll(() => page.locator('.oo-pdf-sheet').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id'))))
    .toEqual([originalPageIds[1], originalPageIds[0]]);
});
