import { expect, test } from '@playwright/test';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects } from './util';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => console.error('PDF_PAGE_ERROR:', error.stack));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

test('PDF editor starts without runtime errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openPdfTools(page, 'document');
  expect(errors).toEqual([]);
});

test('select all stays on the active page and does not hijack a text editor', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await text.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await text.dblclick();
  const input = text.locator('textarea');
  await expect(input).toBeFocused();
  await input.press('ControlOrMeta+a');
  await expect(page.locator('.oo-pdf-multi-selection')).toHaveCount(0);
  expect(await input.evaluate(node => (node as HTMLTextAreaElement).selectionEnd - (node as HTMLTextAreaElement).selectionStart)).toBe('Hello World'.length);
});

test('a single text can be centered on the page with one undoable action', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await openLayers(page);
  await page.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
  await page.locator('.oo-pdf-layer-row').click();
  await openPropertySection(page.locator('.oo-pdf-layer-item.is-active'), 'Position & size');
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession.revision));
  // "Position on page" is a group of icon buttons in the layer details.
  await page.getByRole('group', { name: 'Position on page', exact: true })
    .getByRole('button', { name: 'Center horizontally on the page', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession.revision))).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  const rect = await text.boundingBox();
  const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
  expect(Math.abs(rect!.x + rect!.width / 2 - sheet!.x - sheet!.width / 2)).toBeLessThan(3);
  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'centered-text');
  expect(await extractPdfText(result.bytes)).toContain('Hello World');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession.revision))).toBe(before + 2);
});

test('original text objects can be grouped and undone without losing text', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').focus();
  await page.keyboard.press('ControlOrMeta+a');
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession.revision));
  await page.getByRole('button', { name: 'Group', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession.revision))).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.locator('.oo-pdf-multi-selection')).toHaveCount(0);
  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'grouped-text');
  expect(await extractPdfText(result.bytes)).toContain('Hello World');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession.revision))).toBe(before + 2);
  await expect(page.locator('.oo-pdf-textbox[data-source-text="Hello World"]')).toBeVisible();
});
