import { expect, Page } from '@playwright/test';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

async function resetWorkbench(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); } catch {}
    try { sessionStorage.clear(); } catch {}
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
}

export async function openRealPdf(page: Page, path: string) {
  await resetWorkbench(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 30_000 },
  ).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => {
    document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove());
  });
}
