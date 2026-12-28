import { test, expect } from '@playwright/test';
import { openPdfTools, uploadPdf } from './util';

test.describe('PDF core runtime without third-party network access', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {}
    });
  });

  test('opens and renders a PDF when every cross-origin request is blocked', async ({ page }) => {
    const crossOriginCodeRequests: string[] = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.protocol.startsWith('http') && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
        if (['script', 'worker'].includes(route.request().resourceType()) || /\.(?:m?js|wasm)(?:$|\?)/i.test(url.pathname)) {
          crossOriginCodeRequests.push(url.href);
        }
        await route.abort();
        return;
      }
      await route.continue();
    });

    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-sheet canvas').first()).toBeVisible();
    expect(crossOriginCodeRequests).toEqual([]);
  });
});
