import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

test('the most recently selected workbook wins when an earlier read finishes late', async ({ page }) => {
  await resetAppState(page);
  await page.addInitScript(() => {
    const NativeFileReader = window.FileReader;
    class DelayedFileReader {
      result: string | ArrayBuffer | null = null;
      error: DOMException | null = null;
      onload: ((event: ProgressEvent<FileReader>) => void) | null = null;
      onerror: ((event: ProgressEvent<FileReader>) => void) | null = null;

      readAsText(file: Blob) { this.read(file, 'readAsText'); }

      private read(file: Blob, method: 'readAsText') {
        const reader = new NativeFileReader();
        reader.onload = () => {
          window.setTimeout(() => {
            this.result = reader.result;
            this.onload?.call(this as unknown as FileReader, new ProgressEvent('load') as ProgressEvent<FileReader>);
          }, (file as File).name.startsWith('slow-') ? 300 : 0);
        };
        reader.onerror = () => {
          this.error = reader.error;
          this.onerror?.call(this as unknown as FileReader, new ProgressEvent('error') as ProgressEvent<FileReader>);
        };
        reader[method](file);
      }
    }
    Object.defineProperty(window, 'FileReader', { configurable: true, value: DelayedFileReader });
  });
  await page.goto('/tools/viewers#table');

  const snapshot = (value: string) => Buffer.from(JSON.stringify({
    type: 'fernwork-sheet',
    version: 2,
    sheets: [{ name: 'Sheet1', headers: ['Value'], rows: [[value]] }],
  }));
  await page.locator('#sheet-file').setInputFiles({ name: 'slow-old.json', mimeType: 'application/json', buffer: snapshot('Old slow workbook') });
  await page.locator('#sheet-file').setInputFiles({ name: 'latest.json', mimeType: 'application/json', buffer: snapshot('Latest fast workbook') });

  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('Latest fast workbook');
  await page.waitForTimeout(450);
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('Latest fast workbook');
  await expect(page.locator('#sheet-status')).toContainText('latest');
});
