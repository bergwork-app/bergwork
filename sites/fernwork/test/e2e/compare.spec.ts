import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import { openPdfTools, uploadPdf, addPdfTab, switchTab, clearToasts, fixturePath, selectAllObjects } from './util';

async function makeComparePdf(path: string, options: { rectangle?: boolean; scan?: 'red' | 'green'; size?: [number, number]; secondPage?: boolean } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage(options.size || [420, 520]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Identical extracted text', { x: 40, y: 460, size: 18, font });
  if (options.rectangle) page.drawRectangle({ x: 90, y: 210, width: 120, height: 80, color: rgb(0.1, 0.25, 0.9) });
  if (options.scan) {
    const png = await pdf.embedPng(readFileSync(fixturePath(`images/img-${options.scan}.png`)));
    page.drawImage(png, { x: 50, y: 80, width: 280, height: 250 });
  }
  if (options.secondPage) pdf.addPage([420, 520]).drawText('Added page', { x: 40, y: 460, size: 18, font });
  writeFileSync(path, await pdf.save());
}

test.describe('Compare tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T2-1 compares two open documents and shows diff output', async ({ page }) => {
    await openPdfTools(page, 'organize');
    await uploadPdf(page, 'text-basic.pdf');
    await addPdfTab(page, 'bookmarked.pdf');
    await switchTab(page, 'compare');
    await clearToasts(page);

    // Both selects should have at least 2 options.
    await expect.poll(async () => page.locator('#cmp-left option').count()).toBeGreaterThanOrEqual(2);
    await expect.poll(async () => page.locator('#cmp-right option').count()).toBeGreaterThanOrEqual(2);

    // Pick the second option for the right select so they differ.
    const rightValues = await page.$$eval('#cmp-right option', opts => opts.map(o => (o as HTMLOptionElement).value));
    if (rightValues[1]) await page.selectOption('#cmp-right', rightValues[1]);

    await page.click('#cmp-run');
    await expect.poll(
      async () => page.locator('#cmp-out > *').count(),
      { timeout: 30_000 }
    ).toBeGreaterThan(0);
    // Stats line should report some count.
    await expect(page.locator('#cmp-stats')).toContainText(/add|remov|diff|change/i, { timeout: 30_000 });
  });

  test('compare includes committed native edits', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await addPdfTab(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(page);
    const target = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
    await expect(target).toBeVisible();
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('COMPARE-CURRENT-REVISION');
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await switchTab(page, 'compare');
    const values = await page.$$eval('#cmp-left option', options => options.map(option => (option as HTMLOptionElement).value));
    await page.selectOption('#cmp-left', values[0]);
    await page.selectOption('#cmp-right', values[1]);
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).not.toContainText('+0 / -0', { timeout: 30_000 });
    await expect(page.locator('#cmp-out')).toContainText('COMPARE-CURRENT-REVISION');
  });

  test('visual comparison detects graphics when extracted text is identical', async ({ page }, testInfo) => {
    const left = testInfo.outputPath('visual-left.pdf');
    const right = testInfo.outputPath('visual-right.pdf');
    await makeComparePdf(left);
    await makeComparePdf(right, { rectangle: true });
    await openPdfTools(page, 'compare');
    await uploadPdf(page, left, right);
    await switchTab(page, 'compare');
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).toContainText('1 visual page changed', { timeout: 30_000 });
    await expect(page.locator('#cmp-out')).toContainText('No text differences found');
    await expect(page.getByAltText('Highlighted differences on page 1')).toBeHidden();
    await page.locator('.oo-pdf-drawer').getByRole('radio', { name: 'Highlighted overlay' }).check();
    await expect(page.getByAltText('Highlighted differences on page 1')).toBeVisible();
  });

  test('visual comparison detects image-only scan changes', async ({ page }, testInfo) => {
    const left = testInfo.outputPath('scan-left.pdf');
    const right = testInfo.outputPath('scan-right.pdf');
    await makeComparePdf(left, { scan: 'red' });
    await makeComparePdf(right, { scan: 'green' });
    await openPdfTools(page, 'compare');
    await uploadPdf(page, left, right);
    await switchTab(page, 'compare');
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).toContainText('1 visual page changed', { timeout: 30_000 });
  });

  test('visual comparison reports equal PDFs without relying on text', async ({ page }) => {
    await openPdfTools(page, 'compare');
    await uploadPdf(page, fixturePath('scanned.pdf'), fixturePath('scanned.pdf'));
    await switchTab(page, 'compare');
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).toContainText('0 visual pages changed', { timeout: 30_000 });
    await expect(page.locator('#cmp-out')).toContainText('No visual differences found');
  });

  test('visual comparison reports page size and count changes', async ({ page }, testInfo) => {
    const left = testInfo.outputPath('pages-left.pdf');
    const right = testInfo.outputPath('pages-right.pdf');
    await makeComparePdf(left);
    await makeComparePdf(right, { size: [460, 520], secondPage: true });
    await openPdfTools(page, 'compare');
    await uploadPdf(page, left, right);
    await switchTab(page, 'compare');
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).toContainText('2 visual pages changed', { timeout: 30_000 });
    await expect(page.getByRole('button', { name: /Page 1 · size\/content/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Page 2 · added/ })).toBeVisible();
  });

  test('expanded comparison supports page selection, modes, mobile fit and Escape focus return', async ({ page }, testInfo) => {
    const left = testInfo.outputPath('expanded-left.pdf');
    const right = testInfo.outputPath('expanded-right.pdf');
    await makeComparePdf(left);
    await makeComparePdf(right, { rectangle: true, secondPage: true });
    await openPdfTools(page, 'compare');
    await uploadPdf(page, left, right);
    await switchTab(page, 'compare');
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).toContainText('2 visual pages changed', { timeout: 30_000 });

    const expand = page.locator('#cmp-expand');
    await expand.click();
    const dialog = page.getByRole('dialog', { name: 'Expanded comparison' });
    await expect(dialog).toBeVisible();
    const close = dialog.getByRole('button', { name: 'Close expanded comparison' });
    await close.click({ trial: true });
    await expect(dialog.getByAltText('Expanded left page 1')).toBeVisible();
    await dialog.getByRole('button', { name: 'Page 2', exact: true }).click();
    await expect(dialog.getByAltText('Expanded left page 2')).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Highlighted overlay' }).click();
    await expect(dialog.getByAltText('Expanded highlighted differences on page 2')).toBeVisible();

    await page.setViewportSize({ width: 320, height: 568 });
    await expect.poll(() => dialog.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && element.scrollWidth <= element.clientWidth + 1;
    })).toBe(true);
    await close.click();
    await expect(dialog).toBeHidden();
    await expand.click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(expand).toBeFocused();
  });
  test('text diff groups hunks by page and keeps a multi-word watermark together', async ({ page }, testInfo) => {
    const makeText = async (path: string, watermark: boolean) => {
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      for (let index = 0; index < 3; index += 1) {
        const pdfPage = pdf.addPage([420, 520]);
        pdfPage.drawText(`Attention Is All You Need, page ${index + 1}`, { x: 40, y: 460, size: 14, font });
        if (watermark) pdfPage.drawText('COMPARE QA', { x: 120, y: 240, size: 40, font });
      }
      writeFileSync(path, await pdf.save());
    };
    const left = testInfo.outputPath('text-left.pdf');
    const right = testInfo.outputPath('text-right.pdf');
    await makeText(left, false);
    await makeText(right, true);
    await openPdfTools(page, 'compare');
    await uploadPdf(page, left, right);
    await switchTab(page, 'compare');
    await page.getByRole('radiogroup', { name: 'Scope' }).getByRole('radio', { name: 'Text only' }).check();
    await page.click('#cmp-run');
    await expect(page.locator('#cmp-stats')).toContainText('Text only', { timeout: 30_000 });
    await expect(page.locator('#cmp-out textarea')).toHaveValue([
      'Page 1', '+ COMPARE QA', '',
      'Page 2', '+ COMPARE QA', '',
      'Page 3', '+ COMPARE QA',
    ].join('\n'));
  });
});
