import { expect, test } from '@playwright/test';
import { openPdfTools, switchDocument, switchTab, uploadPdf } from './util';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

test('OCR text, TXT, Copy and its status follow the source document', async ({ page }, info) => {
  test.setTimeout(180_000);
  await openPdfTools(page, 'ocr');
  await uploadPdf(page, 'text-basic.pdf');
  await uploadPdf(page, 'scanned.pdf');
  await switchTab(page, 'ocr');
  const panel = page.locator('.oo-pdf-drawer');
  await panel.getByLabel('Pages').fill('1');
  await panel.getByRole('button', { name: 'Run OCR', exact: true }).click();
  const output = panel.locator('.oo-pdf-output');
  await expect(output).toHaveValue(/\S/, { timeout: 120_000 });
  const result = await output.inputValue();
  await switchTab(page, 'security');
  await expect(panel).not.toContainText('OCR done.');
  await switchTab(page, 'ocr');
  await switchDocument(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await page.screenshot({ path: info.outputPath('other-ocr.png') });
  await expect(output).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^(Copy|TXT)$/ })).toHaveCount(0);
  await expect(panel).not.toContainText('OCR done.');
  await switchDocument(page, 'scanned.pdf');
  await expect(output).toHaveValue(result);
  await expect(panel.getByRole('button', { name: 'TXT' })).toBeEnabled();
});

test('page number results stay with the document, including on returning', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  await openPdfTools(page, 'pageNumbers');
  await uploadPdf(page, 'scanned.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  await switchTab(page, 'pageNumbers');
  await page.getByRole('button', { name: 'Add page numbers', exact: true }).click();
  const notice = page.locator('.oo-pdf-operation-notice');
  await expect(notice).toContainText('Applied to', { timeout: 30_000 });
  await switchDocument(page, 'scanned.pdf');
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('scanned.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.screenshot({ path: info.outputPath('other-numbers.png') });
  await expect(notice).toHaveCount(0);
  await switchDocument(page, 'text-basic.pdf');
  await expect(notice).toContainText('Applied to');
});

test('the Security fields do not carry a password to the next PDF', async ({ page }) => {
  await openPdfTools(page, 'security');
  await uploadPdf(page, 'scanned.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  await switchTab(page, 'security');
  const owner = page.locator('.oo-pdf-drawer').getByLabel('Owner password');
  await owner.fill('fixture-only');
  await switchDocument(page, 'scanned.pdf');
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('scanned.pdf');
  await expect(owner).toHaveValue('');
});

test('swapping the PDFs clears the old comparison', async ({ page }) => {
  await openPdfTools(page, 'compare');
  await uploadPdf(page, 'scanned.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  await switchTab(page, 'compare');
  await page.locator('#cmp-run').click();
  await expect(page.locator('#cmp-stats')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Swap documents' }).click();
  await expect(page.locator('#cmp-stats')).toHaveCount(0);
});

test('returning to a document restores its stamp texts and manual ranges', async ({ page }, info) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'scanned.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  const drawer = page.locator('.oo-pdf-drawer');
  const fields = [
    ['document', drawer.getByLabel('Range', { exact: true }), '1-2', ''],
    ['ocr', drawer.getByLabel('Pages', { exact: true }), '2', ''],
    ['pageNumbers', drawer.getByPlaceholder('{page}'), 'Page {page} / {pages}', '{page}'],
    ['watermark', drawer.getByPlaceholder('Draft'), 'Review', ''],
  ] as const;
  for (const [tool, field, value] of fields) {
    await switchTab(page, tool);
    await field.fill(value);
  }
  await switchDocument(page, 'scanned.pdf');
  for (const [tool, field, , empty] of fields) {
    await switchTab(page, tool);
    await expect(field).toHaveValue(empty);
  }
  await switchDocument(page, 'text-basic.pdf');
  for (const [tool, field, value] of fields) {
    await switchTab(page, tool);
    expect.soft(await field.inputValue(), tool).toBe(value);
  }
  await page.screenshot({ path: info.outputPath('returned.png') });
});
