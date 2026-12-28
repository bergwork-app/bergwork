import { MISSING_PRIVATE_PDF, privatePdf } from './util';
import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openRealPdf } from './real-pdf-util';

// A transparent survey/site plan: every page carries a /Group /Transparency and
// translucent (ca<1) fills. Editing text on such a page used to be blocked by
// the content-regeneration fidelity probe ("This page's transparency cannot be
// safely edited...") because it compared the forward+inverse round-trip
// byte-exact and PDFium re-composites a translucent region slightly differently
// on every save. The probe now tolerates that tiny, localized re-serialization
// divergence and only rejects substantial (corruption-level) change.
const SOURCE = privatePdf('transparent-plan');

test.use({ viewport: { width: 1440, height: 900 } });

const rev = (page: Page) => page.evaluate(() =>
  Number((window as any).__fernworkPdfSession?.revision || 0));
const transparencyToast = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('.toast, [role=alert]')]
    .some(n => /transparency|cannot be safely/i.test(n.textContent || '')));

test('rotating text on a transparent plan commits instead of being blocked', async ({ page }) => {
  test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
  test.setTimeout(180_000);
  await openRealPdf(page, SOURCE);
  const sheet = page.locator('.oo-pdf-sheet').nth(0);
  await sheet.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);

  let committed = 0;
  let blocked = false;
  const count = await sheet.locator('.oo-pdf-textbox').count();
  for (let i = 0; i < Math.min(count, 12) && committed < 2; i += 1) {
    const el = sheet.locator('.oo-pdf-textbox').nth(i);
    const before = await rev(page);
    await el.click({ force: true });
    await page.waitForTimeout(150);
    const handle = await el.locator('.oo-pdf-rotate-handle').boundingBox().catch(() => null);
    if (!handle) continue;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 30, handle.y + 24, { steps: 3 });
    await page.mouse.move(handle.x + 55, handle.y + 40, { steps: 3 });
    await page.mouse.up();
    await page.waitForTimeout(1200);
    if (await transparencyToast(page)) { blocked = true; break; }
    if (await rev(page) > before) committed += 1;
    await page.keyboard.press('Escape').catch(() => {});
    await page.evaluate(() => document.querySelectorAll('.toast').forEach(n => n.remove()));
  }

  expect(blocked, 'a legitimate text rotate must not be blocked as unsafe transparency').toBe(false);
  expect(committed, 'at least one transparent-page text edit should commit').toBeGreaterThan(0);
});
