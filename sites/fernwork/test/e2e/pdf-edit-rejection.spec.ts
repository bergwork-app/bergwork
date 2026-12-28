import { BrowserContext, expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { installTransactionRejector } from './transaction-rejector';
import { extractPdfText, openPdfTools, uploadPdf, openLayers, selectAllObjects, setSelectableType, openToolbarPopover } from './util';

/** The Text tool lives in the canvas toolbar's Add popover. */
async function expectAddTextDisabled(page: Page) {
  const panel = await openToolbarPopover(page, 'Add');
  await expect(panel.getByRole('button', { name: 'Text', exact: true })).toBeDisabled();
  await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').locator('.oo-pdf-tool-group-add > .oo-pdf-chrome-button').click();
  await expect(panel).toBeHidden();
}

async function createRejectionFixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText('KEEP A', { x: 72, y: 690, size: 22, font, color: rgb(0.08, 0.1, 0.18) });
  sheet.drawText('KEEP B', { x: 280, y: 690, size: 22, font, color: rgb(0.08, 0.1, 0.18) });
  sheet.drawRectangle({
    x: 72,
    y: 510,
    width: 145,
    height: 80,
    color: rgb(0.92, 0.95, 1),
    borderColor: rgb(0.08, 0.3, 0.75),
    borderWidth: 4,
  });
  const image = await document.embedPng(
    readFileSync('test/fixtures/images/img-blue.png'),
  );
  sheet.drawImage(image, { x: 310, y: 505, width: 120, height: 90 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, fixture: string) {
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
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await setSelectableType(page, 'Paths', true);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

function sourceText(page: Page, text: string) {
  return page.locator(`.oo-pdf-textbox[data-source-text="${text}"]`).first();
}

async function rejectNextTransaction(page: Page) {
  const previousRollback = await page.evaluate(() =>
    (window as any).__fernworkLastLivePdfRollback?.optimisticId || '');
  await page.evaluate(() => { (window as any).__pdfTransactionFault.remaining += 1; });
  return previousRollback;
}

async function failNextTransactionUnknown(page: Page) {
  const previousRollback = await page.evaluate(() =>
    (window as any).__fernworkLastLivePdfRollback?.optimisticId || '');
  await page.evaluate(() => {
    const fault = (window as any).__pdfTransactionFault;
    fault.code = 'pdfium-failure';
    fault.message = 'Injected PDFium failure with unknown native outcome.';
    fault.remaining += 1;
  });
  return previousRollback;
}

async function waitForRollback(page: Page, previousRollback: string, expected = {
  blocked: false,
  error: 'Injected atomic transaction rejection.',
}) {
  await expect.poll(() => page.evaluate(previous => {
    const rollback = (window as any).__fernworkLastLivePdfRollback;
    return rollback?.optimisticId && rollback.optimisticId !== previous
      ? { blocked: rollback.exportBlocked, error: rollback.error }
      : null;
  }, previousRollback), { timeout: 30_000 }).toEqual(expected);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function styleRect(locator: ReturnType<Page['locator']>) {
  return locator.evaluate(node => ({
    x: Number.parseFloat((node as HTMLElement).style.left),
    y: Number.parseFloat((node as HTMLElement).style.top),
    w: Number.parseFloat((node as HTMLElement).style.width),
    h: Number.parseFloat((node as HTMLElement).style.height),
  }));
}

test('rejected native edits roll back only their optimistic state and remain safely exportable', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('edit-rejection.pdf');
  await createRejectionFixture(fixture);
  await installTransactionRejector(page);
  await resetAndOpen(page, fixture);

  const first = sourceText(page, 'KEEP A');
  const second = sourceText(page, 'KEEP B');
  await expect(first).toBeVisible({ timeout: 30_000 });
  await expect(second).toBeVisible();

  const beforeConfirmed = await revision(page);
  await first.dblclick();
  await first.locator('textarea').fill('CONFIRMED A');
  await first.locator('textarea').press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeConfirmed + 1);

  const beforeRejectedText = await revision(page);
  let previousRollback = await rejectNextTransaction(page);
  await second.dblclick();
  await second.locator('textarea').fill('REJECTED B');
  await second.locator('textarea').press('Control+Enter');
  await waitForRollback(page, previousRollback);
  expect(await revision(page)).toBe(beforeRejectedText);
  await expect(second).toHaveAttribute('data-current-text', 'KEEP B');
  await expect(first).toHaveAttribute('data-current-text', 'CONFIRMED A');

  const image = page.locator('.oo-pdf-imagebox').first();
  await expect(image).toBeVisible();
  const firstBeforeMove = await styleRect(first);
  const imageBeforeMove = await styleRect(image);
  await first.click();
  await image.click({ modifiers: ['Shift'] });
  const group = page.locator('.oo-pdf-multi-selection');
  await expect(group).toBeVisible();
  const groupBox = await group.boundingBox();
  expect(groupBox).toBeTruthy();
  const beforeRejectedGroup = await revision(page);
  previousRollback = await rejectNextTransaction(page);
  await page.mouse.move(groupBox!.x + groupBox!.width / 2, groupBox!.y + groupBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(groupBox!.x + groupBox!.width / 2 + 48, groupBox!.y + groupBox!.height / 2 + 32, { steps: 8 });
  await page.mouse.up();
  await waitForRollback(page, previousRollback);
  expect(await revision(page)).toBe(beforeRejectedGroup);
  expect(await styleRect(first)).toEqual(firstBeforeMove);
  expect(await styleRect(image)).toEqual(imageBeforeMove);

  await page.keyboard.press('Escape');
  await expect(group).toHaveCount(0);
  const vector = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await expect(vector).toBeVisible();
  const vectorSourceId = await vector.getAttribute('data-source-id');
  const beforeRejectedDelete = await revision(page);
  await vector.click();
  previousRollback = await rejectNextTransaction(page);
  await vector.press('Delete');
  await waitForRollback(page, previousRollback);
  expect(await revision(page)).toBe(beforeRejectedDelete);
  await expect(page.locator(`.oo-pdf-native-object[data-source-id="${vectorSourceId}"]`)).toBeVisible();

  // The refused text is kept until the user decides; the move and the delete are named by the save.
  await page.getByRole('alert', { name: 'Text not applied' }).getByRole('button', { name: 'Discard' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  await expect(page.getByRole('alert').filter({ hasText: 'Download started, but 2 changes are not in it' })).toBeVisible();
  const exportedPath = testInfo.outputPath('after-safe-rejections.pdf');
  await download.saveAs(exportedPath);
  const exportedText = await extractPdfText(readFileSync(exportedPath));
  expect(exportedText).toContain('CONFIRMED A');
  expect(exportedText).toContain('KEEP B');
  expect(exportedText).not.toContain('REJECTED B');
  expect(await page.evaluate(() => (window as any).__pdfTransactionFault.rejected)).toBe(3);
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.exportBlocked)).not.toBe(true);
});

test('a delayed coalesced nudge failure rolls every predicted delta back without a latent replay', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('coalesced-nudge-rejection.pdf');
  await createRejectionFixture(fixture);
  await installTransactionRejector(page);
  await resetAndOpen(page, fixture);

  const image = page.locator('.oo-pdf-imagebox').first();
  await expect(image).toBeVisible({ timeout: 30_000 });
  await image.focus();
  const original = await styleRect(image);
  const beforeRevision = await revision(page);
  const beforeTransactions = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.transactionLog?.length || 0));
  const previousRollback = await rejectNextTransaction(page);
  await page.evaluate(() => { (window as any).__pdfTransactionFault.rejectionDelayMs = 250; });

  await image.evaluate(node => {
    for (let index = 0; index < 10; index += 1) {
      node.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowRight', bubbles: true, cancelable: true,
      }));
    }
  });
  await expect.poll(async () => (await styleRect(image)).x).toBeCloseTo(original.x + 10, 3);
  await waitForRollback(page, previousRollback);
  expect(await revision(page)).toBe(beforeRevision);
  expect(await styleRect(image)).toEqual(original);
  expect(await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.transactionLog?.length || 0))).toBe(beforeTransactions);
  expect(await page.evaluate(() => (window as any).__pdfTransactionFault.rejected)).toBe(1);

  await image.press('ArrowRight');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  expect((await styleRect(image)).x).toBeCloseTo(original.x + 1, 3);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 2);
  expect(await styleRect(image)).toEqual(original);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 3);
  expect((await styleRect(image)).x).toBeCloseTo(original.x + 1, 3);
});

