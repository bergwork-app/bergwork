import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { openPdfTools, uploadPdf, addPdfTab, switchTab, clickAndDownload, clearToasts, extractPdfText, openLayers, selectAllObjects, clickDocTab, closeToolsDrawer, layerMenuItem } from './util';

test.describe('Batch tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T2-2 batch compress two docs yields a ZIP of 2 PDFs', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await addPdfTab(page, 'bookmarked.pdf');
    await switchTab(page, 'batch');
    await clearToasts(page);

    // Wait until batch doc list has both documents rendered.
    await expect.poll(async () => page.locator('#batch-doc-list input[type="checkbox"]').count()).toBeGreaterThanOrEqual(2);

    // Ensure both are selected
    const checkboxes = page.locator('#batch-doc-list input[type="checkbox"]');
    const count = await checkboxes.count();
    for (let i = 0; i < count; i++) {
      const cb = checkboxes.nth(i);
      if (!(await cb.isChecked())) await cb.check();
    }

    // Pick "strip metadata" which is the fastest deterministic operation to validate zipping.
    const opValues = await page.$$eval('#batch-op option', opts => opts.map(o => (o as HTMLOptionElement).value));
    const pick = opValues.find(v => /strip|meta/i.test(v)) ?? opValues[0];
    await page.selectOption('#batch-op', pick);

    const { bytes, name } = await clickAndDownload(page, () => page.click('#batch-run'), 'batch');
    expect(name.toLowerCase()).toMatch(/\.zip$/);
    const zip = await JSZip.loadAsync(bytes);
    const pdfs = Object.keys(zip.files).filter(f => f.toLowerCase().endsWith('.pdf'));
    expect(pdfs.length).toBeGreaterThanOrEqual(2);
  });

  test('batch materializes an inactive native-only edit without consuming its Undo history', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(page);
    await openLayers(page);
    const inspector = page.locator('.oo-pdf-inspector');
    const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
    if (await original.getAttribute('aria-selected') !== 'true') await original.click();
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
    const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'Hello World' }).first();
    await expect(row).toBeVisible();
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    const duplicate = await layerMenuItem(row.locator('xpath=..'), 'Duplicate');
    await expect(duplicate).toBeEnabled();
    const beforeDuplicate = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await duplicate.click();
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBe(beforeDuplicate + 1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

    await addPdfTab(page, 'bookmarked.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await switchTab(page, 'batch');
    await clearToasts(page);
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    const failurePromise = page.locator('.toast').first().waitFor({ state: 'visible', timeout: 30_000 })
      .then(async () => {
        throw new Error(`Inactive native batch failed: ${await page.locator('.toast').first().innerText()}`);
      });
    await page.click('#batch-run');
    const download = await Promise.race([downloadPromise, failurePromise]);
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('Inactive native batch download has no local path.');
    const bytes = readFileSync(downloadPath);
    const zip = await JSZip.loadAsync(bytes);
    const editedName = Object.keys(zip.files).find(name => /text-basic\.pdf$/iu.test(name));
    expect(editedName).toBeTruthy();
    const editedBytes = await zip.file(editedName!)!.async('uint8array');
    expect((await extractPdfText(editedBytes)).match(/Hello World/gu)).toHaveLength(2);

    // Close the Document tools drawer first: the open document menu paints below it.
    await closeToolsDrawer(page);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const recoveredRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBe(recoveredRevision + 1);
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      'batch-native-inactive-undone',
    );
    expect((await extractPdfText(undone.bytes)).match(/Hello World/gu)).toHaveLength(1);
  });
});
