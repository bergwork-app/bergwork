import { expect, test, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectDrawerTool, uploadPdf } from './util';

// Corpus finding F7: after a page-structure Redo, the Redo of an edit on a
// page that is off screen was refused ("Stable binding … is not live in the
// current Page Epoch"): the editor re-inspects only visible pages after a
// history step, and a page move leaves every binding to be re-established by
// the next inspection.

function crc32(bytes: Uint8Array) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function png(width: number, height: number) {
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array([...Buffer.from(type, 'latin1'), ...data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    Buffer.from(body).copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) rows.set([40 + x * 4, 90 + y * 3, 160], y * (width * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())]);
}

async function fixture(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const image = await pdf.embedPng(png(48, 32));
  for (let index = 0; index < 14; index += 1) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`Page ${index + 1}`, { x: 72, y: 720, size: 24, font });
    if (index === 11) page.drawImage(image, { x: 150, y: 420, width: 192, height: 128 });
  }
  writeFileSync(path, await pdf.save());
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function waitForRevision(page: Page, expected: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(expected);
  await expect(page.getByRole('status').filter({ hasText: /Applying .*change|Moving page/ })).toHaveCount(0, { timeout: 30_000 });
}

const sheetOrder = (page: Page) => page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
  nodes.map(node => node.getAttribute('data-page-id')));

test('Redo of an edit on an off-screen page after a page-move Redo is applied', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const path = testInfo.outputPath('redo-after-page-move.pdf');
  await fixture(path);
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  const original = await sheetOrder(page);

  // 1. Move page 1 down (a native page-structure transaction).
  const drawer = page.locator('.oo-pdf-drawer');
  await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true }).click();
  await expect(drawer).toHaveClass(/is-open/);
  await selectDrawerTool(page, 'Pages');
  const start = await revision(page);
  await page.locator('.oo-pdf-thumb').first().click();
  await page.getByRole('button', { name: 'Move down', exact: true }).click();
  await waitForRevision(page, start + 1);
  const moved = [original[1], original[0], ...original.slice(2)];
  await expect.poll(() => sheetOrder(page)).toEqual(moved);
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();

  // 2. Nudge the image on page 12.
  const imageSheet = page.locator(`.oo-pdf-sheet[data-page-id="${original[11]}"]`);
  await imageSheet.scrollIntoViewIfNeeded();
  const image = imageSheet.locator('.oo-pdf-imagebox');
  await expect(image).toHaveCount(1, { timeout: 30_000 });
  await image.click();
  await expect(image).toHaveClass(/is-selected/);
  await image.press('ArrowRight');
  await waitForRevision(page, start + 2);

  // 3. Scroll back to the first page, so page 12 is off screen for the history steps.
  await page.keyboard.press('Escape');
  await page.locator('.oo-pdf-sheet').first().scrollIntoViewIfNeeded();
  await expect(imageSheet).not.toBeInViewport();

  const shortcut = async (keys: string, expected: number) => {
    await page.locator('.oo-pdf-viewport').evaluate(node => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press(keys);
    await waitForRevision(page, expected);
  };
  await shortcut('ControlOrMeta+z', start + 3);
  await shortcut('ControlOrMeta+z', start + 4);
  await expect.poll(() => sheetOrder(page)).toEqual(original);
  await shortcut('ControlOrMeta+Shift+z', start + 5);
  await expect.poll(() => sheetOrder(page)).toEqual(moved);
  // Before the fix this Redo was refused and the revision stayed at start + 5.
  await shortcut('ControlOrMeta+Shift+z', start + 6);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError ?? null)).toBeNull();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
});
