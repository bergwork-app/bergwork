import { test, expect } from '@playwright/test';
import { openPdfTools, uploadPdf, addPdfTab, switchTab, clickAndDownload, parsePdf, clearToasts, selectAllObjects } from './util';

test.describe('Document organization', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('unchanged export preserves page count', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'organize',
    );
    expect((await parsePdf(bytes)).getPageCount()).toBe(2);
  });

  test('delete active page drops it from export', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'organize');
    await page.getByRole('button', { name: 'Delete page' }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1);
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'organize-delete',
    );
    expect((await parsePdf(bytes)).getPageCount()).toBe(1);
  });

  test('duplicate keeps the session document structurally valid', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'organize');
    await page.getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'organize-duplicate',
    );
    const doc = await parsePdf(bytes);
    expect(doc.getPageCount()).toBe(3);
  });

  test('export range returns only the requested page', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'organize');
    await page.getByLabel('Range', { exact: true }).fill('2');
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Export range' }).click(),
      'organize-range',
    );
    expect((await parsePdf(bytes)).getPageCount()).toBe(1);
  });

  test('multi-tab opening keeps both PDF documents available', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await clearToasts(page);
    await addPdfTab(page, 'bookmarked.pdf');
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  });

  test('range export uses the committed native revision and leaves the live document intact', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').dblclick();
    await page.locator('.oo-pdf-textbox textarea').fill('RANGE COMMITTED TEXT');
    await page.locator('.oo-pdf-textbox textarea').press('ControlOrMeta+Enter');
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBeGreaterThan(0);
    await switchTab(page, 'organize');
    await page.getByLabel('Range', { exact: true }).fill('1');
    const selected = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Export range', exact: true }).click(), 'range-committed');
    expect((await parsePdf(selected.bytes)).getPageCount()).toBe(1);
    const { extractPdfText, validatePdfWithExternalReaders } = await import('./util');
    expect(await extractPdfText(selected.bytes)).toContain('RANGE COMMITTED TEXT');
    expect(await extractPdfText(selected.bytes)).not.toContain('Second page');
    expect(validatePdfWithExternalReaders(selected.path).length).toBeGreaterThan(0);
    const full = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'range-full-still-intact');
    expect((await parsePdf(full.bytes)).getPageCount()).toBe(2);
    expect(await extractPdfText(full.bytes)).toContain('Second page');
    expect(await extractPdfText(full.bytes)).toContain('RANGE COMMITTED TEXT');
  });
});
