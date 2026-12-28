import { expect, test } from '@playwright/test';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects } from './util';

test('Layers native text Escape cancels the DOM draft before blur and immediate export', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await openLayers(page);
  await page.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
  await page.locator('.oo-pdf-layer-row').click();
  await openPropertySection(page.locator('.oo-pdf-layer-item.is-active'), 'Text');
  const input = page.locator('.oo-pdf-layer-details textarea').first();
  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const before = await revision();
  await input.focus();
  await input.press('Tab');
  expect(await revision()).toBe(before);
  await input.fill('CANCELLED NATIVE DRAFT');
  await input.press('Escape');
  await expect(input).toHaveValue('Hello World');
  expect(await revision()).toBe(before);
  const cancelled = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'layers-native-text-escape.pdf');
  expect(await extractPdfText(cancelled.bytes)).toContain('Hello World');
  expect(await extractPdfText(cancelled.bytes)).not.toContain('CANCELLED NATIVE DRAFT');
  expect(await revision()).toBe(before);
  await input.fill('NEXT VALID EDIT');
  await input.press('Tab');
  await expect.poll(revision).toBe(before + 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(revision).toBe(before + 2);
  const undone = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'layers-native-text-after-undo.pdf');
  expect(await extractPdfText(undone.bytes)).toContain('Hello World');
  expect(await extractPdfText(undone.bytes)).not.toContain('CANCELLED NATIVE DRAFT');
});

test('editing a searched text keeps focus, commits all input, and new queries still filter', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await openLayers(page);
  const search = page.getByRole('searchbox', { name: 'Find a layer' });
  await search.fill('Hello World');
  await page.locator('.oo-pdf-layer-row').click();
  await openPropertySection(page.locator('.oo-pdf-layer-item.is-active'), 'Text');
  const input = page.locator('.oo-pdf-layer-details textarea').first();
  await input.focus();
  await input.press('ControlOrMeta+a');
  await input.pressSequentially('Replacement text', { delay: 20 });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Replacement text');
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await input.press('Tab');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'filtered-text');
  const text = await extractPdfText(result.bytes);
  expect(text).toContain('Replacement text');
  expect(text).not.toContain('Hello World');
  // Choosing the row switched the panel to Properties; the search lives in Layers.
  await openLayers(page, 'Layers');
  await search.fill('nothing matches this layer');
  await expect(page.locator('.oo-pdf-layer-row')).toHaveCount(0);
  await search.fill('Replacement text');
  await expect(page.locator('.oo-pdf-layer-row')).toHaveCount(1);
});
