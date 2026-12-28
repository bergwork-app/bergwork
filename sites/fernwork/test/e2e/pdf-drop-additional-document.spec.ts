import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixturePath, openPdfTools, uploadPdf } from './util';

test('dropping a PDF onto the open editor adds and activates another document', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);

  const bytes = [...readFileSync(fixturePath('text-basic.pdf'))];
  await page.locator('.oo-pdf-shell').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle(({ bytes }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], 'second.pdf', { type: 'application/pdf' }));
      return transfer;
    }, { bytes }),
  });

  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('second.pdf');
});