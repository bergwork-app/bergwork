import { expect, test, type Page } from '@playwright/test';
import {
  fixturePath,
  openPdfTools,
  selectAllObjects,
  switchTab,
  uploadPdf,
  validatePdfWithExternalReaders,
  validatePdfWithRequiredQpdf,
} from './util';

async function resetAndOpen(page: Page, fixture = 'text-basic.pdf') {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
}

async function appendProtectedFixture(page: Page, expectedPages: number) {
  await switchTab(page, 'document');
  const grid = page.locator('.oo-pdf-thumb-grid');
  await grid.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const addDialog = page.getByRole('dialog', { name: 'Add pages' });
  const chooser = page.waitForEvent('filechooser');
  await addDialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(fixturePath('encrypted.pdf'));
  const passwordDialog = page.getByRole('dialog', { name: 'Password required' });
  await expect(passwordDialog).toBeVisible();
  await passwordDialog.getByLabel('Password').fill('test123');
  await passwordDialog.getByRole('button', { name: 'Open PDF' }).click();
  await expect(passwordDialog).toBeHidden({ timeout: 30_000 });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(expectedPages, { timeout: 30_000 });
}

test('protected append after a native edit preserves the edit and remains exportable', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await resetAndOpen(page, 'true-edit-vector-logo.pdf');

  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await expect(path).toBeVisible();
  await path.focus();
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.keyboard.press('ArrowRight');
  await expect.poll(
    () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 30_000, intervals: [400, 600] },
  ).toBe(before + 1);

  await appendProtectedFixture(page, 3);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  const downloadPromise = page.waitForEvent('download', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/u);
  const output = testInfo.outputPath('protected-native-append.pdf');
  await download.saveAs(output);
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
  expect(validatePdfWithExternalReaders(output).length).toBeGreaterThan(0);
});

test('page reordering does not require a history-destroying consolidation before the next edit', async ({ page }) => {
  test.setTimeout(90_000);
  await resetAndOpen(page);
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Move down', exact: true }).click();

  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 10_000 },
  );
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox, .oo-pdf-native-object').first()).toBeVisible();
});
