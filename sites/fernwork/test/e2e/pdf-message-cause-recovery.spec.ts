import { expect, test, type Page } from '@playwright/test';
import { activateSelectTool, clickAndDownload, extractPdfText, openPdfTools, uploadPdf } from './util';

async function openAndSelectHello(page: Page) {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await activateSelectTool(page, 'Text');
  const hello = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(hello).toBeVisible();
  await hello.click();
  await expect(hello).toHaveClass(/selected/);
  return hello;
}

test('a normal selection refreshes one stale inspection before delete', async ({ page }) => {
  test.setTimeout(90_000);
  await openAndSelectHello(page);
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const pageId = [...runtime.pageInspections.keys()][0];
    runtime.pageInspections.delete(pageId);
    const ensure = runtime.ensurePageInspection.bind(runtime);
    (window as any).__forcedBindingRefreshes = 0;
    runtime.ensurePageInspection = (...args: any[]) => {
      if (args[2]?.force === true) (window as any).__forcedBindingRefreshes += 1;
      return ensure(...args);
    };
  });
  await page.keyboard.press('Delete');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
    timeout: 30_000,
  }).toBe(before + 1);
  // The selection may already have bound the object (for its drag preview); then no refresh is needed.
  expect(await page.evaluate(() => (window as any).__forcedBindingRefreshes)).toBeLessThanOrEqual(1);
  await expect(page.locator('.toast').filter({ hasText: /uniquely bound|PDFium|Stable ID|Page Epoch/iu })).toHaveCount(0);
  const exported = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'stale-binding-delete',
  );
  expect(await extractPdfText(exported.bytes)).not.toContain('Hello World');
});

test('an edit crossing a page-update boundary is queued and applied without a readiness error', async ({ page }) => {
  test.setTimeout(90_000);
  await openAndSelectHello(page);
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    runtime.pageStructureBusy = true;
    window.setTimeout(() => { runtime.pageStructureBusy = false; }, 300);
  });
  await page.keyboard.press('Delete');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
    timeout: 30_000,
  }).toBe(before + 1);
  await expect(page.locator('.toast').filter({ hasText: /Wait for the page update|finish opening|writable PDFium/iu })).toHaveCount(0);
});
