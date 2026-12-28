import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf } from './util';

// Several pages leave in one transaction: one revision, one Undo step.

async function sixPages(path: string) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 6; index += 1) {
    document.addPage([300, 200 + index]).drawText(`Batch page ${index + 1}`, { x: 40, y: 120, size: 18, font });
  }
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

const revision = (page: import('@playwright/test').Page) =>
  page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
const applyCount = (page: import('@playwright/test').Page) =>
  page.evaluate(() => Number((window as any).__batchApplies ?? 0));

async function countTransactions(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    class CountingWorker extends NativeWorker {
      postMessage(message: any, transfer?: any) {
        if (message?.type === 'applyTransaction') (window as any).__batchApplies = ((window as any).__batchApplies || 0) + 1;
        super.postMessage(message, transfer || []);
      }
    }
    window.Worker = CountingWorker;
  });
}

test('three pages leave and return in one transaction', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await countTransactions(page);
  const source = testInfo.outputPath('batch-source.pdf');
  await sixPages(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => typeof (window as any).__fernworkPdfDeletePages)).toBe('function');
  await expect.poll(() => revision(page)).toBeGreaterThanOrEqual(0);

  const before = await revision(page);
  const appliesBefore = await applyCount(page);
  const ids = await page.locator('.oo-pdf-sheet[data-page-id]').evaluateAll(nodes =>
    nodes.map(node => (node as HTMLElement).dataset.pageId));
  await page.evaluate(selected => (window as any).__fernworkPdfDeletePages(selected), [ids[1], ids[3], ids[4]]);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });
  await expect.poll(() => revision(page)).toBe(before + 1);
  expect(await applyCount(page)).toBe(appliesBefore + 1);

  await page.keyboard.press('Control+z');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => {
    const sheets = [...document.querySelectorAll('.oo-pdf-sheet[data-page-id]')];
    return sheets.map(node => (node as HTMLElement).dataset.pageId);
  })).toEqual(ids);
});

test('Pages panel: Ctrl+A selects every page, Delete removes the selected pages and Undo brings them back (PDF-F29)', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const source = testInfo.outputPath('panel-keys-source.pdf');
  await sixPages(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 30_000 });
  await page.locator('.oo-pdf-topbar-pages-control').click();
  await expect(page.locator('.oo-pdf-drawer.is-open')).toBeVisible();
  const thumb = (index: number) => page.locator(`.oo-pdf-thumb[data-page-index="${index}"]`);
  await thumb(0).click();
  await page.keyboard.press('Control+a');
  await expect(page.locator('.oo-pdf-thumb.is-selected')).toHaveCount(6);
  // Everything selected: nothing is deleted, the reason shows instead.
  await page.keyboard.press('Delete');
  await expect(page.getByText('A PDF must keep at least one page.').first()).toBeVisible();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6);
  // Two pages selected: both go in one step.
  await thumb(1).click();
  await thumb(3).click({ modifiers: ['Control'] });
  await expect(page.locator('.oo-pdf-thumb.is-selected')).toHaveCount(2);
  await page.keyboard.press('Delete');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(4, { timeout: 30_000 });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 30_000 });
});

for (const [action, order] of [
  ['Move up', [1, 0, 3, 2, 4, 5]],
  ['Move down', [0, 2, 1, 4, 3, 5]],
  ['Drag', [1, 3, 0, 2, 4, 5]],
  ['Duplicate', [0, 1, 1, 2, 3, 3, 4, 5]],
] as const) {
  test(`Pages panel: ${action} on two separate pages takes one Undo (BW-UI-13)`, async ({ page }, testInfo) => {
    await countTransactions(page);
    const source = testInfo.outputPath('six-pages.pdf');
    await sixPages(source);
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const sheets = page.locator('.oo-pdf-sheet[data-page-id]');
    await expect(sheets).toHaveCount(6);
    const ids = () => sheets.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id')));
    const original = await ids();
    await page.locator('.oo-pdf-topbar-pages-control').click();
    const drawer = page.locator('.oo-pdf-drawer.is-open');
    const thumb = (i: number) => drawer.locator(`.oo-pdf-thumb[data-page-index="${i}"]`);
    await thumb(1).click();
    await thumb(3).click({ modifiers: ['Control'] });
    await expect(drawer.locator('.oo-pdf-thumb.is-selected')).toHaveCount(2);
    const before = await revision(page);
    const applies = await applyCount(page);
    if (action === 'Drag') await thumb(1).dragTo(thumb(0), { targetPosition: { x: 8, y: 20 } });
    else await drawer.getByRole('button', { name: action, exact: true }).click();
    if (action === 'Duplicate') await expect(sheets).toHaveCount(8);
    else await expect.poll(ids).toEqual(order.map(i => original[i]));
    await expect.poll(() => revision(page)).toBeGreaterThan(before);
    const changed = await ids();
    expect(new Set(changed).size).toBe(order.length);
    await page.keyboard.press('Control+z');
    await expect.poll(ids).toEqual(original);
    await expect.poll(() => revision(page)).toBe(before + 2);
    expect(await applyCount(page)).toBe(applies + 2);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(ids).toEqual(changed);
    await expect.poll(() => revision(page)).toBe(before + 3);
    expect(await applyCount(page)).toBe(applies + 3);
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `page-batch-${action}`);
    const pdf = await PDFDocument.load(saved.bytes);
    expect(pdf.getPages().map(p => p.getHeight())).toEqual(order.map(i => 200 + i));
  });
}
