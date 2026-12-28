import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

async function createFixture(path: string, text: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 300]).drawText(text);
  writeFileSync(path, await pdf.save());
}

test('primary save commands clearly distinguish the PDF and project', { tag: '@critical' }, async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('save-label.pdf');
  await createFixture(fixture, 'SAVE LABEL');
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);

  const save = page.getByRole('button', { name: 'Save PDF', exact: true });
  await expect(save).toBeVisible();
  await expect(save).toHaveText('Save');
  await page.getByRole('button', { name: 'More save options', exact: true }).click();
  const menu = page.getByRole('group', { name: 'Save options' });
  await expect(menu.getByRole('button')).toHaveText(['Save as…', 'Save as PDF/A…']);
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0);
  // The editable workspace file lives in the site Settings, next to Reset PDF workspace.
  await page.locator('#fw-more').click();
  await expect(page.getByRole('menuitem', { name: 'Save PDF workspace', exact: true })).toBeVisible();
});

test('settings can reset every open PDF and its saved recovery state', async ({ page }, testInfo) => {
  const first = testInfo.outputPath('reset-one.pdf');
  const second = testInfo.outputPath('reset-two.pdf');
  await createFixture(first, 'RESET ONE');
  await createFixture(second, 'RESET TWO');
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, first, second);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);

  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('menuitem', { name: 'Reset PDF workspace' }).click();
  await expect(page.locator('.oo-pdf-empty')).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.oo-pdf-empty')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('sessions', 'readonly');
    const count = await new Promise<number>((resolve, reject) => {
      const request = transaction.objectStore('sessions').count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return count;
  })).toBe(0);
});