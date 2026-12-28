import { test, expect } from '@playwright/test';
import { PDFDict, PDFName } from 'pdf-lib';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, clearToasts, extractPdfText, validatePdfWithExternalReaders, selectPdfTool } from './util';

test.describe('Edit tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T1-4 add searchable native text and download without a placeholder annotation', async ({ page }) => {
    await openPdfTools(page, 'edit');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'edit');
    await clearToasts(page);
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true }).click();
    await expect(page.locator('.oo-pdf-drawer')).not.toHaveClass(/is-open/);

    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await selectPdfTool(page, 'Text');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 3);
    const editor = page.locator('.oo-pdf-object textarea').first();
    await expect(editor).toBeVisible();
    await editor.fill('E2E-STAMP');
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(baseRevision);

    const { bytes, path } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'edit-text',
    );
    const doc = await parsePdf(bytes);
    expect(doc.getPageCount()).toBe(2);
    const annots = doc.getPage(0).node.Annots();
    const freeText = (annots?.asArray() || [])
      .map(ref => doc.context.lookup(ref, PDFDict))
      .find(annot => annot.get(PDFName.of('Subtype')) === PDFName.of('FreeText'));
    // New text is editable page content from its first committed transaction,
    // not a FreeText placeholder with a separate annotation/native identity.
    expect(freeText).toBeUndefined();
    const text = await extractPdfText(bytes);
    expect(text.match(/E2E-STAMP/g)).toHaveLength(1);
    expect(text).toContain('Hello World');
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });
});
