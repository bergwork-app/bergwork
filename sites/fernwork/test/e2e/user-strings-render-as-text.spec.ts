import { test, expect, type Page } from '@playwright/test';
import { resetAppState } from './util';

// File names and document text are attacker-controlled. Wherever they reach HTML they must
// render as literal text and never run as markup.

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwqsWQAAAABJRU5ErkJggg==',
  'base64',
);
const MARKUP = '<img src=x onerror="window.__fwXss=(window.__fwXss||0)+1">';

function trackScriptExecution(page: Page) {
  const dialogs: string[] = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  return {
    dialogs,
    fired: () => page.evaluate(() => (window as unknown as { __fwXss?: number }).__fwXss ?? 0),
  };
}

test('image converter shows a file name containing markup as plain text', async ({ page }) => {
  const xss = trackScriptExecution(page);
  await resetAppState(page);
  await page.goto('/tools/converters#image');
  const name = `${MARKUP}.png`;
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({ name, mimeType: 'image/png', buffer: ONE_PIXEL_PNG });
  const nameCell = page.locator('#img-file-list .file-item-name');
  await expect(nameCell).toHaveText(name);
  await expect(nameCell.locator('img')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await xss.fired()).toBe(0);
  expect(xss.dialogs).toEqual([]);
});
