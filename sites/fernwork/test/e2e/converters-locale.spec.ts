import { test, expect, type Page } from '@playwright/test';
import { clickAndDownload, resetAppState } from './util';

/** The converter settings sit behind "More options" (an inline disclosure); open it once. */
async function openMoreOptions(page: Page, id: string) {
  const button = page.locator(`#${id}-more`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}


test.use({ locale: 'de-DE' });

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('detects semicolon CSV tables without changing decimal strings', async ({ page }) => {
  await page.goto('/tools/converters#table-convert');
  await page.selectOption('#tc-to', 'json');
  await page.locator('#tc-drop input[type="file"]').setInputFiles({
    name: 'preise.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([0x6e,0x61,0x6d,0x65,0x3b,0x61,0x6d,0x6f,0x75,0x6e,0x74,0x0a,0x4a,0xfc,0x72,0x67,0x65,0x6e,0x3b,0x31,0x32,0x2c,0x35,0x30]),
  });

  const result = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Convert & download' }).click(),
    'table-semicolon',
  );
  expect(JSON.parse(result.bytes.toString('utf8'))).toEqual([
    { name: 'Jürgen', amount: '12,50' },
  ]);
});

test('keeps dot decimals consistent when CSV type inference is enabled', async ({ page }) => {
  await page.goto('/tools/csv-to-json');
  await page.fill('#dc-in', 'value\n1.125');
  await openMoreOptions(page, 'dc');
  await page.check('#dc-infer-types');
  await expect(page.locator('#dc-out')).toHaveValue(/"value": 1\.125/);
  await expect(page.locator('#dc-out')).not.toHaveValue(/1125/);
});
