import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { ARTIFACTS, openPdfTools } from './util';

const LONG_PDF = join(ARTIFACTS, 'progressive-loading-120-pages.pdf');

async function ensureLongPdf() {
  if (existsSync(LONG_PDF)) return;
  mkdirSync(ARTIFACTS, { recursive: true });
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let pageIndex = 0; pageIndex < 120; pageIndex += 1) {
    const page = document.addPage([595, 842]);
    page.drawText(`Progressive load page ${pageIndex + 1} of 120`, {
      x: 42,
      y: 790,
      size: 14,
      font,
      color: rgb(0.05, 0.2, 0.12),
    });
    page.drawRectangle({
      x: 42,
      y: 720,
      width: 500,
      height: 24,
      color: rgb(0.08, 0.5, 0.25),
      opacity: 0.7,
    });
  }
  writeFileSync(LONG_PDF, await document.save({ useObjectStreams: false }));
}

test.describe('progressive long-PDF loading', () => {
  test.beforeAll(ensureLongPdf);

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {}
      (window as any).__fernworkPdfLoadFeedbackDelayMs = 250;
    });
  });

  test('shows determinate progress and inspects only pages near the viewport', async ({ page }) => {
    await openPdfTools(page, 'document');
    const started = Date.now();
    const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
    await input.setInputFiles(LONG_PDF);

    const overlay = page.getByRole('dialog', { name: 'Opening PDF' });
    await expect(overlay).toBeVisible();
    const progress = page.getByRole('progressbar', { name: 'PDF loading progress' });
    await expect(progress).toBeVisible();
    await expect.poll(() => progress.getAttribute('value').then(Number)).toBeGreaterThanOrEqual(0);
    await expect(overlay).toContainText(/Preparing PDF parser|Parsing PDF structure|Reading page layout/);

    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
    await expect(overlay).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    expect(Date.now() - started).toBeLessThan(10_000);

    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.inspectedPageCount || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    const initial = await page.evaluate(() => (window as any).__fernworkPdfInspectionSummary);
    expect(initial.totalPageCount).toBe(120);
    expect(initial.inspectedPageCount).toBeLessThan(12);
    expect(await page.locator('.oo-pdf-page-surface').count()).toBeLessThanOrEqual(8);

    await page.locator('.oo-pdf-sheet[data-page-index="119"]').scrollIntoViewIfNeeded();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages
        ?.some((entry: any) => entry.pageIndex === 119) || false),
      { timeout: 30_000 },
    ).toBe(true);
    const afterScroll = await page.evaluate(() => (window as any).__fernworkPdfInspectionSummary);
    expect(afterScroll.inspectedPageCount).toBeGreaterThan(initial.inspectedPageCount);
    expect(afterScroll.inspectedPageCount).toBeLessThan(24);
  });
});
