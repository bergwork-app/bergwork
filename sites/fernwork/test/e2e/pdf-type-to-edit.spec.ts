import { test, expect } from '@playwright/test';
import { openLayers, openPdfTools, openPropertySection, uploadPdf, selectAllObjects } from './util';

test('typing on a selected text object starts editing with the typed character appended', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await expect(text).toBeVisible({ timeout: 30_000 });
  await text.click();
  await expect(text).toHaveClass(/is-selected/);
  await page.keyboard.press('Z');
  const editor = text.locator('textarea');
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue('Hello WorldZ');
  await editor.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(text).toHaveAttribute('data-current-text', 'Hello WorldZ');

  // F2 also opens the editor without changing the text.
  await text.click();
  await page.keyboard.press('F2');
  await expect(text.locator('textarea')).toHaveValue('Hello WorldZ');
  await page.keyboard.press('Escape');
});

test('a pending second click cannot redirect angle input into the selected word', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await text.click();
  await expect(text).toHaveClass(/is-selected/);
  if (!await page.locator('.oo-pdf-inspector').isVisible()) await openLayers(page);
  const item = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active');
  const row = item.locator('.oo-pdf-layer-row');
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  await openPropertySection(item.locator('.oo-pdf-layer-details'), 'Position & size');
  const angle = item.getByLabel('Angle (°)', { exact: true });
  await expect(angle).toBeVisible();

  // A second click arms the 450 ms editor timer. Move focus without a pointer
  // or key, then let that timer expire between selection and text insertion.
  await text.click();
  await angle.focus();
  await angle.selectText();
  await expect(angle).toBeFocused();
  await page.waitForTimeout(600);
  await page.keyboard.insertText('30');
  expect.soft(await angle.inputValue()).toBe('30');
  await page.keyboard.press('Enter');
  await expect(item.getByLabel('Selection angle')).toHaveText('Angle: 30°');
  await expect(text).toHaveAttribute('data-current-text', 'Hello World');

  // Without a change of focus the same second click still opens the editor.
  await text.click();
  await expect(text.locator('textarea')).toHaveValue('Hello World');
});
