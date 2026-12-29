import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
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

test('sideways phone: document tools leave room to draw a signature and reach the comparison fields', async ({ page }, info) => {
  await page.setViewportSize({ width: 800, height: 360 });
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText('Agreement');
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
    name: 'agreement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  const drawer = page.locator('.oo-pdf-drawer.is-open');
  await page.getByRole('button', { name: 'Document tools', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Sign', exact: true }).tap();
  const draw = drawer.getByRole('button', { name: 'Draw', exact: true });
  await draw.scrollIntoViewIfNeeded();
  await expect(draw).toBeInViewport({ ratio: 0.99 });
  await page.screenshot({ path: info.outputPath('sign.png') });
  await draw.tap();
  await expect(page.getByRole('dialog', { name: 'Draw signature' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 606, height: 256 });
  await page.getByRole('button', { name: 'Document tools', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Compare', exact: true }).tap();
  for (const label of ['Left', 'Right']) {
    const field = drawer.getByLabel(label, { exact: true });
    await field.scrollIntoViewIfNeeded();
    await expect(field).toBeInViewport({ ratio: 0.99 });
  }
  const action = drawer.locator('.oo-pdf-drawer-foot').getByRole('button', { name: 'Compare', exact: true });
  await action.scrollIntoViewIfNeeded();
  await expect(action).toBeInViewport({ ratio: 0.99 });
});
