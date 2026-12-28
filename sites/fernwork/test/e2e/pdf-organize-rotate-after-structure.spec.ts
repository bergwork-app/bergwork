import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, switchTab, uploadPdf, validatePdfWithExternalReaders, closeToolsDrawer } from './util';

// Append, reorder and delete retire the native PDFium session. The rotate
// controls used to require that session, so they stayed disabled for good
// (audit: "Rotate page right" / "Rotate all right" disabled 30 s+).
async function labelledPdf(dir: string, name: string, labels: string[]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const label of labels) {
    pdf.addPage([400, 500]).drawText(`Page ${label}`, { x: 60, y: 420, size: 28, font });
  }
  const path = join(dir, name);
  writeFileSync(path, await pdf.save());
  return path;
}

function pdfPages(path: string) {
  const info = spawnSync('pdfinfo', ['-f', '1', '-l', '999', path], { encoding: 'utf8' });
  expect(info.status, info.stderr).toBe(0);
  const rotations = [...info.stdout.matchAll(/^Page\s+\d+\s+rot:\s+(\d+)/gm)].map(match => Number(match[1]));
  const labels = rotations.map((_, index) => {
    const text = spawnSync('pdftotext', ['-f', String(index + 1), '-l', String(index + 1), path, '-'], { encoding: 'utf8' });
    return text.stdout.trim();
  });
  return { rotations, labels };
}

async function selectThumb(page: Page, pageNumber: number) {
  await page.locator('.oo-pdf-thumb-label').filter({ hasText: new RegExp(`^${pageNumber}$`) }).locator('..').click();
}

test.describe('Rotation after page-structure changes', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('append -> reorder -> delete leaves rotation usable and exported', async ({ page }) => {
    test.setTimeout(150_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-rotate-structure-'));
    const first = await labelledPdf(dir, 'first.pdf', ['A1', 'A2', 'A3', 'A4']);
    const second = await labelledPdf(dir, 'second.pdf', ['B1', 'B2', 'B3']);
    await openPdfTools(page, 'document');
    await uploadPdf(page, first);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await switchTab(page, 'document');

    await page.getByRole('button', { name: 'Append PDF or image' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add pages' });
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
    await (await chooser).setFiles(second);
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(7, { timeout: 60_000 });
    await selectThumb(page, 2);
    await page.getByRole('button', { name: 'Move up', exact: true }).click();
    await page.getByRole('button', { name: 'Delete page', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6);

    // Both controls must be usable within 5 s of the last structural change.
    const rotateAll = page.getByRole('button', { name: 'Rotate all right', exact: true });
    await expect(rotateAll).toBeEnabled({ timeout: 5_000 });
    await rotateAll.click();
    // The rotation is queued: right after the click the shell is not busy yet,
    // so an aria-busy check alone passes immediately. Navigating to page 3
    // while it is still applying lets its viewport-anchor restore move the
    // active page back, and "Rotate page right" then hits another page.
    // Wait until the rotation has landed (portrait sheets turned landscape).
    await expect.poll(async () => {
      const box = await page.locator('.oo-pdf-sheet[data-page-index="2"]').boundingBox();
      return box ? box.width > box.height : false;
    }, { timeout: 30_000 }).toBe(true);
    // is-applying-edits clears only after the rotation restored its viewport anchor.
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-applying-edits/);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveAttribute('aria-busy', 'true');
    await selectThumb(page, 3);
    await closeToolsDrawer(page);
    const rotatePage = page.getByRole('button', { name: 'Rotate page right', exact: true });
    await expect(rotatePage).toBeEnabled({ timeout: 5_000 });
    await rotatePage.click();
    // The page sheet swaps width and height once the model rotation lands.
    const sheet = page.locator('.oo-pdf-sheet[data-page-index="2"]');
    await expect.poll(async () => {
      const box = await sheet.boundingBox();
      return box ? box.height > box.width : false;
    }).toBe(true);

    const exported = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'rotate-after-structure');
    expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);
    const { rotations, labels } = pdfPages(exported.path);
    expect(labels).toEqual(['Page A1', 'Page A3', 'Page A4', 'Page B1', 'Page B2', 'Page B3']);
    expect(rotations).toEqual([90, 90, 180, 90, 90, 90]);

    // Rotation is an ordinary undoable page change.
    await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
    await expect.poll(async () => {
      const box = await sheet.boundingBox();
      return box ? box.width > box.height : false;
    }).toBe(true);
  });
});
