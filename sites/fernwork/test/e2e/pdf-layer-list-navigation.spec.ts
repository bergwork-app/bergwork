import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, openLayers, openPropertySection } from './util';

test('a dense layer list stays bounded, searches all content and reveals keyboard-selected objects', async ({ page }, info) => {
  test.setTimeout(90_000);
  const document = await PDFDocument.create();
  const sheet = document.addPage([3000, 1000]);
  const font = await document.embedFont(StandardFonts.Courier);
  for (let index = 0; index < 300; index += 1) {
    sheet.drawText(`LAYER ${String(index).padStart(3, '0')}`, {
      x: 60 + (index % 10) * 280, y: 950 - Math.floor(index / 10) * 25, size: 8, font,
    });
  }
  const fixture = info.outputPath('dense-layers.pdf');
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));
  await page.addInitScript(() => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await openLayers(page);
  const list = page.getByRole('tree', { name: 'PDF layers', exact: true });
  await expect(list).toHaveAttribute('data-layer-count', '300');
  expect(await list.locator('.oo-pdf-layer-row').count()).toBeLessThan(80);

  const query = page.getByRole('searchbox', { name: 'Find a layer' });
  await query.fill('LAYER 299');
  await expect(list).toHaveAttribute('data-layer-count', '1');
  const row = list.locator('.oo-pdf-layer-row');
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Edit PDF', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const inView = async (text: string) => {
    const target = page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`);
    await expect(target).toBeVisible();
    await expect.poll(async () => {
      const bounds = await target.boundingBox();
      const viewport = await page.locator('.oo-pdf-viewport').boundingBox();
      return Boolean(bounds && viewport && bounds.x >= viewport.x && bounds.x + bounds.width <= viewport.x + viewport.width &&
        bounds.y >= viewport.y && bounds.y + bounds.height <= viewport.y + viewport.height);
    }).toBe(true);
  };
  await inView('LAYER 299');

  // Choosing the row switched the panel to Properties; go back to the full list.
  await openLayers(page, 'Layers');
  await query.fill('');
  await expect(list).toHaveAttribute('data-layer-count', '300');
  const selectedRow = list.locator('.oo-pdf-layer-row[aria-pressed="true"]');
  await selectedRow.focus();
  await selectedRow.press('End');
  const last = list.locator('.oo-pdf-layer-item[aria-posinset="300"] .oo-pdf-layer-row');
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  // Keyboard navigation stays in Layers: the row is selected, its settings
  // live in Properties.
  await expect(last).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('tab', { name: 'Layers', exact: true })).toHaveAttribute('aria-selected', 'true');
  await inView('LAYER 000');

  // End navigates, selects and reveals the target. Enter is the explicit
  // keyboard way to its property details (Properties, unfolded); prove that an
  // active draft there survives scrolling the list.
  await last.press('Enter');
  await expect(page.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  const active = list.locator('.oo-pdf-layer-item.is-active');
  await expect(active.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-expanded', 'true');
  await expect(active.locator('.oo-pdf-layer-row')).toHaveAttribute('title', /LAYER 000/);

  await openPropertySection(active, 'Font');
  const size = active.getByLabel('Size', { exact: true });
  await size.fill('12');
  await list.evaluate(node => { node.scrollTop = 0; });
  await expect(size).toHaveValue('12');
  await size.press('Escape');
  await expect(size).toHaveValue('8');
  expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(0);
  await openLayers(page, 'Layers');
  await expect(list).toHaveAttribute('data-layer-count', '300');
  expect(await list.locator('.oo-pdf-layer-row').count()).toBeLessThan(80);
  expect(await page.locator('html').evaluate(() => globalThis.document.querySelectorAll('*').length)).toBeLessThan(5000);

  await list.evaluate(node => { node.scrollTop = 0; });
  const first = list.locator('.oo-pdf-layer-item[aria-posinset="1"] .oo-pdf-layer-row');
  await expect(first).toBeVisible();
  const firstBox = await first.boundingBox();
  const listBox = await list.boundingBox();
  expect(firstBox).toBeTruthy();
  expect(listBox).toBeTruthy();
  await page.mouse.move(firstBox!.x + 16, firstBox!.y + 18);
  await page.mouse.down();
  await page.mouse.move(firstBox!.x + 16, listBox!.y + listBox!.height - 8, { steps: 8 });
  await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(0);
  expect(errors).toEqual([]);
});
