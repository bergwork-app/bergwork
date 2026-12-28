import { test, expect } from '@playwright/test';
import { clearToasts, openPdfTools, switchTab, uploadPdf } from './util';

test.describe('offline PDF OCR', () => {
  test('makes an image-only scan searchable with every cross-origin request blocked', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {}
    });

    const appOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
    const localOcrRequests: string[] = [];
    const blockedRequests: string[] = [];
    await page.route('**/*', async (route) => {
      const url = route.request().url();
      if (new URL(url).origin !== appOrigin) {
        blockedRequests.push(url);
        await route.abort('blockedbyclient');
        return;
      }
      if (url.includes('/tools/vendor/tesseract-5.0.4/')) localOcrRequests.push(url);
      await route.continue();
    });

    await openPdfTools(page, 'ocr');
    await uploadPdf(page, 'ocr-image-only-rotated.pdf');
    await switchTab(page, 'ocr');
    await clearToasts(page);
    await page.locator('.oo-pdf-drawer').getByLabel('Pages').fill('1');
    await page.getByRole('button', { name: 'Make searchable', exact: true }).click();

    await expect(page.locator('.oo-pdf-output')).toHaveValue(/SEARCHABLE/i, { timeout: 150_000 });
    await expect(page.getByText(/Searchable text added: [1-9]\d* words\./)).toBeVisible();

    expect(localOcrRequests.some((url) => url.endsWith('/tesseract.esm.min.js'))).toBe(true);
    expect(localOcrRequests.some((url) => url.endsWith('/worker.min.js'))).toBe(true);
    expect(localOcrRequests.some((url) => /\/core\/tesseract-core-(?:simd-)?lstm\.wasm\.js$/.test(url))).toBe(true);
    expect(localOcrRequests.some((url) => url.endsWith('/lang/eng.traineddata.gz'))).toBe(true);
    expect(blockedRequests.some((url) => /tesseract|tessdata|jsdelivr/i.test(url))).toBe(false);
  });
});
