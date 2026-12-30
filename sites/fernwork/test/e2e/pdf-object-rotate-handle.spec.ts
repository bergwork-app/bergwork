import { expect, Page, test } from '@playwright/test';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects, rotatePage } from './util';
import { resolve } from 'node:path';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
});

test('text rotation handle is keyboard accessible, commits once, undoes, exports and survives reopen', async ({ page }) => {
  test.setTimeout(120_000);
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await text.focus();
  const handle = text.getByRole('button', { name: 'Rotate PDF text' });
  await expect(handle).toBeVisible();
  // A mouse gets the small handle; the 44px target is kept for touch
  // (see pdf-first-contact-polish.spec.ts).
  await expect(handle).toHaveCSS('width', '24px');
  const before = await revision(page);
  await handle.press('Shift+ArrowRight');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'rotated-text.pdf');
  expect(await extractPdfText(download.bytes)).toContain('Hello World');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 2);
  await expect(text).toHaveClass(/is-selected/);
  await expect(handle).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 3);
  await expect(text).toHaveClass(/is-selected/);
  await expect(handle).toBeVisible();
  await handle.press('ArrowLeft');
  await expect.poll(() => revision(page)).toBe(before + 4);
  const continued = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'rotated-text-history-continued.pdf');
  expect(await extractPdfText(continued.bytes)).toContain('Hello World');
  await uploadPdf(page, continued.path);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  // The handles follow the page text index; wait for it instead of sampling once.
  await expect(page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').first()).toBeVisible({ timeout: 30_000 });
});

test('synthetic pointer-cancellation handler restores the DOM draft without a commit', async ({ page }) => {
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await text.focus();
  const handle = text.getByRole('button', { name: 'Rotate PDF text' });
  const before = await revision(page);
  const box = await handle.boundingBox();
  if (!box) throw new Error('Rotation handle has no bounds.');
  await handle.dispatchEvent('pointerdown', { pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: box.x + 22, clientY: box.y + 22, button: 0 });
  await handle.dispatchEvent('pointermove', { pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: box.x + 60, clientY: box.y + 60 });
  await handle.dispatchEvent('pointercancel', { pointerId: 41, pointerType: 'touch', isPrimary: true });
  expect(await revision(page)).toBe(before);
  await expect(text).not.toHaveAttribute('data-interaction-draft', 'active');
});

for (const pageAngle of [0, 90]) {
  for (const kind of ['text', 'image', 'path'] as const) {
    test(`absolute angle accepts negative and repeated values for ${kind} on ${pageAngle} degree page`, async ({ page }) => {
      test.setTimeout(120_000);
      if (kind !== 'text') {
        await uploadPdf(page, resolve('test/fixtures/ux-audit-objects.pdf'));
        await selectAllObjects(page);
      }
      if (pageAngle) {
        const beforePage = await revision(page);
        await rotatePage(page, 'right');
        await expect.poll(() => revision(page)).toBe(beforePage + 1);
      }
      const object = page.locator(kind === 'text' ? '.oo-pdf-textbox' : kind === 'image' ? '.oo-pdf-imagebox' : '.oo-pdf-native-object.type-path').first();
      await object.click();
      // The revision can precede the rotated page's hit test. Opening the panel before
      // the click has selected its object opens Layers instead of Properties.
      await expect(object).toHaveAttribute('aria-pressed', 'true');
      await openLayers(page);
      await openPropertySection(page.locator('.oo-pdf-layer-item.is-active'), 'Position & size');
      const input = page.getByLabel('Angle (°)').last();
      await expect(input).toBeVisible();
      const before = await revision(page);
      await input.fill('-30'); await input.press('Enter');
      await expect.poll(() => revision(page)).toBe(before + 1);
      await input.fill('45'); await input.press('Enter');
      await expect.poll(() => revision(page)).toBe(before + 2);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(() => revision(page)).toBe(before + 3);
      await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `absolute-angle-${kind}-${pageAngle}.pdf`);
    });
  }
}
