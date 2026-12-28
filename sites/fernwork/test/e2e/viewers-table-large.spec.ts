import { test, expect } from '@playwright/test';

// A big CSV (the grid draws a window of rows): Find must bring a match far below that window on screen and focus it.

test('Find reaches a match near the end of a 120 000 row CSV', async ({ page }) => {
  test.setTimeout(60_000);
  const lines = ['id;Kunde;Ort'];
  for (let i = 1; i <= 120_000; i++) lines.push(`${i};Kunde ${i};${i % 2 ? 'Köln' : 'Ulm'}`);
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers#table');
  await page.locator('#sheet-file').setInputFiles({ name: 'gross.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\r\n'), 'utf8') });
  await expect(page.locator('#sheet-status')).toContainText('gross', { timeout: 30_000 });
  await page.getByRole('tab', { name: 'Review', exact: true }).click();
  await page.locator('#sheet-find').fill('Kunde 119990');
  await page.locator('#sheet-find').press('Enter');
  const match = page.locator('#tab-table .oo-sheet-cell[data-row="119989"][data-col="1"]');
  await expect(match).toBeFocused();
  await expect(match).toHaveText('Kunde 119990');
  await expect(match).toBeInViewport();
  await expect(page.locator('#sheet-active-cell')).toHaveText('B119990');
});

// Undo kept a full copy of the workbook per edit, 60 deep: about 9 MB per copy for this file, over half a gigabyte after
// sixty edits. The history now has a size budget (older steps go first, at least one undo step stays).
test('editing a 150 000 row CSV does not pile up workbook copies for undo', async ({ page }) => {
  test.setTimeout(120_000);
  const lines = ['id;Kunde;Ort;Betrag;Datum'];
  for (let i = 1; i <= 150_000; i++) lines.push(`${i};Kunde ${i} Müller;Köln;123,45;01.02.2026`);
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers#table');
  await page.locator('#sheet-file').setInputFiles({ name: 'gross.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n'), 'utf8') });
  await expect(page.locator('#sheet-status')).toContainText('gross', { timeout: 30_000 });
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize / 2 ** 20; };
  const before = await heap();
  await page.locator('#tab-table .oo-sheet-cell[data-row="2"][data-col="1"]').click();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.type(`Neu ${i}`);
    await page.keyboard.press('Enter');
  }
  await expect(page.locator('#tab-table .oo-sheet-cell[data-row="21"][data-col="1"]')).toHaveText('Neu 19');
  const growth = (await heap()) - before;
  expect(growth, `heap growth after 20 edits: ${growth.toFixed(0)} MB`).toBeLessThan(100);
  // Undo still works for the last edits.
  await page.keyboard.press('Control+z');
  await expect(page.locator('#tab-table .oo-sheet-cell[data-row="21"][data-col="1"]')).toHaveText('Kunde 22 Müller');
});
