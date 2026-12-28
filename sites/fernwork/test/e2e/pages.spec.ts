import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, clearToasts, extractPdfText, openPdfJsNodeDocument, validatePdfWithExternalReaders, selectAllObjects, closeToolsDrawer } from './util';

test.describe('Page utilities', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('find reports both FINDME matches', async ({ page }) => {
    await openPdfTools(page, 'find');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'find');
    await clearToasts(page);
    await page.getByRole('searchbox', { name: 'Find in PDF' }).fill('FINDME');
    await expect(page.locator('.oo-pdf-search-count')).toContainText(
      /\/2/,
      { timeout: 15_000 },
    );
  });

  test('find reports zero hits explicitly', async ({ page }) => {
    await openPdfTools(page, 'find');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'find');
    await page.getByRole('searchbox', { name: 'Find in PDF' }).fill('ZZZ-NOSUCH-TOKEN-xyzzy');
    await expect(page.locator('.oo-pdf-search-count')).toHaveText(
      'No matches',
      { timeout: 15_000 },
    );
  });

  test('find searches the committed revision instead of stale source bytes', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    const target = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
    await expect(target).toBeVisible();
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('CURRENT-REVISION-TEXT');
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await switchTab(page, 'find');
    const search = page.getByRole('searchbox', { name: 'Find in PDF' });
    await search.fill('CURRENT-REVISION-TEXT');
    await expect(page.locator('.oo-pdf-search-count')).toContainText('/1', { timeout: 30_000 });
    await search.fill('Hello World');
    await expect(page.locator('.oo-pdf-search-count')).toHaveText('No matches', { timeout: 30_000 });
  });

  test('bookmarks render nested outline entries', async ({ page }) => {
    await openPdfTools(page, 'outline');
    await uploadPdf(page, 'bookmarked.pdf');
    await switchTab(page, 'outline');
    const list = page.locator('.oo-pdf-outline-list');
    await expect(list).toContainText('Chapter 1', { timeout: 15_000 });
    await expect(list).toContainText('Chapter 2');
    await expect(list).toContainText('Section A');
  });

  test('text watermark is committed and exported on every page', async ({ page }) => {
    await openPdfTools(page, 'watermark');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'watermark');
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill('DRAFT-E2E');
    await page.getByRole('button', { name: 'Add watermark' }).click();
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'pages-watermark',
    );
    expect((await parsePdf(bytes)).getPageCount()).toBe(2);
    expect((await extractPdfText(bytes)).match(/DRAFT-E2E/g)).toHaveLength(2);
  });

  test('page numbering exports the visible page number on each page', async ({ page }) => {
    await openPdfTools(page, 'pageNumbers');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'pageNumbers');
    await page.getByRole('button', { name: 'Add page numbers' }).click();
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'pages-numbering',
    );
    const text = await extractPdfText(bytes);
    expect(text).toMatch(/FINDME for search tests\.\s+1/);
    expect(text).toMatch(/Another FINDME here\.\s+2/);
  });

  for (const utility of ['pageNumbers', 'watermark'] as const) {
    test(`${utility} composes with a native edit as one undoable transaction`, async ({ page }) => {
      await openPdfTools(page, 'document');
      await uploadPdf(page, 'text-basic.pdf');
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      await selectAllObjects(page);
      await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').dblclick();
      const editor = page.locator('.oo-pdf-textbox textarea');
      await editor.fill('UTILITY NATIVE EDIT');
      await editor.press('ControlOrMeta+Enter');
      const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
      await expect.poll(revision).toBeGreaterThan(0);
      await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
      await switchTab(page, utility);
      if (utility === 'watermark') await page.locator('input[placeholder="Draft"]').fill('ATOMIC WATERMARK');
      const before = await revision();
      await page.getByRole('button', { name: utility === 'watermark' ? 'Add watermark' : 'Add page numbers', exact: true }).click();
      await expect.poll(revision).toBe(before + 1);
      const exported = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `atomic-${utility}`);
      const text = await extractPdfText(exported.bytes);
      expect(text).toContain('UTILITY NATIVE EDIT');
      if (utility === 'watermark') {
        // A long watermark wraps; extraction may contain a blank EOL item.
        // Verify every word while allowing PDF.js's visual-line whitespace.
        expect(text.match(/ATOMIC\s+WATERMARK/g)).toHaveLength(2);
        expect(execFileSync('pdffonts', [exported.path], { encoding: 'utf8' })).toContain('Helvetica-Bold');
      }
      else {
        expect(text).toMatch(/FINDME for search tests\.\s+1/);
        expect(text).toMatch(/Another FINDME here\.\s+2/);
      }
      await closeToolsDrawer(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(revision).toBe(before + 2);
      const undone = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `atomic-${utility}-undo`);
      const undoneText = await extractPdfText(undone.bytes);
      expect(undoneText).toContain('UTILITY NATIVE EDIT');
      expect(undoneText).not.toMatch(/ATOMIC\s+WATERMARK/);
      expect(undoneText).not.toMatch(/FINDME for search tests\.\s+1/);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await expect.poll(revision).toBe(before + 3);
      const redone = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `atomic-${utility}-redo`);
      expect(await extractPdfText(redone.bytes)).toBe(text);
      if (utility === 'pageNumbers') {
        // Reapplying numbering replaces its existing generated objects; it
        // must not accumulate another number on every page.
        await switchTab(page, 'pageNumbers');
        await page.getByRole('button', { name: 'Add page numbers', exact: true }).click();
        await expect.poll(revision).toBe(before + 4);
        const repeated = await clickAndDownload(page,
          () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'atomic-numbering-repeated');
        expect(await extractPdfText(repeated.bytes)).toBe(text);
        await closeToolsDrawer(page);
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect.poll(revision).toBe(before + 5);
        const replacementUndone = await clickAndDownload(page,
          () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'atomic-numbering-replacement-undo');
        expect(await extractPdfText(replacementUndone.bytes)).toBe(text);
      }
    });
  }

  test('rejected page numbering leaves neither partial content nor a success message', async ({ page }) => {
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      (window as any).__rejectUtilityBatch = false;
      Worker.prototype.postMessage = function(message: any, transfer: any = []) {
        const commands = message?.type === 'applyTransaction' ? message.payload?.commands : null;
        // Numbering commits every page in one document snapshot transaction.
        if ((window as any).__rejectUtilityBatch && Array.isArray(commands) && commands[0]?.type === 'document.restore-snapshot') {
          (window as any).__rejectUtilityBatch = false;
          const rejected = structuredClone(message);
          rejected.payload.commands[0].payload.resourceHash = '0'.repeat(64);
          post.call(this, rejected);
          return;
        }
        post.call(this, message, transfer);
      };
    });
    await openPdfTools(page, 'pageNumbers');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await switchTab(page, 'pageNumbers');
    const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.evaluate(() => { (window as any).__rejectUtilityBatch = true; });
    await page.getByRole('button', { name: 'Add page numbers', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__rejectUtilityBatch)).toBe(false);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(before);
    await expect(page.locator('.toast').filter({ hasText: /completed|Page numbers added/ })).toHaveCount(0);
    await expect(page.locator('.oo-pdf-operation-notice[role="alert"]')).toContainText('Add page numbers failed');
    const output = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'rejected-numbering');
    const text = await extractPdfText(output.bytes);
    expect(text).toContain('Hello World');
    expect(text).not.toMatch(/FINDME for search tests\.\s+1/);
    expect(text).not.toMatch(/Another FINDME here\.\s+2/);
    // A failed batch cannot consume Undo or leave a stale generated layer.
    await expect(page.locator('.oo-pdf-object')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  });

  test('image watermark persists on every edited page and has one exact Undo step', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').dblclick();
    await page.locator('.oo-pdf-textbox textarea').fill('IMAGE WATERMARK BASELINE');
    await page.locator('.oo-pdf-textbox textarea').press('ControlOrMeta+Enter');
    const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await expect.poll(revision).toBeGreaterThan(0);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    await switchTab(page, 'watermark');
    await page.locator('.oo-pdf-drawer').getByRole('radio', { name: 'Image', exact: true }).check();
    const imageData = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 80; canvas.height = 40;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#104acf'; context.fillRect(0, 0, 40, 40);
      context.fillStyle = '#ce3012'; context.fillRect(40, 0, 40, 40);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose image', exact: true }).click();
    await (await chooser).setFiles({ name: 'two-color-watermark.png', mimeType: 'image/png', buffer: Buffer.from(imageData, 'base64') });
    await expect(page.locator('.oo-pdf-drawer-panel')).toContainText('two-color-watermark.png');
    const before = await revision();
    await page.getByRole('button', { name: 'Add watermark', exact: true }).click();
    await expect.poll(revision).toBe(before + 1);
    const imageCounts = async (bytes: Uint8Array) => {
      const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const pdf = await openPdfJsNodeDocument(bytes);
      try {
        const counts: number[] = [];
        for (let index = 1; index <= pdf.numPages; index += 1) {
          const ops = await (await pdf.getPage(index)).getOperatorList();
          counts.push(ops.fnArray.filter((op: number) => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject).length);
        }
        return counts;
      } finally { await pdf.destroy(); }
    };
    const output = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'image-watermark-native');
    validatePdfWithExternalReaders(output.path);
    expect(await extractPdfText(output.bytes)).toContain('IMAGE WATERMARK BASELINE');
    expect(await imageCounts(output.bytes)).toEqual([1, 1]);
    await closeToolsDrawer(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(revision).toBe(before + 2);
    const undone = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'image-watermark-undone');
    expect(await imageCounts(undone.bytes)).toEqual([0, 0]);
    expect(await extractPdfText(undone.bytes)).toContain('IMAGE WATERMARK BASELINE');
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(revision).toBe(before + 3);
    const redone = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'image-watermark-redone');
    expect(await imageCounts(redone.bytes)).toEqual([1, 1]);
    expect(await extractPdfText(redone.bytes)).toBe(await extractPdfText(output.bytes));
  });
});
