import { expect, Page, test } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, selectAllObjects, selectPdfTool } from './util';

async function createFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.drawText('ATOMIC DELETE TEXT', {
    x: 72,
    y: 680,
    size: 24,
    color: rgb(0.08, 0.12, 0.22),
  });
  const image = await document.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  page.drawImage(image, { x: 300, y: 540, width: 120, height: 90 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, fixture: string) {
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
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForOneRevision(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => String((window as any).__fernworkLastLivePdfError || ''))).toBe('');
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    name,
  );
}

function firstPageRaster(path: string) {
  const directory = mkdtempSync(join(tmpdir(), 'fernwork-atomic-delete-'));
  const prefix = join(directory, 'page');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return readFileSync(`${prefix}.png`);
}

test('mixed native text, image and rectangle delete as one undoable transaction', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const fixture = testInfo.outputPath('atomic-delete-source.pdf');
  await createFixture(fixture);
  await resetAndOpen(page, fixture);

  const surface = page.locator('.oo-pdf-page-surface').first();
  const surfaceBox = await surface.boundingBox();
  expect(surfaceBox).toBeTruthy();
  let before = await revision(page);
  await selectPdfTool(page, 'Rect');
  await page.mouse.move(surfaceBox!.x + 185, surfaceBox!.y + 310);
  await page.mouse.down();
  await page.mouse.move(surfaceBox!.x + 280, surfaceBox!.y + 375, { steps: 6 });
  await page.mouse.up();
  await waitForOneRevision(page, before);

  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="ATOMIC DELETE TEXT"]').first();
  const image = page.locator('.oo-pdf-imagebox').first();
  const rectangle = page.locator('.oo-pdf-object.type-rect').first();
  await expect(text).toBeVisible();
  await expect(image).toBeVisible();
  await expect(rectangle).toBeVisible();
  const baseline = await exportPdf(page, 'atomic-delete-baseline');
  const baselineRaster = firstPageRaster(baseline.path);

  await text.click();
  await image.click({ modifiers: ['Shift'] });
  await rectangle.click({ modifiers: ['Shift'] });
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  before = await revision(page);
  await page.keyboard.press('Delete');
  await waitForOneRevision(page, before);
  await expect(text).toHaveCount(0);
  await expect(image).toHaveCount(0);
  await expect(rectangle).toHaveCount(0);
  const deleted = await exportPdf(page, 'atomic-delete-deleted');
  expect(await extractPdfText(deleted.bytes)).not.toContain('ATOMIC DELETE TEXT');
  const deletedRaster = firstPageRaster(deleted.path);
  expect(deletedRaster.equals(baselineRaster)).toBe(false);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForOneRevision(page, before);
  await expect(text).toBeVisible();
  await expect(image).toBeVisible();
  await expect(rectangle).toBeVisible();
  const restored = await exportPdf(page, 'atomic-delete-restored');
  expect(await extractPdfText(restored.bytes)).toContain('ATOMIC DELETE TEXT');
  expect(firstPageRaster(restored.path).equals(baselineRaster)).toBe(true);

  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForOneRevision(page, before);
  await expect(text).toHaveCount(0);
  await expect(image).toHaveCount(0);
  await expect(rectangle).toHaveCount(0);
  const redone = await exportPdf(page, 'atomic-delete-redone');
  expect(firstPageRaster(redone.path).equals(deletedRaster)).toBe(true);
});
