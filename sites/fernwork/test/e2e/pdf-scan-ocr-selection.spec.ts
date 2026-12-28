import { MISSING_PRIVATE_PDF, privatePdf } from './util';
import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openRealPdf } from './real-pdf-util';

// A phone scan (Adobe Scan) is one full-page image plus an invisible OCR text
// layer (render mode 3). Clicking a word must select that OCR text, not the
// image underneath, and the text must be labelled as invisible OCR text so the
// two stacked layers are legible to the user.
const SOURCE = privatePdf('scan-ocr');

test.use({ viewport: { width: 1440, height: 900 } });

test('a click on scanned-page OCR text selects the text, not the page image', async ({ page }) => {
  test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
  test.setTimeout(120_000);
  await openRealPdf(page, SOURCE);
  const sheet = page.locator('.oo-pdf-sheet').nth(0);
  await expect(sheet.locator('.oo-pdf-imagebox.is-full-page-object')).toHaveCount(1);
  const word = sheet.locator('.oo-pdf-textbox').nth(5);
  await expect(word).toHaveClass(/is-invisible-text/, { timeout: 15_000 });
  const box = await word.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(word).toHaveClass(/is-selected/);
  await expect(sheet.locator('.oo-pdf-imagebox.is-selected')).toHaveCount(0);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('a tap never grabs the page-sized scan; a long press selects it', async ({ page }) => {
    test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
    test.setTimeout(120_000);
    await openRealPdf(page, SOURCE);
    const sheet = page.locator('.oo-pdf-sheet').first();
    const scan = sheet.locator('.oo-pdf-imagebox.is-full-page-object');
    await expect(scan).toHaveCount(1, { timeout: 30_000 });
    const box = (await scan.boundingBox())!;
    // Top-left margin of the scan: page image only, no recognised text there.
    const point = { x: box.x + box.width * 0.06, y: box.y + box.height * 0.02 };
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForTimeout(400);
    await expect(sheet.locator('.oo-pdf-imagebox.is-selected')).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'scanned page image' })).toBeVisible();

    const cdp = await page.context().newCDPSession(page);
    const touchPoints = [{ x: Math.round(point.x), y: Math.round(point.y) }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
    await page.waitForTimeout(800);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(sheet.locator('.oo-pdf-imagebox.is-selected')).toHaveCount(1);
  });
});
