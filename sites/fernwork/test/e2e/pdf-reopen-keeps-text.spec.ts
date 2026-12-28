// "Reopen PDF" after a change whose outcome PDFium did not tell: nothing typed is lost, and the original file never takes the
// place of the changes unasked (interne Notiz refused-change-missing-in-saved-file).
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { installTransactionRejector } from './transaction-rejector';
import { extractPdfText, openPdfTools, selectAllObjects, uploadPdf } from './util';

async function open(page: Page, testInfo: TestInfo, lines: string[]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText('FIRST PAGE', { x: 72, y: 690, size: 22, font });
  const second = doc.addPage([612, 792]);
  lines.forEach((text, i) => second.drawText(text, { x: 72, y: 690 - i * 90, size: 22, font }));
  const fixture = testInfo.outputPath('paused.pdf');
  writeFileSync(fixture, await doc.save({ useObjectStreams: false }));
  await installTransactionRejector(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await sessionOpen(page);
}
const sessionOpen = (page: Page) => expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
const box = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-source-text="${text}"]`);
async function type(page: Page, line: string, text: string) {
  await box(page, line).first().scrollIntoViewIfNeeded();
  await box(page, line).first().dblclick();
  await page.locator('.oo-pdf-textbox textarea').fill(text);
  await page.locator('.oo-pdf-textbox textarea').press('Control+Enter');
}
/** The next change ends without an answer the editor can trust: the PDF is paused. */
const breakNext = (page: Page, noSnapshot = false) => page.evaluate(noSnapshot => {
  const fault = (window as any).__pdfTransactionFault;
  Object.assign(fault, { code: 'pdfium-failure', message: 'Injected PDFium failure.', noSnapshot });
  fault.remaining += 1;
}, noSnapshot);
const paused = (page: Page) => page.locator('[data-pdf-paused-session="true"]');
const kept = (page: Page) => page.getByRole('alert', { name: 'Text not applied' });
const asksBeforeLeaving = (page: Page) => page.evaluate(() => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
});
async function savedText(page: Page, testInfo: TestInfo) {
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const file = testInfo.outputPath('saved.pdf');
  await (await download).saveAs(file);
  return extractPdfText(readFileSync(file));
}

test('the typed text comes back after Reopen PDF, in its line, and is written when the user confirms it', async ({ page }, testInfo) => {
  await open(page, testInfo, ['KEEP A', 'OTHER']);
  await type(page, 'OTHER', 'OTHER DONE');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(1);
  await breakNext(page);
  await type(page, 'KEEP A', 'KEEP A NEW');
  await expect(paused(page)).toContainText('“KEEP A NEW” is kept');
  await page.getByRole('button', { name: 'Reopen PDF' }).click();
  await expect(paused(page)).toHaveCount(0, { timeout: 30_000 });
  await sessionOpen(page);
  await expect(kept(page)).toContainText('“KEEP A NEW” is kept');
  expect(await asksBeforeLeaving(page), 'closing the page asks').toBe(true);
  await kept(page).getByRole('button', { name: 'Try again' }).click();
  const field = page.locator('.oo-pdf-textbox textarea');
  await expect(field).toHaveValue('KEEP A NEW');
  await field.press('Control+Enter');
  await expect(kept(page)).toHaveCount(0);
  const text = await savedText(page, testInfo);
  expect(text).toContain('KEEP A NEW');
  expect(text).toContain('OTHER DONE');
});

test('two lines with the same words: the text is shown and copied, never written into one of them', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, testInfo, ['SAME', 'SAME']);
  await breakNext(page);
  await type(page, 'SAME', 'SAME NEW');
  await page.getByRole('button', { name: 'Reopen PDF' }).click();
  await sessionOpen(page);
  await kept(page).getByRole('button', { name: 'Try again' }).click();
  await kept(page).getByRole('button', { name: 'Copy text' }).click();
  await expect(kept(page).getByRole('button', { name: 'Text copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('SAME NEW');
  await kept(page).getByRole('button', { name: 'Discard' }).click();
  expect(await savedText(page, testInfo)).not.toContain('NEW');
});

for (const recorded of [false, true]) test(`without a saved state the editor asks before it opens the original, changes ${recorded ? '' : 'not '}recorded: the paused PDF stays open`, async ({ page }, testInfo) => {
  await open(page, testInfo, ['KEEP A', 'OTHER']);
  await type(page, 'OTHER', 'OTHER DONE');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(1);
  if (!recorded) await page.evaluate(() => { // full storage: nothing recorded can be read back
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: any[]) { if (/journal/iu.test(this.name) || /journal/iu.test(this.transaction.db.name)) throw new Error('no storage'); return (get as any).apply(this, args); } as any;
  });
  await breakNext(page, true);
  await type(page, 'KEEP A', 'KEEP A NEW');
  await page.getByRole('button', { name: 'Reopen PDF' }).click();
  const ask = page.getByRole('dialog', { name: recorded ? 'Reload to get your changes back' : 'Your changes cannot be recovered' });
  await expect(ask.getByRole('button', { name: 'Copy text' })).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Reload', exact: true })).toHaveCount(recorded ? 1 : 0);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(paused(page)).toBeVisible();
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.revision), 'the paused PDF still holds the change').toBe(1);
  await page.getByRole('button', { name: 'Reopen PDF' }).click();
  await ask.getByRole('button', { name: 'Open original too' }).click();
  await expect(paused(page)).toHaveCount(0, { timeout: 30_000 });
  await sessionOpen(page);
  await expect(kept(page)).toContainText('“KEEP A NEW” is kept');
  await page.getByRole('button', { name: /^Open documents:/u }).click();
  await expect(page.locator('.oo-pdf-unsaved').first()).toBeVisible();
  await expect(page.getByText('paused.pdf', { exact: true })).not.toHaveCount(1);
});

test('Reload page brings the recorded changes back', async ({ page }, testInfo) => {
  await open(page, testInfo, ['KEEP A', 'OTHER']);
  await type(page, 'OTHER', 'OTHER DONE');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(1);
  await breakNext(page, true);
  await type(page, 'KEEP A', 'KEEP A NEW');
  await page.getByRole('button', { name: 'Reopen PDF' }).click();
  page.on('dialog', dialog => void dialog.accept()); // the browser asks because of the kept text
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Reload', exact: true }).click()]);
  await sessionOpen(page);
  await expect(paused(page)).toHaveCount(0);
  expect(await savedText(page, testInfo)).toContain('OTHER DONE');
});

test('the reopened PDF counts as unsaved and keeps the values of its form fields', async ({ page }, testInfo) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([612, 792]);
  sheet.drawText('KEEP A', { x: 72, y: 690, size: 22, font: await doc.embedFont(StandardFonts.Helvetica) });
  doc.getForm().createTextField('fullName').addToPage(sheet, { x: 72, y: 600, width: 220, height: 22 });
  const fixture = testInfo.outputPath('form.pdf');
  writeFileSync(fixture, await doc.save());
  await installTransactionRejector(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await sessionOpen(page);
  // PDFium does not take this field: its value stands in the editor only, the save writes it.
  await page.evaluate(() => { const fault = (window as any).__pdfTransactionFault; fault.code = 'unsupported-operation'; fault.remaining += 1; });
  const field = page.locator('.oo-pdf-form-layer input[data-field-name="fullName"]');
  await field.fill('Grace Hopper');
  await field.press('Tab');
  await expect.poll(() => page.evaluate(() => (window as any).__pdfTransactionFault.rejected)).toBe(1);
  await selectAllObjects(page);
  await breakNext(page);
  await type(page, 'KEEP A', 'KEEP A NEW');
  await page.getByRole('button', { name: 'Reopen PDF' }).click();
  await expect(paused(page)).toHaveCount(0, { timeout: 30_000 });
  await sessionOpen(page);
  await kept(page).getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.oo-pdf-doc-menu-unsaved')).toBeVisible();
  await expect(field).toHaveValue('Grace Hopper');
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const file = testInfo.outputPath('saved.pdf');
  await (await download).saveAs(file);
  expect((await PDFDocument.load(readFileSync(file))).getForm().getTextField('fullName').getText()).toBe('Grace Hopper');
});
