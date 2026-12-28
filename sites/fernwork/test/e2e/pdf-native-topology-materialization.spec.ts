import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, openPdfJsNodeDocument, uploadPdf, validatePdfWithExternalReaders, validatePdfWithQpdfWasm, validatePdfWithRequiredQpdf, openLayers, selectAllObjects, selectDrawerTool, saveWorkspaceFromSettings, layerMenuItem } from './util';

const MARKER = 'NATIVE TOPOLOGY COPY';

test('native page move keeps the authoritative session open for the next edit', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const gate = { applies: 0 };
    (window as any).__topologyExportGate = gate;
    class GateWorker extends NativeWorker {
      postMessage(message: any, transfer?: any) {
        if (message?.type === 'applyTransaction') gate.applies += 1;
        super.postMessage(message, transfer || []);
      }
    }
    window.Worker = GateWorker;
  });
  const source = testInfo.outputPath('topology-lock-source.pdf');
  await createFixture(source);
  await resetAndOpen(page, source);
  const object = page.locator(`.oo-pdf-textbox[data-source-text="${MARKER}"]`);
  await object.focus();
  const initialRevision = await revision(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => revision(page)).toBe(initialRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const applies = await page.evaluate(() => (window as any).__topologyExportGate.applies);
  await openDocumentFunctions(page);
  await page.getByRole('button', { name: 'Move down', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(initialRevision + 2);
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-page-structure-busy', 'false');
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  expect(await page.evaluate(() => (window as any).__topologyExportGate.applies)).toBe(applies + 1);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  await selectAllObjects(page);
  await page.locator(`.oo-pdf-textbox[data-source-text="${MARKER}"]`).focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => revision(page)).toBe(initialRevision + 3);
  const output = await exportTo(page, testInfo.outputPath('topology-lock-reordered.pdf'));
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
  const document = await openPdfJsNodeDocument(new Uint8Array(readFileSync(output)));
  try {
    expect(document.numPages).toBe(2);
    const first = await (await document.getPage(1)).getTextContent();
    const second = await (await document.getPage(2)).getTextContent();
    expect(first.items.map((item: any) => item.str).join('')).toContain('REMOVE THIS PAGE');
    expect(second.items.map((item: any) => item.str).join(' ').replace(/\s+/gu, ' ').trim()).toBe(MARKER);
    const text = second.items.find((item: any) => String(item.str || '').startsWith('NATIVE')) as any;
    expect(text).toBeTruthy();
    expect(text.transform[4]).toBeCloseTo(60, 2);
    expect(text.transform[5]).toBeCloseTo(310, 2);
  } finally {
    await document.destroy();
  }
});

async function openDocumentFunctions(page: Page) {
  const drawer = page.locator('.oo-pdf-drawer');
  if (!(await drawer.getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true }).click();
  }
  await expect(drawer).toHaveClass(/is-open/);
  await selectDrawerTool(page, 'Pages');
}

async function createFixture(path: string) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Courier);
  const retained = document.addPage([420, 420]);
  retained.drawText(MARKER, {
    x: 58,
    y: 310,
    size: 22,
    font,
    color: rgb(0.08, 0.12, 0.18),
  });
  retained.drawRectangle({
    x: 58,
    y: 210,
    width: 180,
    height: 54,
    color: rgb(0.08, 0.32, 0.74),
  });
  const removed = document.addPage([420, 420]);
  removed.drawText('REMOVE THIS PAGE', { x: 58, y: 310, size: 18, font });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function openOriginalLayer(page: Page, label: string) {
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) await openLayers(page);
  const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
  if (await original.getAttribute('aria-selected') !== 'true') await original.click();
  await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill(label);
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: label }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  return row.locator('xpath=..');
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function exportTo(page: Page, destination: string) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(destination);
  return destination;
}

async function inspectPdf(path: string) {
  const bytes = new Uint8Array(readFileSync(path));
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const pages: string[] = [];
    const pageFontNames: string[][] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const content = await (await document.getPage(pageNumber)).getTextContent();
      pages.push(content.items.map((item: any) => item.str).join(''));
      pageFontNames.push([...new Set(content.items
        .filter((item: any) => String(item.str || '').trim())
        .map((item: any) => String(item.fontName || '')))] as string[]);
    }
    return { bytes, pageCount: document.numPages, pages, pageFontNames };
  } finally {
    await document.destroy();
  }
}

