import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { clickAndDownload, fixturePath, openToolbarPopover } from './util';

// What the PDF landing pages promise happens in PDF Tools (start check 2026-11-13, w13-fix-pdf):
// M1 "Merge PDF" makes one PDF of the chosen files in the chosen order, R1 "Redact PDF" starts with the Redact tool,
// N4 the search finds PDF tasks by the names people type.

async function noSavePicker(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* storage off */ }
  });
}

test('the Merge PDF landing merges the chosen PDFs into one, in the chosen order (M1)', { tag: '@critical' }, async ({ page }) => {
  test.setTimeout(90_000);
  await noSavePicker(page);
  await page.goto('/tools/pdf-merge');
  const drop = page.locator('#pdf-landing-drop');
  await drop.locator('input[type="file"]').setInputFiles([fixturePath('bookmarked.pdf'), fixturePath('text-basic.pdf')]);
  // The order is shown and can be changed before anything is merged.
  const files = page.getByRole('region', { name: 'PDFs to merge' });
  await expect(files.locator('.fw-item__name')).toHaveText(['bookmarked.pdf', 'text-basic.pdf']);
  await files.getByRole('button', { name: 'Move text-basic.pdf up' }).click();
  await expect(files.locator('.fw-item__name')).toHaveText(['text-basic.pdf', 'bookmarked.pdf']);
  await files.getByRole('button', { name: 'Merge 2 PDFs' }).click();

  await page.waitForURL(/\/tools\/pdf-tools(\.html)?#(merge|document)$/);
  // One document with the pages of both files, not two documents.
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(5, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
  await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Pages');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'landing-merge');
  expect(saved.name).toMatch(/\.pdf$/);
  expect(execFileSync('pdfinfo', [saved.path], { encoding: 'utf8' })).toMatch(/^Pages:\s+5$/m);
  const pageText = (n: number) => execFileSync('pdftotext', ['-f', String(n), '-l', String(n), saved.path, '-'], { encoding: 'utf8' });
  expect(pageText(1)).toContain('Hello World');
  expect(pageText(2)).toContain('Second page');
  expect(pageText(3)).toContain('Chapter 1');
  expect(pageText(5)).toContain('Chapter 3');
  execFileSync('qpdf', ['--check', saved.path]);
  // The deep link is used once: the address no longer asks for a merge.
  expect(new URL(page.url()).hash).toBe('#document');
});

test('the Redact PDF landing opens the document with the Redact tool on (R1)', async ({ page }) => {
  test.setTimeout(60_000);
  await noSavePicker(page);
  await page.goto('/tools/pdf-redact');
  await page.locator('#pdf-landing-drop input[type="file"]').setInputFiles(fixturePath('text-basic.pdf'));
  await page.waitForURL(/\/tools\/pdf-tools(\.html)?#redact$/);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  const markup = page.locator('.oo-pdf-tool-group-markup > .oo-pdf-chrome-button');
  await expect(markup).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  const panel = await openToolbarPopover(page, 'Markup');
  await expect(panel.getByRole('button', { name: 'Redact', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('the search finds PDF tasks by the names people type (N4)', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/crypto#hash');
  await page.keyboard.press('Control+k');
  const bar = page.getByRole('dialog', { name: 'Search tools' });
  await expect(bar).toBeVisible();
  for (const [query, first] of [
    ['unlock pdf', 'PDF Tools'],
    ['remove pdf password', 'PDF Tools'],
    ['jpg to pdf', 'PDF Tools'],
    ['png to pdf', 'PDF Tools'],
    ['pdf to jpg', 'PDF to JPG'],
    ['pdf to png', 'PDF to PNG'],
    ['pdf to image', /PDF to (JPG|PNG)/],
    ['pdf zusammenfügen', 'Merge PDF'],
  ] as const) {
    await bar.locator('input').fill(query);
    await expect(bar.locator('.fw-cmd__item').first().locator('.fw-cmd__name'), query).toHaveText(first);
  }
});
