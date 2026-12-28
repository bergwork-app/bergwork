import { expect, test, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';
import { closeImagePanel, openImageAction, selectImage } from './image-tools-ui';

function textImage(text: string) {
  const canvas = createCanvas(720, 180);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000000';
  context.font = 'bold 76px sans-serif';
  context.fillText(text, 24, 118);
  return canvas.toBuffer('image/png');
}

async function openOcr(page: Page, files = [{ name: 'words.png', mimeType: 'image/png', buffer: textImage('FERNWORK') }]) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles(files);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(files.length);
  await openImageAction(page, 'OCR');
}

test.describe('Image Tools offline OCR', () => {
  test('offers exactly the language models installed in the local bundle', async ({ page }) => {
    await openOcr(page);
    await expect(page.getByLabel('Language').locator('option')).toHaveText([
      'English', 'Deutsch', 'Francais', 'Espanol', 'Italiano', 'Portugues',
    ]);
  });

  test('extracts text offline and clears the result when the active image changes', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const appOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
    const localRequests: string[] = [];
    const blockedRequests: string[] = [];
    await page.route('**/*', async (route) => {
      const url = route.request().url();
      if (new URL(url).origin !== appOrigin) {
        blockedRequests.push(url);
        await route.abort('blockedbyclient');
        return;
      }
      if (url.includes('/tools/vendor/tesseract-5.0.4/')) localRequests.push(url);
      await route.continue();
    });

    await openOcr(page, [
      { name: 'words.png', mimeType: 'image/png', buffer: textImage('FERNWORK') },
      { name: 'blank.png', mimeType: 'image/png', buffer: textImage('SECOND') },
    ]);
    await page.getByRole('button', { name: 'Extract text', exact: true }).click();
    await expect(page.locator('.oo-img-ocr-text')).toHaveValue(/FERNWORK/i, { timeout: 120_000 });
    expect(localRequests.some((url) => url.endsWith('/tesseract.esm.min.js'))).toBe(true);
    expect(localRequests.some((url) => url.endsWith('/worker.min.js'))).toBe(true);
    expect(localRequests.some((url) => url.endsWith('/lang/eng.traineddata.gz'))).toBe(true);
    expect(blockedRequests.filter((url) => /tesseract|tessdata|jsdelivr/i.test(url))).toEqual([]);

    await closeImagePanel(page);
    await selectImage(page, 1);
    await openImageAction(page, 'OCR');
    await expect(page.locator('.oo-img-ocr-text')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Download .txt' })).toBeDisabled();
  });

  test('cancels obsolete OCR so a newly selected image can run immediately', async ({ page }) => {
    test.setTimeout(150_000);
    await openOcr(page, [
      { name: 'words.png', mimeType: 'image/png', buffer: textImage('FERNWORK') },
      { name: 'second.png', mimeType: 'image/png', buffer: textImage('SECOND') },
    ]);
    await page.getByRole('button', { name: 'Extract text', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Extract text', exact: true })).toBeDisabled();

    await closeImagePanel(page);
    await selectImage(page, 1);
    await openImageAction(page, 'OCR');
    await expect(page.getByRole('button', { name: 'Extract text', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Extract text', exact: true }).click();
    await expect(page.locator('.oo-img-ocr-text')).toHaveValue(/SECOND/i, { timeout: 120_000 });
  });
});
