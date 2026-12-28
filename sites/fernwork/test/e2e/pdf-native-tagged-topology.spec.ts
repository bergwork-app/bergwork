import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import {
  availableCommand,
  clickAndDownload,
  openPdfJsNodeDocument,
  openPdfTools,
  privatePdf,
  selectAllObjects,
  switchTab,
  uploadPdf,
  validatePdfWithExternalReaders,
  validatePdfWithRequiredQpdf, MISSING_PRIVATE_PDF,
} from './util';

// A Word 2016 export with a structure tree (private fixture); the exports are checked with MuPDF too.
const TAGGED_REPORT = privatePdf('tagged-report');

test.beforeEach(() => {
  test.skip(!existsSync(TAGGED_REPORT), MISSING_PRIVATE_PDF);
  test.skip(!availableCommand('mutool', ['-v']), 'MuPDF mutool is not installed on this host.');
});

/**
 * Undo/Redo sit in the canvas strip, which an open Pages drawer's backdrop
 * covers; with the drawer open a user presses the shortcut instead.
 */
async function historyAction(page: Page, name: 'Undo' | 'Redo') {
  if (await page.locator('.oo-pdf-drawer.is-open').count()) {
    await page.locator('.oo-pdf-drawer').evaluate(node => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press(name === 'Undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z');
    return;
  }
  await page.getByRole('button', { name, exact: true }).click();
}

test('moving a tagged Word page remains live and preserves tagged export structure', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, TAGGED_REPORT);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );

  await switchTab(page, 'document');
  await page.locator('.oo-pdf-thumb').first().click();
  await page.getByRole('button', { name: 'Move down', exact: true }).click();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await expect(page.getByText('Prepare pages & continue editing', { exact: true })).toHaveCount(0);

  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  await selectAllObjects(page);
  const object = page.locator('.oo-pdf-textbox, .oo-pdf-native-object').first();
  await expect(object).toBeVisible({ timeout: 60_000 });
  await object.focus();
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.keyboard.press('ArrowRight');
  await expect.poll(
    () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 60_000, intervals: [500, 800] },
  ).toBe(revision + 1);

  const download = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'tagged-native-move',
  );
  const output = testInfo.outputPath('tagged-native-move.pdf');
  await download.download.saveAs(output);
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
  expect(validatePdfWithExternalReaders(output).length).toBeGreaterThan(0);
  const pdfinfo = spawnSync('pdfinfo', [output], { encoding: 'utf8' });
  expect(pdfinfo.status).toBe(0);
  expect(pdfinfo.stdout).toMatch(/^Tagged:\s+yes$/mu);
  for (let pageNumber = 1; pageNumber <= 8; pageNumber += 1) {
    const text = spawnSync('pdftotext', ['-f', String(pageNumber), '-l', String(pageNumber), output, '-'], {
      encoding: 'utf8',
    });
    expect(text.status, text.stderr).toBe(0);
  }
  const rendered = spawnSync('mutool', ['draw', '-F', 'txt', '-o', '/dev/null', output], {
    encoding: 'utf8',
  });
  expect(rendered.status, rendered.stderr).toBe(0);
  const document = await openPdfJsNodeDocument(new Uint8Array(readFileSync(output)));
  try {
    expect(document.numPages).toBe(8);
    for (let pageIndex = 0; pageIndex < document.numPages; pageIndex += 1) {
      await (await document.getPage(pageIndex + 1)).getTextContent();
    }
  } finally {
    await document.destroy();
  }
});

test('tagged delete stays live, preserves accessibility structure, and remains undoable', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, TAGGED_REPORT);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );

  await switchTab(page, 'document');
  await page.locator('.oo-pdf-thumb').first().click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(7, { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );
  await expect(page.getByRole('status', { name: 'Page order needs a choice' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);

  await historyAction(page, 'Undo');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(8, { timeout: 60_000 });
  await historyAction(page, 'Redo');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(7, { timeout: 60_000 });

  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  await selectAllObjects(page);
  const object = page.locator('.oo-pdf-textbox, .oo-pdf-native-object').first();
  await expect(object).toBeVisible({ timeout: 60_000 });
  await object.focus();
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.keyboard.press('ArrowRight');
  await expect.poll(
    () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 60_000, intervals: [500, 800] },
  ).toBe(revision + 1);

  const download = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'tagged-native-delete',
  );
  const output = testInfo.outputPath('tagged-native-delete.pdf');
  await download.download.saveAs(output);
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
  expect(validatePdfWithExternalReaders(output).length).toBeGreaterThan(0);
  const pdfinfo = spawnSync('pdfinfo', [output], { encoding: 'utf8' });
  expect(pdfinfo.status).toBe(0);
  expect(pdfinfo.stdout).toMatch(/^Pages:\s+7$/mu);
  expect(pdfinfo.stdout).toMatch(/^Tagged:\s+yes$/mu);
  const rendered = spawnSync('mutool', ['draw', '-F', 'txt', '-o', '/dev/null', output], {
    encoding: 'utf8',
  });
  expect(rendered.status, rendered.stderr).toBe(0);
});

test('form duplicate stays live and keeps independently fillable fields', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('form-topology.pdf');
  const source = await PDFDocument.create();
  const sourcePage = source.addPage([420, 300]);
  const font = await source.embedFont(StandardFonts.Helvetica);
  sourcePage.drawText('FORM TOPOLOGY EDIT TARGET', { x: 40, y: 235, size: 18, font });
  const field = source.getForm().createTextField('customer.name');
  field.setText('Fernwork');
  field.addToPage(sourcePage, { x: 40, y: 150, width: 220, height: 35, font });
  writeFileSync(fixture, await source.save({ useObjectStreams: false }));

  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );
  await expect(page.getByRole('status', { name: 'Page order needs a choice' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);

  await historyAction(page, 'Undo');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1, { timeout: 60_000 });
  await historyAction(page, 'Redo');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });

  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  await selectAllObjects(page);
  const object = page.locator('.oo-pdf-textbox[data-source-text*="FORM TOPOLOGY"], .oo-pdf-native-object').first();
  await expect(object).toBeVisible({ timeout: 60_000 });
  await object.focus();
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.keyboard.press('ArrowRight');
  await expect.poll(
    () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 60_000, intervals: [500, 800] },
  ).toBe(revision + 1);

  const download = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'form-native-duplicate',
  );
  const output = testInfo.outputPath('form-native-duplicate.pdf');
  await download.download.saveAs(output);
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
  const parsed = await PDFDocument.load(readFileSync(output));
  expect(parsed.getPageCount()).toBe(2);
  expect(parsed.catalog.get(PDFName.of('AcroForm'))).toBeDefined();
  const fieldNames = parsed.getForm().getFields().map(item => item.getName());
  expect(fieldNames).toHaveLength(2);
  expect(new Set(fieldNames).size).toBe(2);
  expect(fieldNames).toContain('customer.name');
});