function fontDescriptors(path: string) {
  return execFileSync('pdffonts', ['-f', '1', '-l', '1', path], { encoding: 'utf8' })
    .trim()
    .split(/\r?\n/u)
    .slice(2)
    .filter(Boolean)
    .map(line => line.trim().split(/\s{2,}/u).slice(0, 6));
}

test('native duplicate and page deletion remain live and independently undoable', async ({ page, browser }, testInfo) => {
  test.setTimeout(270_000);
  const source = testInfo.outputPath('native-topology-source.pdf');
  await createFixture(source);
  await resetAndOpen(page, source);

  const textLayer = await openOriginalLayer(page, MARKER);
  const duplicate = await layerMenuItem(textLayer, 'Duplicate');
  await expect(duplicate).toBeEnabled();
  const beforeDuplicateRevision = await revision(page);
  await duplicate.click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeDuplicateRevision + 1);

  await openDocumentFunctions(page);
  await page.locator('.oo-pdf-thumb').nth(1).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();

  const deleted = await exportTo(page, testInfo.outputPath('native-topology-deleted.pdf'));
  const deletedPdf = await inspectPdf(deleted);
  expect(deletedPdf.pageCount).toBe(1);
  expect(deletedPdf.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(2);
  const deletedFonts = fontDescriptors(deleted);
  expect(deletedFonts).toHaveLength(2);
  expect(deletedFonts[1]).toEqual(deletedFonts[0]);
  expect(deletedFonts[0]).toEqual(fontDescriptors(source)[0]);
  expect(deletedPdf.pages.join(' ')).not.toContain('REMOVE THIS PAGE');
  expect((await validatePdfWithQpdfWasm(deletedPdf.bytes)).pageCount).toBe(1);
  expect(validatePdfWithRequiredQpdf(deleted)).toBe('qpdf');
  expect(validatePdfWithExternalReaders(deleted).length).toBeGreaterThan(0);

  // Both native transitions remain in the same journal and project checkpoint.
  const projectDownload = await clickAndDownload(
    page,
    () => saveWorkspaceFromSettings(page),
    'native-topology-project',
  );
  const project = JSON.parse(projectDownload.bytes.toString('utf8'));
  expect(project.docs?.[0]?.nativeState?.checkpoint?.revision).toBe(beforeDuplicateRevision + 2);
  expect(project.docs?.[0]?.nativeState?.entries).toHaveLength(2);

  const importedContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    acceptDownloads: true,
  });
  try {
    const imported = await importedContext.newPage();
    await openPdfTools(imported, 'document');
    await imported.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'native-topology-project.fwdoc',
      mimeType: 'application/vnd.fernwork.pdf-project+json',
      buffer: projectDownload.bytes,
    });
    await expect(imported.locator('.oo-pdf-sheet')).toHaveCount(1, { timeout: 30_000 });
    await expect(imported.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

    await imported.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(imported.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 30_000 });
    await expect(imported.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const importedTopologyUndo = await exportTo(
      imported,
      testInfo.outputPath('native-topology-project-delete-undone.pdf'),
    );
    expect((await inspectPdf(importedTopologyUndo)).pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(2);

    const importedRevision = await revision(imported);
    await imported.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => revision(imported), { timeout: 30_000 }).toBe(importedRevision + 1);
    const importedNativeUndo = await exportTo(
      imported,
      testInfo.outputPath('native-topology-project-duplicate-undone.pdf'),
    );
    expect((await inspectPdf(importedNativeUndo)).pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(1);
  } finally {
    await importedContext.close();
  }

  await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const topologyUndone = await exportTo(page, testInfo.outputPath('native-topology-delete-undone.pdf'));
  const topologyUndonePdf = await inspectPdf(topologyUndone);
  expect(topologyUndonePdf.pageCount).toBe(2);
  expect(topologyUndonePdf.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(2);
  expect(fontDescriptors(topologyUndone)).toEqual(deletedFonts);
  expect(topologyUndonePdf.pages[1]).toContain('REMOVE THIS PAGE');

  const beforeNativeUndoRevision = await revision(page);
  await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeNativeUndoRevision + 1);
  const duplicateUndone = await exportTo(page, testInfo.outputPath('native-topology-duplicate-undone.pdf'));
  const duplicateUndonePdf = await inspectPdf(duplicateUndone);
  expect(duplicateUndonePdf.pageCount).toBe(2);
  expect(duplicateUndonePdf.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(1);
  expect(duplicateUndonePdf.pages[1]).toContain('REMOVE THIS PAGE');

  const beforeNativeRedoRevision = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeNativeRedoRevision + 1);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const consolidated = await exportTo(page, testInfo.outputPath('native-topology-redone.pdf'));
  const consolidatedPdf = await inspectPdf(consolidated);
  expect(consolidatedPdf.pageCount).toBe(1);
  expect(consolidatedPdf.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(2);
  expect(fontDescriptors(consolidated)).toEqual(deletedFonts);
  expect(consolidatedPdf.pages.join(' ')).not.toContain('REMOVE THIS PAGE');
  expect((await validatePdfWithQpdfWasm(consolidatedPdf.bytes)).pageCount).toBe(1);
  expect(validatePdfWithRequiredQpdf(consolidated)).toBe('qpdf');
  expect(validatePdfWithExternalReaders(consolidated).length).toBeGreaterThan(0);
});

