import { expect, Page, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { copyFileSync, writeFileSync } from 'node:fs';
import { clickAndDownload, extractPdfText, fixturePath, openPdfJsNodeDocument, openPdfTools, uploadPdf, selectAllObjects, clickInDocumentMenu } from './util';

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}
async function ready(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}
async function contents(page: Page, name: string) {
  const output = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  return extractPdfText(output.bytes);
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await ready(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').focus();
});
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  console.log('CLIPBOARD_FAILURE', await page.evaluate(() => ({
    session: (window as any).__fernworkPdfSession,
    error: (window as any).__fernworkLastLivePdfError,
    focused: document.activeElement?.outerHTML.slice(0, 300),
    transaction: (window as any).__fernworkLastLivePdfTransaction,
  })));
});

test('cut retains an immutable native copy after source deletion and paste has one undo', async ({ page }) => {
  const before = await revision(page);
  await page.keyboard.press('ControlOrMeta+x');
  await expect.poll(() => revision(page)).toBe(before + 1);
  await ready(page);
  await expect(page.locator('.oo-pdf-textbox[data-source-text="Hello World"]')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 2);
  await ready(page);
  expect((await contents(page, 'cut-pasted')).match(/Hello World/gu)).toHaveLength(1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 3);
  expect(await contents(page, 'cut-paste-undone')).not.toContain('Hello World');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 4);
  expect((await contents(page, 'cut-undone')).match(/Hello World/gu)).toHaveLength(1);
});

test('copy and duplicate a multi-selection as one transaction without changing font size', async ({ page }) => {
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  const before = await revision(page);
  await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await ready(page);
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'duplicated-three');
  const text = await extractPdfText(download.bytes);
  for (const phrase of ['Hello World', 'This is page one', 'magic word FINDME']) {
    expect(text.split(phrase).length - 1).toBe(2);
  }
  const pdf = await openPdfJsNodeDocument(new Uint8Array(download.bytes));
  try {
    const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((item: any) => item.str === 'Hello World') as any[];
    expect(items).toHaveLength(2);
    for (const item of items) expect(Math.hypot(item.transform[0], item.transform[1])).toBeCloseTo(24, 3);
  } finally { await pdf.destroy(); }
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 2);
  expect((await contents(page, 'multi-duplicate-undone')).match(/Hello World/gu)).toHaveLength(1);
});

test('a copied line pastes into a byte-identical second document and Undo leaves its original', async ({ page }, info) => {
  await page.keyboard.press('ControlOrMeta+c');
  await ready(page);
  const path = info.outputPath('second.pdf');
  copyFileSync(fixturePath('text-basic.pdf'), path);
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  await ready(page);
  const before = await revision(page);
  await page.locator('.oo-pdf-page-surface').first().focus();
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => revision(page), { timeout: 10_000 }).toBe(before + 1);
  await ready(page);
  expect((await contents(page, 'second-pasted')).match(/Hello World/gu)).toHaveLength(2);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 2);
  expect((await contents(page, 'second-undone')).match(/Hello World/gu)).toHaveLength(1);
});

test('a captured original PDF object pastes into another document with its searchable font', async ({ page }, testInfo) => {
  await page.keyboard.press('ControlOrMeta+c');
  await ready(page);
  const destination = await PDFDocument.create();
  const font = await destination.embedFont(StandardFonts.Courier);
  destination.addPage([420, 420]).drawText('DESTINATION', { x: 50, y: 350, size: 20, font });
  const path = testInfo.outputPath('clipboard-destination.pdf');
  writeFileSync(path, await destination.save());
  await uploadPdf(page, path);
  await ready(page);
  await clickInDocumentMenu(page.getByRole('button', { name: 'Close text-basic.pdf', exact: true }));
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
  await ready(page);
  const before = await revision(page);
  await page.locator('.oo-pdf-page-surface').first().focus();
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await ready(page);
  const text = await contents(page, 'cross-document-paste');
  expect(text).toContain('DESTINATION');
  expect(text.match(/Hello World/gu)).toHaveLength(1);
  expect(text).not.toContain('This is page one');
  await selectAllObjects(page);
  const pasted = page.locator('.oo-pdf-textbox[data-current-text="Hello World"]');
  await expect(pasted).toBeVisible();
  const pastedBox = await pasted.boundingBox();
  const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
  expect(pastedBox!.x).toBeGreaterThanOrEqual(sheet!.x - 1);
  expect(pastedBox!.y).toBeGreaterThanOrEqual(sheet!.y - 1);
  expect(pastedBox!.x + pastedBox!.width).toBeLessThanOrEqual(sheet!.x + sheet!.width + 1);
  expect(pastedBox!.y + pastedBox!.height).toBeLessThanOrEqual(sheet!.y + sheet!.height + 1);
  const editBefore = await revision(page);
  await pasted.dblclick();
  await pasted.locator('textarea').fill('PASTED FOLLOWUP');
  await pasted.locator('textarea').press('Tab');
  await expect.poll(() => revision(page)).toBeGreaterThan(editBefore);
  await ready(page);
  const edited = await contents(page, 'closed-source-paste-followup');
  expect(edited).toContain('PASTED FOLLOWUP');
  expect(edited).not.toContain('Hello World');
});

test('system copy exposes plain text and external paste never pastes a stale internal object', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.keyboard.press('ControlOrMeta+c');
  await ready(page);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Hello World');
  await page.evaluate(() => navigator.clipboard.writeText('EXTERNAL TEXT\nSECOND PARAGRAPH'));
  const before = await revision(page);
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => revision(page)).toBe(before + 1);
  await ready(page);
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'external-text-paste');
  const exported = await extractPdfText(download.bytes);
  expect(exported.match(/Hello World/gu)).toHaveLength(1);
  // New text starts as native page content, so ASCII -> Unicode keeps the
  // same editable identity; imported FreeText annotations remain annotations.
  expect(exported).toContain('EXTERNAL TEXT');
  expect(exported).toContain('SECOND PARAGRAPH');
  const pdf = await openPdfJsNodeDocument(new Uint8Array(download.bytes));
  try {
    const items = (await (await pdf.getPage(1)).getTextContent()).items as any[];
    const pasted = items.filter(item => ['EXTERNAL TEXT', 'SECOND PARAGRAPH'].includes(item.str));
    expect(pasted).toHaveLength(2);
    for (const item of pasted) expect(Math.hypot(item.transform[0], item.transform[1])).toBeCloseTo(18, 2);
    expect(Math.abs(pasted[0].transform[5] - pasted[1].transform[5])).toBeGreaterThan(18);
  } finally { await pdf.destroy(); }
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 2);
  const undone = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'external-paste-undo');
  const undoPdf = await openPdfJsNodeDocument(new Uint8Array(undone.bytes));
  try {
    expect((await (await undoPdf.getPage(1)).getTextContent()).items.map((item: any) => item.str).join(' ')).not.toContain('EXTERNAL TEXT');
  } finally { await undoPdf.destroy(); }
});

test('clipboard text pasted into a focused editor remains a character edit', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('CHARACTER PASTE'));
  const original = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await original.dblclick();
  const input = original.locator('textarea');
  await input.press('ControlOrMeta+a');
  await input.press('ControlOrMeta+v');
  await expect(input).toHaveValue('CHARACTER PASTE');
  await expect(page.locator('.oo-pdf-annotation-text')).toHaveCount(0);
});
