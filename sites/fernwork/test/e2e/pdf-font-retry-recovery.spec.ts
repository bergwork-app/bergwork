import { expect, test } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { emptySpot, mouseClick, mouseDblclick, nativeObjects, openEveryday, pointOn, settle } from './support/everyday';
import { clickAndDownload, extractPdfText } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

test('a Writer invoice reopens after a missing glyph made the editor retry the address @critical', async ({ page }) => {
  // Synthetic Rechnung.pdf (LibreOffice Writer 26.8, author removed). The embedded subset lacks ü and ß.
  await openEveryday(page, 'recovery-invoice', { viewport: { width: 1280, height: 800 } });
  const street = (await nativeObjects(page)).find(item => item.text.includes('Markt'));
  expect(street).toBeTruthy();
  await mouseDblclick(page, await pointOn(page, street!, 0.3));
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('Mühlenstraße 27');
  await mouseClick(page, await emptySpot(page));
  await settle(page);
  await expect.poll(() => page.evaluate(async () => {
    const record = await (window as any).__fernworkPdfDebugRuntime.kernel.loadRecoveryRecord();
    return record?.entries?.map((row: any) => [row.status, !!row.commands[0].payload.fontSupplement]);
  })).toEqual([['rejected', false], ['committed', true]]);

  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.getByRole('alert', { name: 'Restored with differences' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit PDF', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const saved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'invoice-recovered');
  const text = (await extractPdfText(saved.bytes)).replace(/\s+/gu, '');
  expect(text).toContain('Mühlenstraße27');
  expect(text).not.toContain('Markt12');
});
