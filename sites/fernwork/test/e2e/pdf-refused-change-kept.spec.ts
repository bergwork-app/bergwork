// A change PDFium refuses never goes missing unnoticed: typed text is kept and no file is written until the user decides,
// any other refused change is named by the save (2026-12-23: a typed letter was missing in the saved file, nothing said so).
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { installTransactionRejector } from './transaction-rejector';
import { clickDocTab, extractPdfText, openPdfTools, selectAllObjects, selectPdfTool, setSelectableType, uploadPdf } from './util';

async function open(page: Page, testInfo: TestInfo) {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([612, 792]);
  sheet.drawText('KEEP A', { x: 72, y: 690, size: 22, font: await doc.embedFont(StandardFonts.Helvetica) });
  sheet.drawRectangle({ x: 72, y: 510, width: 145, height: 80, color: rgb(0.92, 0.95, 1), borderColor: rgb(0.08, 0.3, 0.75), borderWidth: 4 });
  const fixture = testInfo.outputPath('refused.pdf');
  writeFileSync(fixture, await doc.save({ useObjectStreams: false }));
  await installTransactionRejector(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}
const refuseNext = (page: Page) => page.evaluate(() => { (window as any).__pdfTransactionFault.remaining += 1; });
const refused = (page: Page) => expect.poll(() => page.evaluate(() => (window as any).__pdfTransactionFault.rejected)).toBe(1);
const notice = (page: Page) => page.getByRole('alert', { name: 'Text not applied' });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save PDF', exact: true }).first();
async function savedText(page: Page, testInfo: TestInfo) {
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await saveButton(page).click();
  const file = testInfo.outputPath('saved.pdf');
  await (await download).saveAs(file);
  return extractPdfText(readFileSync(file));
}
async function typeIntoLine(page: Page, text: string) {
  const line = page.locator('.oo-pdf-textbox[data-source-text="KEEP A"]').first();
  await line.dblclick();
  await line.locator('textarea').fill(text);
  await line.locator('textarea').press('Control+Enter');
}

test('typed text that is refused stops the save, and Try again brings it into the file', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await refuseNext(page);
  await typeIntoLine(page, 'KEEP A NEW');
  await expect(notice(page)).toContainText('“KEEP A NEW” is kept');
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await saveButton(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing was saved, because a text change was not applied' })).toBeVisible();
  expect(downloads).toBe(0);
  await notice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await savedText(page, testInfo)).toContain('KEEP A NEW');
});

test('a failed save stays with its tab until that PDF is saved', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await refuseNext(page);
  await typeIntoLine(page, 'KEEP A NEW');
  await expect(notice(page)).toBeVisible();
  await saveButton(page).click();
  const failure = page.locator('.toast-error').filter({ hasText: 'Nothing was saved' });
  await expect(failure).toContainText('refused.pdf');

  const ready = () => expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await uploadPdf(page, 'bookmarked.pdf');
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('bookmarked.pdf');
  await expect(failure).toBeHidden();
  await ready();
  const other = page.waitForEvent('download');
  await saveButton(page).click();
  await other;
  await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
  await expect(failure).toBeVisible();
  // The tab's notice is back before its editing session is ready for Try again.
  await ready();
  await notice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(failure).toBeVisible();
  expect(await savedText(page, testInfo)).toContain('KEEP A NEW');
  await expect(failure).toHaveCount(0);
});

