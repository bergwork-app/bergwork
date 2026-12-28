import { MISSING_PRIVATE_PDF, privatePdf } from './util';
import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openRealPdf } from './real-pdf-util';

// tagged-report embeds subset Calibri faces and Aptos. Typing a glyph a
// subset lacks must not stop the user: the bundled metric-compatible Carlito
// face is embedded automatically and the edit lands. The editor preview must
// use Carlito for Calibri runs (same advance widths); for a font without a
// metric twin (Aptos) the preview is fitted to the native run width instead
// of spilling out of its frame.
const SOURCE = privatePdf('tagged-report');
test.use({ viewport: { width: 1440, height: 900 } });
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

test('subset Calibri: preview uses Carlito and a missing glyph auto-embeds it', async ({ page }) => {
  test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
  test.setTimeout(180_000);
  await openRealPdf(page, SOURCE);
  const run = page.locator('.oo-pdf-textbox[data-embedded-font*="Calibri"]').first();
  await expect(run).toBeAttached({ timeout: 30_000 });
  await run.scrollIntoViewIfNeeded();
  await expect.poll(() => run.evaluate(node => getComputedStyle(node).fontFamily), { timeout: 15_000 })
    .toMatch(/FernworkLibrary_carlito/);
  await run.click();
  await run.dblclick();
  const editor = run.locator('textarea');
  await expect(editor).toBeVisible();
  const before = await revision(page);
  await editor.press('End');
  await editor.type('w');
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-session-notice', { hasText: 'Choose a font' })).toHaveCount(0);
});

test('a font without a metric twin (Aptos) gets a width-fitted preview', async ({ page }) => {
  test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
  await openRealPdf(page, SOURCE);
  const run = page.locator('.oo-pdf-textbox[data-embedded-font*="Aptos"][data-source-text*="Maurer"]').first();
  await expect(run).toBeAttached({ timeout: 30_000 });
  const spacing = await run.evaluate(node => getComputedStyle(node).letterSpacing);
  expect(spacing).not.toBe('normal');
  // The fitted preview must end inside its frame: a hidden probe with the
  // same style must not be wider than the box.
  const fits = await run.evaluate(node => {
    const probe = document.createElement('span');
    const cs = getComputedStyle(node);
    probe.textContent = node.getAttribute('data-source-text') || '';
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
    document.body.appendChild(probe);
    const width = probe.getBoundingClientRect().width; probe.remove();
    return { width, box: node.getBoundingClientRect().width };
  });
  expect(fits.width).toBeLessThanOrEqual(fits.box * 1.03);
});
