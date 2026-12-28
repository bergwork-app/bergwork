import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { clickAndDownload, resetAppState } from './util';

test.describe('Utilities — Fernwork One', () => {
  test.beforeEach(async ({ page }) => resetAppState(page));

  test.describe('in a German browser', () => {
    test.use({ locale: 'de-DE' });

    test('Timestamp "Relative" is English like the rest of the page, never the browser locale (G5)', async ({ page }) => {
      await page.goto('/tools/utilities#timestamp');
      await page.locator('#ts-unix-s').fill(String(Math.floor(Date.now() / 1000) - 2 * 3600));
      await expect(page.locator('#ts-rel')).toHaveValue('2 hours ago');
      await page.locator('#ts-unix-s').fill(String(Math.floor(Date.now() / 1000) + 3 * 86400 + 600));
      await expect(page.locator('#ts-rel')).toHaveValue('in 3 days');
    });
  });

  test('QR Code Reader decodes an image dropped onto the scan area', async ({ page }) => {
    await page.goto('/tools/utilities#qr-generate');
    await page.locator('#qr-input').fill('https://example.com/dropped');
    await expect(page.locator('#qr-png')).toBeEnabled();
    const download = await clickAndDownload(page, () => page.locator('#qr-png').click(), 'utilities-fernwork-one');

    await page.evaluate(() => { window.location.hash = 'qr-scan'; });
    const transfer = await page.evaluateHandle((base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'code.png', { type: 'image/png' }));
      return data;
    }, fs.readFileSync(download.path).toString('base64'));
    await page.locator('#qr-scan-area').dispatchEvent('drop', { dataTransfer: transfer });
    await expect(page.locator('#qr-scan-output')).toHaveValue('https://example.com/dropped');
    await expect(page.locator('#qr-scan-open')).toBeEnabled();
    await expect(page.locator('#qr-scan-area')).toHaveClass(/has-content/);
  });

  test('QR options sit behind More options and keep the generator working', async ({ page }) => {
    await page.goto('/tools/utilities#qr-generate');
    await expect(page.locator('#qr-size')).toBeHidden();
    const more = page.locator('#tab-qr-generate').getByRole('button', { name: 'More options' });
    await more.click();
    await page.locator('#qr-ec').selectOption('Q');
    await expect(page.locator('#qr-status')).toContainText('EC Q');
    await expect(more).toContainText('1 changed');
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

    test('More options opens as a bottom sheet; Escape and the scrim close it and focus returns (G4)', async ({ page }) => {
      await page.goto('/tools/utilities#qr-generate');
      const more = page.locator('#tab-qr-generate').getByRole('button', { name: 'More options' });
      await more.click();
      const sheet = page.locator('#qr-more');
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveClass(/is-sheet/);
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      const box = await sheet.boundingBox();
      expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBeGreaterThanOrEqual(798);

      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(more).toBeFocused();

      await more.click();
      await expect(sheet).toBeVisible();
      await page.locator('.qt-sheet-scrim').click({ position: { x: 10, y: 10 } });
      await expect(sheet).toBeHidden();
      await expect(page.locator('.qt-sheet-scrim')).toHaveCount(0);
    });

    test('the phone sheet keeps Tab inside and turns inline when the screen gets wider', async ({ page }) => {
      await page.goto('/tools/utilities#qr-generate');
      const more = page.locator('#tab-qr-generate').getByRole('button', { name: 'More options' });
      await more.click();
      const sheet = page.locator('#qr-more');
      await expect(sheet).toHaveAttribute('role', 'dialog');
      await expect(sheet).toHaveAttribute('aria-modal', 'true');
      await page.locator('#qr-light').focus();
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#qr-more')))).toBe(true);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#qr-more')))).toBe(true);

      await page.setViewportSize({ width: 844, height: 390 });
      await expect(page.locator('.qt-sheet-scrim')).toHaveCount(0);
      await expect(sheet).toBeVisible();
      await expect(sheet).not.toHaveClass(/is-sheet/);
      await expect(sheet).toHaveAttribute('role', 'group');
      await page.locator('#qr-ec').scrollIntoViewIfNeeded();
      const hit = await page.locator('#qr-ec').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
      });
      expect(hit).toBe(true);
      await page.locator('#qr-ec').selectOption('H');
      await expect(page.locator('#qr-status')).toContainText('EC H');

      await page.setViewportSize({ width: 390, height: 800 });
      await expect(sheet).toHaveClass(/is-sheet/);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(page.locator('.qt-sheet-scrim')).toHaveCount(0);
    });

    test('Color Picker controls are at least 44 px on touch', async ({ page }) => {
      await page.goto('/tools/utilities#color');
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      // The tints and harmonies are built after the page script loads: wait for them before measuring.
      const controls = '#col-tints button, #col-harmonies button, #cp-hue, .color-slider input[type="range"]';
      await expect.poll(() => page.locator(controls).count()).toBeGreaterThan(20);
      const sizes = await page.evaluate(() => [
        ...document.querySelectorAll('#col-tints button, #col-harmonies button, #cp-hue, .color-slider input[type="range"]'),
      ].map((el) => { const r = el.getBoundingClientRect(); return { id: el.id || el.getAttribute('aria-label'), w: r.width, h: r.height }; }));
      expect(sizes.length).toBeGreaterThan(20);
      for (const size of sizes) {
        expect(size.h, String(size.id)).toBeGreaterThanOrEqual(44);
        if (size.id !== 'cp-hue' && !/^(Red|Green|Blue|Alpha|Hue|HSL saturation|Lightness)$/.test(String(size.id))) expect(size.w, String(size.id)).toBeGreaterThanOrEqual(44);
      }
    });

    test('no tool page scrolls sideways at 390 px', async ({ page }) => {
      for (const hash of ['qr-generate', 'qr-scan', 'url-cleaner', 'timestamp', 'color']) {
        await page.goto(`/tools/utilities#${hash}`);
        await expect(page.locator(`#tab-${hash}`)).toBeVisible();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, hash).toBeLessThanOrEqual(0);
      }
    });
  });
});
