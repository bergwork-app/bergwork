import { test, expect } from '@playwright/test';
import { clickAndDownload, openPdfJsNodeDocument, openPdfTools, uploadPdf, selectPdfTool } from './util';

// A text box typed with the Text tool must not jump when it commits: the
// native first baseline has to sit where the editor showed the first line
// (top-aligned, one font size below the frame top), not on the frame bottom.
test('created text commits its first baseline where the editor showed it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectPdfTool(page, 'Text');
  const sheet = page.locator('.oo-pdf-sheet').first();
  const sheetBox = (await sheet.boundingBox())!;
  await page.mouse.click(sheetBox.x + sheetBox.width * 0.3, sheetBox.y + sheetBox.height * 0.5);
  const editor = page.locator('.oo-pdf-viewport textarea').first();
  await expect(editor).toBeVisible();
  await page.keyboard.type('Neuer Text Zeile');
  // Opening the editor can scroll the viewport; measure both at the same time.
  const editorTop = (await editor.boundingBox())!.y - (await sheet.boundingBox())!.y;
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
    .toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const host = page.getByRole('button', { name: 'Text: Neuer Text Zeile', exact: true }).first();
  const hostBox = (await host.boundingBox())!;
  // Measure the sheet again: committing may have scrolled the viewport.
  const committedSheetBox = (await sheet.boundingBox())!;
  expect(Math.abs((hostBox.y - committedSheetBox.y) - editorTop)).toBeLessThan(1.5);

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'created-text-baseline');
  const pdf = await openPdfJsNodeDocument(exported.bytes);
  try {
    const first = await pdf.getPage(1);
    const [, , , pageHeight] = first.view;
    const scale = committedSheetBox.width / first.view[2];
    const item = ((await first.getTextContent()).items as any[]).find(entry => String(entry.str).includes('Neuer Text'));
    expect(item).toBeTruthy();
    const fontSize = Math.hypot(item.transform[2], item.transform[3]);
    const frameTopPt = pageHeight - (hostBox.y - committedSheetBox.y) / scale;
    const baselinePt = item.transform[5];
    // First baseline one font size below the frame top, matching the editor.
    expect(frameTopPt - baselinePt).toBeGreaterThan(fontSize * 0.85);
    expect(frameTopPt - baselinePt).toBeLessThan(fontSize * 1.15);
  } finally { await pdf.destroy(); }
});
