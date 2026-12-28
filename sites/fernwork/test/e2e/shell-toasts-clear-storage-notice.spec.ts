import { test, expect, type Page } from '@playwright/test';

// While the storage notice is shown, toasts never cover it or its OK button (Image Tools puts both at the top of
// the stage; on phones kit toasts and the notice share the bottom edge).

const PHOTO = 'test/fixtures/images/img-red.png';

async function expectNoticeClear(page: Page) {
  const ok = page.locator('#oo-consent-ok');
  await expect(ok).toBeVisible();
  // Checked while the toast is still up (it would expire after a few seconds and hide the problem).
  await expect.poll(async () => page.evaluate(() => {
    const n = document.getElementById('oo-consent-notice')!.getBoundingClientRect();
    const toasts = [...document.querySelectorAll('#toast-container .toast:not(.removing), .fw-toasts .fw-toast:not(.is-leaving)')]
      .map((t) => t.getBoundingClientRect()).filter((r) => r.width && r.height);
    const over = toasts.filter((r) => r.right > n.left && r.left < n.right && r.bottom > n.top && r.top < n.bottom);
    return { toasts: toasts.length > 0, toastsOverNotice: over.length };
  }), { timeout: 1500 }).toEqual({ toasts: true, toastsOverNotice: 0 });
}

async function openFresh(page: Page, url: string) {
  await page.addInitScript(() => { if (!sessionStorage.getItem('init')) { sessionStorage.setItem('init', '1'); localStorage.clear(); } });
  await page.goto(url);
  await expect(page.locator('#oo-consent-notice')).toBeVisible();
}

test.describe('Storage notice vs toasts (phone)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('"Opened 1 image" does not cover the notice or its OK button in Image Tools', async ({ page }) => {
    await openFresh(page, '/tools/image-tools');
    await page.locator('input[type=file]').first().setInputFiles(PHOTO);
    await expect(page.locator('#toast-container .toast', { hasText: 'Opened 1 image' })).toBeVisible();
    await expectNoticeClear(page);
    await page.locator('#oo-consent-ok').tap();
    await expect(page.locator('#oo-consent-notice')).toHaveCount(0);
    await expect.poll(() => page.locator('#toast-container').evaluate((el) => el.style.translate)).toBe('');
  });

  test('a kit toast on a quick tool sits above the notice', async ({ page }) => {
    await openFresh(page, '/tools/text-tools#json');
    await page.evaluate(async () => { const modulePath = '/assets/kit/shell.js'; const { toast } = await import(modulePath); toast('Copied JSON', { type: 'success' }); });
    await expect(page.locator('.fw-toast', { hasText: 'Copied JSON' })).toBeVisible();
    await expectNoticeClear(page);
  });
});

test('desktop: Image Tools toast does not cover the notice', async ({ page }) => {
  await openFresh(page, '/tools/image-tools');
  await page.locator('input[type=file]').first().setInputFiles(PHOTO);
  await expect(page.locator('#toast-container .toast', { hasText: 'Opened 1 image' })).toBeVisible();
  await expectNoticeClear(page);
});

test.describe('Routine notices on phones', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('legacy toasts form one centred column under the app bar, inside the gutters', async ({ page }) => {
    await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    await page.goto('/tools/text-tools#json');
    await page.evaluate(async () => {
      const modulePath = '/assets/toast.js';
      const { showToast } = await import(modulePath);
      showToast('Copied to clipboard', 'success');
      showToast('Formatted JSON (2 spaces) and sorted the keys of every object', 'info');
    });
    const toasts = page.locator('#toast-container .toast');
    await expect(toasts).toHaveCount(2);
    await expect.poll(() => toasts.evaluateAll((els) => {
      const bar = document.querySelector('.fw-appbar')!.getBoundingClientRect();
      return els.every((t) => {
        const r = t.getBoundingClientRect();
        return Math.abs(r.left + r.width / 2 - innerWidth / 2) < 2 && r.left >= 15 && r.right <= innerWidth - 15 && r.top >= bar.bottom;
      });
    })).toBe(true);
  });
});