test('native clipboard pastes on the chosen page without changing its source and undoes atomically', async ({ page }, testInfo) => {
  const source = testInfo.outputPath('native-clipboard-scope-source.pdf');
  await createFixture(source);
  await resetAndOpen(page, source);
  await openOriginalLayer(page, MARKER);
  await page.keyboard.press('Control+c');

  await openDocumentFunctions(page);
  await page.locator('.oo-pdf-thumb').nth(1).click();
  const beforePasteRevision = await revision(page);
  await page.keyboard.press('Control+v');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforePasteRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);

  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  const exported = await exportTo(page, testInfo.outputPath('native-clipboard-scope-export.pdf'));
  const inspected = await inspectPdf(exported);
  expect(inspected.pageCount).toBe(2);
  expect(inspected.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(1);
  expect(inspected.pages[1]).toContain('REMOVE THIS PAGE');
  expect(inspected.pages[1].match(new RegExp(MARKER, 'gu'))).toHaveLength(1);
  const beforeUndo = await revision(page);
  await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeUndo + 1);
  const undone = await inspectPdf(await exportTo(page, testInfo.outputPath('native-clipboard-undo.pdf')));
  expect(undone.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(1);
  expect(undone.pages[1]).not.toContain(MARKER);
  expect(undone.pages[1]).toContain('REMOVE THIS PAGE');
});

test('restoring canonical page order keeps one live native journal lineage', async ({ page }, testInfo) => {
  const source = testInfo.outputPath('native-topology-journal-lineage-source.pdf');
  await createFixture(source);
  await resetAndOpen(page, source);

  const textLayer = await openOriginalLayer(page, MARKER);
  const duplicate = await layerMenuItem(textLayer, 'Duplicate');
  await expect(duplicate).toBeEnabled();
  const beforeDuplicateRevision = await revision(page);
  await duplicate.click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeDuplicateRevision + 1);

  await openDocumentFunctions(page);
  await page.getByRole('button', { name: 'Move down', exact: true }).click();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-page-structure-busy', 'false');
  // Move the same stable page ID back from its thumbnail selection. The page
  // nearest the viewport centre may legitimately remain the active page.
  await page.locator('.oo-pdf-thumb').nth(1).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();

  const exported = await exportTo(page, testInfo.outputPath('native-topology-journal-lineage-export.pdf'));
  const inspected = await inspectPdf(exported);
  expect(inspected.pageCount).toBe(2);
  expect(inspected.pages[0].match(new RegExp(MARKER, 'gu'))).toHaveLength(2);
  expect(inspected.pages[1]).toContain('REMOVE THIS PAGE');
  expect(validatePdfWithRequiredQpdf(exported)).toBe('qpdf');
});