test('an immediate export waits for a queued native Undo and exports the undone state', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('undo-export-queue.pdf');
  await createRejectionFixture(fixture);
  await installTransactionRejector(page);
  await resetAndOpen(page, fixture);

  const first = sourceText(page, 'KEEP A');
  await expect(first).toBeVisible({ timeout: 30_000 });
  const beforeEdit = await revision(page);
  await first.dblclick();
  await first.locator('textarea').fill('UNDO BEFORE EXPORT');
  await first.locator('textarea').press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeEdit + 1);
  await expect(first).toHaveAttribute('data-current-text', 'UNDO BEFORE EXPORT');

  await page.evaluate(() => { (window as any).__pdfTransactionFault.delayNextApplyMs = 900; });
  await page.keyboard.press('Control+z');
  const startedAt = Date.now();
  const downloadPromise = page.waitForEvent('download');
  // Ctrl+S saves the PDF.
  await page.keyboard.press('Control+s');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/iu);
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(650);

  const exportedPath = testInfo.outputPath('after-queued-undo.pdf');
  await download.saveAs(exportedPath);
  const exportedText = await extractPdfText(readFileSync(exportedPath));
  expect(exportedText).toContain('KEEP A');
  expect(exportedText).not.toContain('UNDO BEFORE EXPORT');
  expect(await page.evaluate(() => (window as any).__pdfTransactionFault.delayed)).toBe(1);
  await expect(first).toHaveAttribute('data-current-text', 'KEEP A');
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
});

