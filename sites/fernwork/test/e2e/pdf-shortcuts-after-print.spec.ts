// After printing, every shortcut was dead until the next click: the hidden print frame kept the focus, also after Cancel in the preview, and
// each print left one more frame (click test 2026-12-26). `print` is replaced: a test browser shows no dialog and never sends afterprint.
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools } from './util';

test.setTimeout(120_000);

const printed = (page: Page) => page.evaluate(() => (window as any).__printed || 0);
const frames = (page: Page) => page.locator('iframe[aria-hidden="true"]');

test('the shortcuts work right after printing, and three prints leave one frame', async ({ page }) => {
  await page.addInitScript(() => { window.print = () => { (window.top as any).__printed = ((window.top as any).__printed || 0) + 1; }; });
  const made = await PDFDocument.create(), sheet = made.addPage([400, 300]);
  sheet.drawText('Druckprobe', { x: 60, y: 200, size: 18, font: await made.embedFont(StandardFonts.Helvetica) });
  await openPdfTools(page, 'document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({ name: 'druck.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await made.save()) });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  const find = page.getByRole('searchbox', { name: 'Find in PDF' });
  for (let time = 1; time <= 3; time += 1) {
    await page.keyboard.press('Control+p');
    await expect.poll(() => printed(page), { timeout: 30_000 }).toBe(time);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
    await expect(frames(page), 'the preview may still show it, an older one is gone').toHaveCount(1);
    await page.keyboard.press('Control+f');
    await expect(find).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(find).toHaveCount(0);
  }
});
