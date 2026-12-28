import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openLayers, openPdfTools, uploadPdf, selectAllObjects, selectPdfTool } from './util';

// What a new user does in the first minute: open a file, switch to Select,
// double-click a line, draw a shape. None of it may feel broken.

async function makeFixture(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  ['A dense paragraph of small text,', 'line after line after line,', 'where handles must not hide words.']
    .forEach((line, index) => page.drawText(line, { x: 72, y: 740 - index * 12, size: 9, font }));
  writeFileSync(path, await pdf.save());
}

async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
      sessionStorage.clear();
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    } catch {}
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-reading-text')).toHaveCount(3, { timeout: 30_000 });
}

test('the first double-click after switching to Select opens the text editor', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('first-contact.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  await selectAllObjects(page);
  // No settling pause: the text index is shared with the reading layer, so the
  // edit handles exist the moment the tool changes.
  const line = page.locator('.oo-pdf-textbox[aria-label="PDF text: line after line after line,"]');
  await expect(line).toBeVisible();
  await line.dblclick();
  await expect(page.locator('.oo-pdf-shell textarea:focus')).toHaveValue('line after line after line,');
});

test('the rotate handle of a selected small line is a small mouse target 32px above the frame', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('first-contact.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  await selectAllObjects(page);
  const line = page.locator('.oo-pdf-textbox[aria-label="PDF text: where handles must not hide words."]');
  await line.click();
  const handle = line.locator('.oo-pdf-rotate-handle');
  await expect(handle).toBeVisible();
  const handleBox = (await handle.boundingBox())!;
  const lineBox = (await line.boundingBox())!;
  expect(handleBox.width).toBeLessThanOrEqual(25);
  expect(handleBox.height).toBeLessThanOrEqual(25);
  // 32px from the frame's content edge (the box has a 1px outline border).
  expect(Math.abs(lineBox.y - (handleBox.y + handleBox.height / 2) - 32)).toBeLessThanOrEqual(1.5);
  // What it still covers stays readable through it.
  const background = await handle.evaluate(node => getComputedStyle(node).backgroundColor);
  expect(background).toMatch(/\/ 0\.\d+\)|rgba\(.*, 0\.\d+\)/u);
});

test('the page does not jump when the Layers panel opens after drawing a shape', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('first-contact.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  const sheet = page.locator('.oo-pdf-sheet').first();
  const viewport = page.locator('.oo-pdf-viewport');
  const extent = () => viewport.evaluate((node: HTMLElement) => ({
    scrollWidth: node.scrollWidth,
    scrollbar: node.offsetHeight - node.clientHeight,
  }));
  const extentBefore = await extent();
  const before = (await sheet.boundingBox())!;
  await selectPdfTool(page, 'Rect');
  await page.mouse.move(before.x + 120, before.y + 300);
  await page.mouse.down();
  await page.mouse.move(before.x + 320, before.y + 400, { steps: 8 });
  await page.mouse.up();
  await openLayers(page);
  await expect(page.locator('.oo-pdf-shell.has-inspector')).toHaveCount(1);
  const after = (await sheet.boundingBox())!;
  expect(after.x).toBeCloseTo(before.x, 0);
  // Keeping the page in place must not cost a horizontal scrollbar: the page
  // area keeps its designed one-viewport margin (no extra scroll room) and no
  // scrollbar eats into the visible height. Since PDF-A18 the open panel takes
  // its width off the page area, so the visible width shrinks by the panel's
  // width while the scrollable width stays the same.
  const extentAfter = await extent();
  expect(Math.abs(extentAfter.scrollWidth - extentBefore.scrollWidth)).toBeLessThanOrEqual(1);
  expect(extentAfter.scrollbar).toBeLessThanOrEqual(1);
});
