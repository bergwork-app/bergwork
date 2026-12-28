import { test, expect } from '@playwright/test';

test.describe('Viewers CSV import', () => {
  test('detects Windows-1252 and semicolons while preserving umlauts', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    const source = Buffer.from('Name;City;Amount\r\nJürgen;Köln;12,50\r\nAnaïs;München;3,25\r\n', 'latin1');
    await page.locator('#sheet-file').setInputFiles({ name: 'customers.csv', mimeType: 'text/csv', buffer: source });
    await expect(page.getByRole('status').filter({ hasText: 'Workbook opened' })).toBeVisible();
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('Jürgen');
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="2"]')).toHaveText('12,50');
    await expect(page.locator('#sheet-status')).toContainText('semicolon · Windows-1252');
  });

  test('keeps a large CSV responsive with a virtualized table body', async ({ page }) => {
    test.setTimeout(30_000);
    const lines = ['id;name;value'];
    for (let i = 0; i < 100_500; i++) lines.push(`${i};Row ${i};${i},25`);
    await page.goto('/tools/viewers#table');
    await page.locator('#sheet-file').setInputFiles({ name: 'large.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) });
    const formattedCellCount = await page.evaluate(() => (301_500).toLocaleString());
    await expect(page.locator('#sheet-status')).toContainText(`${formattedCellCount} cells`, { timeout: 20_000 });
    await expect(page.locator('.oo-sheet-virtual-spacer')).toHaveCount(1);
    expect(await page.locator('.oo-sheet-cell').count()).toBeLessThan(1000);
    await page.locator('#sheet-wrap').evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
    await expect(page.locator('.oo-sheet-cell[data-row="100499"][data-col="1"]')).toHaveText('Row 100499');
  });
});