test('unknown native outcome persistently blocks editing and every PDF export path', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('unknown-outcome.pdf');
  await createRejectionFixture(fixture);
  await installTransactionRejector(page);
  await resetAndOpen(page, fixture);

  const first = sourceText(page, 'KEEP A');
  await expect(first).toBeVisible({ timeout: 30_000 });
  await first.click();
  await openLayers(page);
  const layer = page.locator('.oo-pdf-layer-row').filter({ hasText: 'KEEP A' }).first();
  await expect(layer).toBeVisible();
  if (await layer.getAttribute('aria-expanded') !== 'true') await layer.click();

  const before = await revision(page);
  const previousRollback = await failNextTransactionUnknown(page);
  await first.dblclick();
  await first.locator('textarea').fill('UNKNOWN RESULT');
  await first.locator('textarea').press('Control+Enter');
  await waitForRollback(page, previousRollback, {
    blocked: true,
    error: 'Injected PDFium failure with unknown native outcome.',
  });
  expect(await revision(page)).toBe(before);
  await expect(page.locator('.oo-pdf-textbox, .oo-pdf-imagebox, .oo-pdf-native-object')).toHaveCount(0);
  const safetyAlert = page.locator('.oo-pdf-session-notice[role="alert"]');
  await expect(safetyAlert).toContainText('Editing and export paused');
  await expect(safetyAlert).toContainText(/reopen the pdf/i);
  const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
  await expect(toolbar.getByRole('button', { name: 'Edit PDF', exact: true })).toBeDisabled();
  await expectAddTextDisabled(page);
  await expect(page.getByRole('button', { name: 'Rotate page left', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Rotate page right', exact: true })).toBeDisabled();
  await expect(page.locator('.oo-pdf-layer-details').first()).toHaveAttribute('disabled', '');

  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'More save options', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toHaveAttribute('title', /reopen/i);
  await page.keyboard.press('Control+s');
  await page.keyboard.press('Control+Shift+s');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(750);
  expect(downloads).toBe(0);
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.exportBlocked)).toBe(true);
  // Recovery guidance must survive transient toasts and horizontal panning.
  await page.evaluate(() => document.querySelectorAll('.toast').forEach(node => node.remove()));
  await page.locator('.oo-pdf-viewport').evaluate((node: HTMLElement) => {
    node.style.width = '360px';
    node.scrollLeft = node.scrollWidth;
  });
  await expect(safetyAlert).toBeInViewport();
  await expect(safetyAlert).toContainText(/reopen the pdf/i);
});

async function waitForPersistedDocument(page: Page, documentId: string) {
  await expect.poll(() => page.evaluate(async expectedId => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = database.transaction('workspaces', 'readonly')
          .objectStore('workspaces')
          .get('default');
        request.onsuccess = () => resolve(
          request.result?.docs?.some((doc: any) => doc.id === expectedId) === true,
        );
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  }, documentId), { timeout: 15_000 }).toBe(true);
}

test('a real second-tab writer conflict exposes no mutation surface and exports original bytes', async ({
  context,
  page,
}: { context: BrowserContext; page: Page }, testInfo) => {
  const fixture = testInfo.outputPath('read-only.pdf');
  await createRejectionFixture(fixture);
  await resetAndOpen(page, fixture);
  const documentId = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));
  expect(documentId).not.toBe('');
  await waitForPersistedDocument(page, documentId);

  const second = await context.newPage();
  await openPdfTools(second, 'document');
  await expect(second.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'read-only',
    { timeout: 30_000 },
  );
  await expect(second.getByRole('status')).toContainText(/open in another tab/i);
  const toolbar = second.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
  await expect(toolbar.getByRole('button', { name: 'Edit PDF', exact: true })).toBeDisabled();
  await expectAddTextDisabled(second);
  await expect(second.getByRole('button', { name: 'Rotate page left', exact: true })).toBeDisabled();
  await expect(second.getByRole('button', { name: 'Rotate page right', exact: true })).toBeDisabled();
  await expect(second.locator('.oo-pdf-textbox, .oo-pdf-imagebox, .oo-pdf-native-object')).toHaveCount(0);

  await openLayers(second);
  const layer = second.locator('.oo-pdf-layer-row').filter({ hasText: 'KEEP A' }).first();
  await expect(layer).toBeVisible();
  await layer.click();
  await expect(second.locator('.oo-pdf-layer-details').first()).toHaveAttribute('disabled', '');

  const downloadPromise = second.waitForEvent('download');
  await second.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  const exportedPath = testInfo.outputPath('read-only-export.pdf');
  await download.saveAs(exportedPath);
  const exportedText = await extractPdfText(readFileSync(exportedPath));
  expect(exportedText).toContain('KEEP A');
  expect(exportedText).toContain('KEEP B');
  expect(exportedText).not.toContain('UNKNOWN RESULT');
  expect(await revision(second)).toBe(0);
  await second.close();
});
