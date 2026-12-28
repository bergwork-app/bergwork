import { expect, test, type Page } from '@playwright/test';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

// A PDF of 400 MB said "Your saved changes could not be reapplied … discard them" though nothing had been changed (Windows, 2026-12-28).
// The limit is lowered here instead of opening such a file.
const storedDocuments = (page: Page) => page.evaluate(async () => {
  const answer = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const database = await answer(indexedDB.open('oo-pdf-workbench', 1));
  try {
    const record: any = await answer(database.transaction('workspaces').objectStore('workspaces').get('default'));
    return (record?.docs || []).length as number;
  } finally { database.close(); }
});
const LIMIT = () => { (window as any).__fernworkPdfEditLimitBytes = 1; };

test('a PDF above the editing limit says so, offers nothing to discard and shows its pages', async ({ page }) => {
  await page.addInitScript(LIMIT);
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const viewport = page.locator('.oo-pdf-viewport');
  for (const again of [false, true]) {
    if (again) {
      await expect.poll(() => storedDocuments(page), { timeout: 20_000 }).toBe(1); // the session of the next start
      await page.reload();
    }
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'failed', { timeout: 30_000 });
    await expect(page.getByText(/^This PDF is too large to edit \(\d+ MB, the limit is \d+ MB\)\. You can view it, but changes are not possible\.$/u)).toBeVisible();
    await expect(page.getByText(/could not be reapplied/u)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Discard|Reload PDF editor/u })).toHaveCount(0);
    await expect(page.locator('.oo-pdf-sheet canvas, .oo-pdf-sheet img').first()).toBeVisible();
  }
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  await expect(edit).toBeDisabled();
  await expect(edit).toHaveAttribute('title', /too large to edit/u);
  // Neither a tool nor a shortcut stays silent or speaks of a recovery.
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => page.getByText(/too large to edit/u).count()).toBeGreaterThan(1);
  await expect(page.getByText('Wait for PDF recovery')).toHaveCount(0);
});

test('saved changes of a PDF are restored whatever its size', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const viewport = page.locator('.oo-pdf-viewport');
  await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await text.dblclick();
  await text.locator('textarea').fill('Kept change');
  await text.locator('textarea').press('ControlOrMeta+Enter');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(1);
  await page.addInitScript(LIMIT);
  await page.reload();
  await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.getByText('too large to edit')).toHaveCount(0);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Kept change"]').first()).toBeAttached({ timeout: 30_000 });
});
