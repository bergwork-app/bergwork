// interne Notiz plain-messages: messages a person understands, and none that lies over the question about the pages.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { clickDocTab, selectPdfTool, switchTab, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.setTimeout(120_000);

async function tagged(path: string, count: number) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= count; index += 1) pdf.addPage([400, 300]).drawText(`Page ${index}`, { x: 60, y: 240, size: 24, font });
  const root = pdf.context.register(pdf.context.obj({ Type: 'StructTreeRoot', ParentTree: { Nums: [] } }));
  (pdf.context.lookup(root) as any).set(PDFName.of('K'), pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Document', P: root, K: [] })));
  pdf.catalog.set(PDFName.of('StructTreeRoot'), root);
  pdf.catalog.set(PDFName.of('MarkInfo'), pdf.context.obj({ Marked: true }));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}
const question = (page: Page) => page.getByRole('status', { name: 'Page order needs a choice' });

async function askAboutPages(page: Page, info: { outputPath(name: string): string }) {
  await openEveryday(page, await tagged(info.outputPath('own.pdf'), 4), { viewport: { width: 1280, height: 900 } });
  await changePages(page, info);
}

/** Deletes a page of the open document of four and appends three: the question about the pages comes. */
async function changePages(page: Page, info: { outputPath(name: string): string }) {
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });
  await settle(page);
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(await tagged(info.outputPath('other.pdf'), 3));
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 60_000 });
  await expect(question(page)).toBeVisible({ timeout: 30_000 });
}

test('what just happened is said beside the question about the pages, not over it', async ({ page }, info) => {
  await askAboutPages(page, info);
  const toasts = page.locator('.toast-container .toast');
  await expect(toasts.first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('question-desktop.png') });
  const box = (await question(page).boundingBox())!;
  for (const toast of await toasts.all()) {
    const other = (await toast.boundingBox())!;
    expect(other.y >= box.y + box.height || other.y + other.height <= box.y || other.x >= box.x + box.width || other.x + other.width <= box.x).toBe(true);
  }
  for (const name of [/^Undo the page change$/u, /^Keep the pages/u]) await question(page).getByRole('button', { name }).click({ trial: true });
});

test('the question about the pages is the same after one in another document', async ({ page }, info) => {
  await askAboutPages(page, info);
  await uploadPdf(page, await tagged(info.outputPath('second.pdf'), 4));
  await expect(question(page)).toHaveCount(0);
  await settle(page);
  await changePages(page, info);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
  await expect(question(page)).toBeVisible({ timeout: 30_000 });
  for (const name of [/^Undo the page change$/u, /^Keep the pages/u]) await expect(question(page).getByRole('button', { name })).toBeVisible();
});

test('the notice of a deleted page goes when the deletion is undone with the keys', async ({ page }, info) => {
  await openEveryday(page, await tagged(info.outputPath('own.pdf'), 4), { viewport: { width: 1280, height: 900 } });
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  const notice = page.locator('.toast').filter({ hasText: 'Page 1 deleted.' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(4, { timeout: 30_000 });
  await expect(notice).toHaveCount(0, { timeout: 2500 });
});

test('on a phone the question leaves the Close button of the pages drawer free', async ({ page }, info) => {
  await askAboutPages(page, info);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.oo-pdf-shell')).toHaveClass(/is-phone-layout/);
  await page.waitForTimeout(800);
  if (!await page.locator('.oo-pdf-shell.has-drawer').count()) await switchTab(page, 'document');
  await page.screenshot({ path: info.outputPath('question-phone-drawer.png') });
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: /^Close/u }).first().click({ timeout: 5000 });
  await expect(page.locator('.oo-pdf-shell.has-drawer')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('question-phone.png') });
  await question(page).getByRole('button', { name: /^Undo the page change$/u }).click({ trial: true, timeout: 5000 });
});

test('a redaction on a scan does not say that nothing is redacted', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  pdf.addPage([400, 300]).drawImage(image, { x: 0, y: 0, width: 400, height: 300 });
  writeFileSync(info.outputPath('scan.pdf'), await pdf.save());
  await openEveryday(page, info.outputPath('scan.pdf'), { viewport: { width: 1280, height: 900 } });
  await selectPdfTool(page, 'Redact');
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.move(box.x + 80, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 220, box.y + 130, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-redaction-count')).toHaveText('Redacted on export', { timeout: 30_000 });
});

test('why the points of a tagged shape cannot be moved is said plainly, and goes with the document', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([400, 300]);
  sheet.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(
    '/P <</MCID 0>> BDC 0.2 0.4 0.8 rg 100 80 m 300 80 l 330 200 l 200 240 l 80 200 l h f EMC')));
  writeFileSync(info.outputPath('shape.pdf'), await pdf.save({ useObjectStreams: false }));
  const plain = await PDFDocument.create(); plain.addPage([400, 300]).drawRectangle({ x: 20, y: 20, width: 50, height: 50, color: rgb(1, 0, 0) });
  writeFileSync(info.outputPath('second.pdf'), await plain.save());
  await openEveryday(page, info.outputPath('shape.pdf'), { viewport: { width: 1280, height: 900 } });
  await settle(page);
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const toast = page.locator('.toast').filter({ hasText: /points can.t be moved/u });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.toast').filter({ hasText: /semantic|locked/iu })).toHaveCount(0);
  await uploadPdf(page, info.outputPath('second.pdf'));
  await expect(toast).toBeHidden({ timeout: 2000 });
});
