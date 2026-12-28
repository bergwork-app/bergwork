import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openRealPdf } from './real-pdf-util';
import { openPagesPanel, MISSING_PRIVATE_PDF, privatePdf } from './util';

// On phones the tools drawer must start just below the top bar and cover
// the tool row, rulers and floating pills; nothing from the page chrome may
// bleed through it.
const SOURCE = privatePdf('tagged-report');

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('mobile tools drawer reaches the top bar and hides floating page chrome', async ({ page }) => {
  test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
  test.setTimeout(120_000);
  await openRealPdf(page, SOURCE);
  await openPagesPanel(page);
  const drawer = page.locator('.oo-pdf-drawer.is-open');
  await expect(drawer).toBeVisible();
  const drawerBox = await drawer.boundingBox();
  const topbarBox = await page.locator('.oo-pdf-topbar').boundingBox();
  expect(drawerBox && topbarBox).toBeTruthy();
  // The floating drawer keeps the chrome gap (8px) below the top bar, like the inspector.
  const gap = drawerBox!.y - (topbarBox!.y + topbarBox!.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(10);
  await expect(page.locator('.oo-pdf-page-number').first()).toBeHidden();
  await expect(page.locator('.oo-pdf-placement-options').first()).toBeHidden();
  await expect(page.locator('.oo-pdf-object-filter-bar').first()).toBeHidden();
});
