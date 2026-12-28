import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfJsNodeDocument, openPdfTools, uploadPdf, validatePdfWithRequiredQpdf, setSelectableType, clickInDocumentMenu, selectAllObjects, saveWorkspaceFromSettings, layerMenuItem } from './util';

async function createFixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([420, 420]);
  const font = await document.embedFont(StandardFonts.Courier);
  sheet.drawText('PORTABLE NATIVE COPY', {
    x: 60,
    y: 310,
    size: 22,
    font,
    color: rgb(0.08, 0.12, 0.18),
  });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function textCopies(path: string) {
  const document = await openPdfJsNodeDocument(readFileSync(path));
  try {
    const content = await (await document.getPage(1)).getTextContent();
    return content.items.filter((item: any) => item.str === 'PORTABLE NATIVE COPY');
  } finally {
    await document.destroy();
  }
}

async function openNativeDocument(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await setSelectableType(page, 'Paths', true);
}

async function duplicateText(page: Page) {
  const layersButton = page.getByRole('button', { name: 'Properties', exact: true });
  if (!await page.locator('.oo-pdf-inspector').isVisible()) await layersButton.click();
  const inspector = page.locator('.oo-pdf-inspector');
  const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
  if (await original.getAttribute('aria-selected') !== 'true') await original.click();
  await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('PORTABLE NATIVE COPY');
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'PORTABLE NATIVE COPY' }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  const duplicate = await layerMenuItem(row.locator('xpath=..'), 'Duplicate');
  await expect(duplicate).toBeEnabled();
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await duplicate.click();
  await expect.poll(
    () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 30_000 },
  ).toBe(revision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function exportPdf(page: Page, prefix: string) {
  return clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    prefix,
  );
}

test('native-only duplicate survives project close cleanup and fresh-context import with exact Undo', async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('portable-native-source.pdf');
  await createFixture(fixture);
  await openNativeDocument(page, fixture);
  await duplicateText(page);
  const sourceDocumentId = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));

  const projectDownload = await clickAndDownload(
    page,
    () => saveWorkspaceFromSettings(page),
    'native-duplicate-project',
  );
  const project = JSON.parse(projectDownload.bytes.toString('utf8'));
  const packaged = project.docs?.[0]?.nativeState;
  expect(project.version).toBe(3); // PDF_PROJECT_FILE_VERSION since 2026-11-20 (project-version.js)
  expect(packaged?.format).toBe('fernwork-pdf-native-state');
  expect(packaged?.checkpoint?.revision).toBe(1);
  expect(packaged?.entries).toHaveLength(1);
  expect(packaged?.resources).toHaveLength(1);
  expect(packaged.resources[0].bytesBase64.length).toBeGreaterThan(100);

  await clickInDocumentMenu(page.getByRole('button', { name: /^Close portable-native-source\.pdf$/ }));
  const closeDialog = page.getByRole('dialog');
  await closeDialog.getByRole('button', { name: 'File saved — close', exact: true }).click();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async key => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = database.transaction('sessions').objectStore('sessions').get(key);
        request.onsuccess = () => resolve(Boolean(request.result));
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  }, sourceDocumentId)).toBe(false);

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    acceptDownloads: true,
  });
  try {
    const reopened = await context.newPage();
    await openPdfTools(reopened, 'document');
    await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'portable-native-copy.fwdoc',
      mimeType: 'application/vnd.fernwork.pdf-project+json',
      buffer: projectDownload.bytes,
    });
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await expect(reopened.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toHaveCount(0);
    const importedDocumentId = await reopened.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));
    expect(importedDocumentId).not.toBe(sourceDocumentId);

    const duplicated = await exportPdf(reopened, 'native-project-duplicated');
    validatePdfWithRequiredQpdf(duplicated.path);
    expect(await textCopies(duplicated.path)).toHaveLength(2);

    const revision = await reopened.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await reopened.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(
      () => reopened.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBe(revision + 1);
    await expect(reopened.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
    const undone = await exportPdf(reopened, 'native-project-duplicate-undone');
    validatePdfWithRequiredQpdf(undone.path);
    expect(await textCopies(undone.path)).toHaveLength(1);
  } finally {
    await context.close();
  }
});

test('an untouched native PDF packages its revision-zero checkpoint for a fresh-context project import', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('portable-untouched-source.pdf');
  await createFixture(fixture);
  await openNativeDocument(page, fixture);

  const projectDownload = await clickAndDownload(
    page,
    () => saveWorkspaceFromSettings(page),
    'native-untouched-project',
  );
  const project = JSON.parse(projectDownload.bytes.toString('utf8'));
  const packaged = project.docs?.[0]?.nativeState;
  expect(project.version).toBe(3); // PDF_PROJECT_FILE_VERSION since 2026-11-20 (project-version.js)
  expect(packaged?.format).toBe('fernwork-pdf-native-state');
  expect(packaged?.checkpoint?.revision).toBe(0);
  expect(packaged?.checkpoint?.bytesBase64?.length).toBeGreaterThan(100);
  expect(packaged?.entries).toHaveLength(0);

  await clickInDocumentMenu(page.getByRole('button', { name: /^Close portable-untouched-source\.pdf$/ }));
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    acceptDownloads: true,
  });
  try {
    const reopened = await context.newPage();
    await openPdfTools(reopened, 'document');
    await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'portable-untouched-copy.fwdoc',
      mimeType: 'application/vnd.fernwork.pdf-project+json',
      buffer: projectDownload.bytes,
    });
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await expect(reopened.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toHaveCount(0);
    await expect(reopened.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

    const exported = await exportPdf(reopened, 'native-project-untouched');
    validatePdfWithRequiredQpdf(exported.path);
    expect(await textCopies(exported.path)).toHaveLength(1);
    expect(exported.bytes.equals(readFileSync(fixture))).toBe(true);
  } finally {
    await context.close();
  }
});
