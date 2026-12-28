import { expect, test } from '@playwright/test';
import { openLayers, openPdfTools, selectAllObjects, uploadPdf } from './util';

test('a newly grouped native Form supports opacity and rotation edits', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').focus();
  await page.keyboard.press('ControlOrMeta+a');

  let revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
  await page.getByRole('button', { name: 'Group', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision)))
    .toBe(revision + 1);

  await openLayers(page, 'Layers');
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  const group = inspector.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  await expect(group.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');

  await openLayers(page, 'Properties');
  const properties = inspector.locator('.oo-pdf-layer-details').first();
  revision += 1;
  const opacity = properties.getByLabel('Opacity', { exact: true });
  await opacity.fill('0.5');
  await opacity.press('Tab');
  await expect.poll(() => page.evaluate(() => ({
    revision: Number((window as any).__fernworkPdfSession?.revision),
    error: (window as any).__fernworkLastLivePdfError || '',
  }))).toEqual({ revision: revision + 1, error: '' });

  revision += 1;
  await properties.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision)))
    .toBe(revision + 1);
  await expect(page.getByText(/native object descriptor is required|could not be uniquely bound/i)).toHaveCount(0);
});