import { expect, test } from '@playwright/test';
import { openPdfTools } from './util';

test('repeated export notices share one mobile card without suppressing warnings', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await page.evaluate(async () => {
    const modulePath = '/assets/toast.js';
    const { showToast } = await import(modulePath);
    for (let index = 0; index < 5; index += 1) showToast('Download started.', 'success', 1200);
    showToast('Keep this PDF warning visible.', 'warning', 1200);
    showToast('Keep this PDF warning visible.', 'warning', 1200);
  });
  const success = page.locator('.toast-success').filter({ hasText: 'Download started.' });
  await expect(success).toHaveCount(1);
  await expect(success).toContainText('×5');
  await expect(page.locator('.toast-warning').filter({ hasText: 'Keep this PDF warning visible.' })).toHaveCount(2);
  // Measure the settled card, not a transient translateX frame of toastIn.
  // Keep the exact viewport boundary and allow the real animation to finish.
  await success.evaluate(async node => {
    await Promise.all(node.getAnimations().map(animation => animation.finished));
  });
  const box = await success.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('coalesced-export-notice-390.png') });
  await expect(success).toHaveCount(0, { timeout: 5000 });
});

for (const mode of ['reduced motion', 'cancelled animation']) {
  test(`PDF notices expire with ${mode}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await page.emulateMedia({ reducedMotion: mode === 'reduced motion' ? 'reduce' : 'no-preference' });
    await openPdfTools(page, 'document');
    if (mode === 'cancelled animation') await page.addStyleTag({ content: '.toast, .toast.removing { animation: none !important; }' });
    await page.evaluate(async () => {
      const modulePath = '/assets/toast.js';
      const { showToast } = await import(modulePath);
      showToast('This expired PDF notice must not block editing', 'info', 1200);
    });
    const notice = page.locator('.toast-info').filter({ hasText: 'This expired PDF notice must not block editing' });
    await expect(notice).toBeVisible();
    await expect(notice).toHaveCSS('animation-name', 'none');
    await expect(notice).toHaveCount(0, { timeout: 5000 });
  });
}

test('persistent errors use only the functional dismiss X', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await page.evaluate(async moduleUrl => {
    const { showToast } = await import(moduleUrl);
    showToast('A persistent PDF error', 'error', 0);
  }, '/assets/toast.js');
  const error = page.getByRole('alert').filter({ hasText: 'A persistent PDF error' });
  await expect(error.locator('.toast-icon')).toHaveCount(0);
  await expect(error.getByRole('button', { name: 'Dismiss notification' })).toBeVisible();
});