test('Discard leaves the text as it was, and the file is saved without a complaint', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await refuseNext(page);
  await typeIntoLine(page, 'KEEP A NEW');
  await notice(page).getByRole('button', { name: 'Discard' }).click();
  const text = await savedText(page, testInfo);
  expect(text).toContain('KEEP A');
  expect(text).not.toContain('NEW');
  await expect(page.getByText('Download started.', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the kept text is in the line again when the line is opened', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await refuseNext(page);
  await typeIntoLine(page, 'KEEP A NEW');
  await expect(notice(page)).toBeVisible();
  const line = page.locator('.oo-pdf-textbox[data-source-text="KEEP A"]').first();
  await line.dblclick();
  await expect(line.locator('textarea')).toHaveValue('KEEP A NEW');
  await line.locator('textarea').press('Control+Enter');
  await expect(notice(page)).toHaveCount(0);
  expect(await savedText(page, testInfo)).toContain('KEEP A NEW');
});

test('the text of a new text box is kept too', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await selectPdfTool(page, 'Text');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const size = (await surface.boundingBox())!;
  await surface.click({ position: { x: size.width * 0.35, y: size.height * 0.5 } });
  await expect(page.locator('.oo-pdf-object.type-text textarea').last()).toBeFocused();
  await refuseNext(page);
  await page.keyboard.type('BOX TEXT');
  await page.keyboard.press('Control+Enter');
  await expect(notice(page)).toContainText('BOX TEXT');
  await notice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await savedText(page, testInfo)).toContain('BOX TEXT');
});

test('a shape whose change is refused is named by the next save, once', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await setSelectableType(page, 'Paths', true);
  const shape = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await shape.click();
  await refuseNext(page);
  await shape.press('Delete');
  await refused(page);
  await expect(shape).toBeVisible();
  const leftOut = page.getByRole('alert').filter({ hasText: 'Download started, but one change is not in it' });
  await savedText(page, testInfo);
  await expect(leftOut).toBeVisible();
  await openPdf(page, testInfo.outputPath('saved.pdf'));
  await expect(page.locator('.toast-error:visible')).toHaveCount(0);
  await page.locator('.oo-pdf-doc-menu-button').click();
  await page.locator('.oo-pdf-doc-select').filter({ hasText: 'refused.pdf' }).click();
  await expect(leftOut).toBeVisible();
  await expect(leftOut).toContainText('refused-edited.pdf');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach(node => node.remove()));
  await savedText(page, testInfo);
  await expect(page.getByText('Download started.', { exact: true })).toBeVisible();
  await expect(leftOut).toHaveCount(0);
});

// A line whose letters are all gone is deleted, not written as empty text: refused, it stays and the save says so.
test('a line emptied while the delete is refused stays, and the next save names it', async ({ page }, testInfo) => {
  await open(page, testInfo);
  await refuseNext(page);
  await typeIntoLine(page, '');
  await refused(page);
  await expect(page.locator('.oo-pdf-textbox[data-source-text="KEEP A"]').first()).toHaveAttribute('data-current-text', 'KEEP A');
  await expect(notice(page)).toHaveCount(0);
  expect(await savedText(page, testInfo)).toContain('KEEP A');
  await expect(page.getByRole('alert').filter({ hasText: 'Download started, but one change is not in it' })).toBeVisible();
});

test.describe('with the bar at the object, as shipped', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 720 } });
  test('the bar of the line leaves the message about it whole', async ({ page }, testInfo) => {
    // A small sheet: its first line lies where the message comes up.
    const doc = await PDFDocument.create();
    doc.addPage([595, 420]).drawText('KEEP A', { x: 60, y: 340, size: 16, font: await doc.embedFont(StandardFonts.Helvetica) });
    const fixture = testInfo.outputPath('refused-bar.pdf');
    writeFileSync(fixture, await doc.save({ useObjectStreams: false }));
    await installTransactionRejector(page);
    await gotoEditor(page);
    await openPdf(page, fixture);
    await selectPdfTool(page, 'Select');
    await refuseNext(page);
    await typeIntoLine(page, 'KEEP A NEW');
    await expect(notice(page)).toContainText('“KEEP A NEW” is kept');
    const bar = page.locator('.oo-pdf-mini-toolbar');
    await expect(bar).toBeVisible();
    const covered = async () => {
      const [a, b] = [await bar.boundingBox(), await notice(page).boundingBox()];
      return !a || !b || (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y);
    };
    await expect.poll(covered).toBe(false);
    await page.waitForTimeout(500);
    await page.screenshot({ path: testInfo.outputPath('meldung-und-leiste.png') });
    expect(await covered()).toBe(false);
  });
});
