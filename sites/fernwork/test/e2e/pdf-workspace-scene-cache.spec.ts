import { expect, Page, test } from '@playwright/test';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, openLayers, selectAllObjects, saveWorkspaceFromSettings } from './util';

const REPLACEMENT = 'COMPACT WORKSPACE NATIVE EDIT';

async function resetWorkbench(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
}

async function nativeRevision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function durableDocument(page: Page, documentId: string) {
  return page.evaluate(async expectedId => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<any>((resolve, reject) => {
        const request = database.transaction('workspaces', 'readonly')
          .objectStore('workspaces').get('default');
        request.onsuccess = () => resolve(
          request.result?.docs?.find((doc: any) => doc.id === expectedId) || null,
        );
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  }, documentId);
}

test('compact workspace rebuilds source and native layer caches before editing resumes', async ({ page }) => {
  test.setTimeout(120_000);
  await resetWorkbench(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);

  const original = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(original).toBeVisible({ timeout: 30_000 });
  const sourceId = await original.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  const documentId = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));
  const beforeRevision = await nativeRevision(page);
  await original.dblclick();
  const editor = original.locator('textarea');
  await editor.fill(REPLACEMENT);
  await editor.press('Control+Enter');
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

  await expect.poll(async () => {
    const doc = await durableDocument(page, documentId);
    return doc && Number(doc.kernelUiRevision) === beforeRevision + 1 ? doc : null;
  }, { timeout: 30_000 }).not.toBeNull();
  const durable = await durableDocument(page, documentId);
  expect(durable.scene).toMatchObject({
    model: 'original-pdf-plus-patches',
    targetObjectModelAuthority: 'pdfium-wasm',
  });
  expect(Object.prototype.hasOwnProperty.call(durable.scene, 'pages')).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(durable.scene, 'pdfiumObjectIndex')).toBe(false);
  expect(durable.historyPast.length).toBeGreaterThan(0);
  expect(Object.keys(durable.textEdits)).toContain(sourceId);
  const durablePageIds = durable.pages.map((item: any) => item.id);
  const durableSourceIds = durable.sources.map((item: any) => item.id);

  await page.reload();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  expect(await nativeRevision(page)).toBe(beforeRevision + 1);
  await selectAllObjects(page);

  const recovered = page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`).first();
  await expect(recovered).toBeVisible({ timeout: 30_000 });
  await expect(recovered).toHaveAttribute('data-current-text', REPLACEMENT);

  await openLayers(page);
  const inspector = page.locator('.oo-pdf-inspector');
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  const sourceLayer = inspector.locator(`[data-layer-key="text:${sourceId}"]`);
  await expect(sourceLayer).toBeVisible({ timeout: 30_000 });
  await expect(sourceLayer).toContainText(REPLACEMENT);

  const project = await clickAndDownload(
    page,
    () => saveWorkspaceFromSettings(page),
    'compact-workspace-project',
  );
  const projectDoc = JSON.parse(project.bytes.toString('utf8')).docs?.[0];
  expect(projectDoc.pages.map((item: any) => item.id)).toEqual(durablePageIds);
  expect(projectDoc.sources.map((item: any) => item.id)).toEqual(durableSourceIds);
  expect(projectDoc.scene?.pages?.[durablePageIds[0]]).toBeTruthy();
  expect(projectDoc.scene?.pdfiumObjectIndex?.pages?.[durablePageIds[0]]).toBeTruthy();

  const edited = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'compact-workspace-edited',
  );
  expect(await extractPdfText(edited.bytes)).toContain(REPLACEMENT);
  expect(await extractPdfText(edited.bytes)).not.toContain('Hello World');

  const undoRevision = await nativeRevision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBe(undoRevision + 1);
  const undone = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'compact-workspace-undone',
  );
  expect(await extractPdfText(undone.bytes)).toContain('Hello World');
  expect(await extractPdfText(undone.bytes)).not.toContain(REPLACEMENT);
});
