import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { nativeObjects } from './support/office-drag';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

const LINE = 'Sachbearbeiter: Frau Beispiel';

async function smallTextFixture(path: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(LINE, { x: 300, y: 700, size: 7, font, color: rgb(0, 0, 0) });
  page.drawText('Telefon: +49 7000 12 3456', { x: 300, y: 691, size: 7, font, color: rgb(0, 0, 0) });
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

async function openFixture(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

const zoomPercent = async (page: Page) => Number.parseInt(await page.locator('.oo-pdf-zoom-control', { hasText: '%' }).first().innerText(), 10);

test('a small text line keeps its glyphs visible when selected and edited', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('small-text.pdf');
  await smallTextFixture(fixture);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await openFixture(page, fixture);
  const text = page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`).first();
  await text.click();
  await expect(text).toHaveClass(/is-selected/);
  await expect(text).toHaveClass(/is-flat-frame/);

  // The frame is painted outside the glyph box (it never cuts through the glyphs), 4 px left and right; above and below
  // it keeps out of the next line (9 pt pitch: is-tight-frame draws it with ::before, selection-frame-through-neighbour-
  // lines), else 4 px as well. Its handles sit on its corners, and no handle covers the text.
  const frame = await text.evaluate((node) => {
    const style = getComputedStyle(node);
    const before = getComputedStyle(node, '::before');
    const tight = node.classList.contains('is-tight-frame');
    const off = parseFloat(style.outlineOffset);
    // Gaps between the border box and the inner edge of the drawn frame line (px).
    const gaps = tight
      ? { x: -parseFloat(before.left) - parseFloat(before.borderLeftWidth) - parseFloat(style.borderLeftWidth),
          y: -parseFloat(before.top) - parseFloat(before.borderTopWidth) - parseFloat(style.borderTopWidth),
          drawn: before.borderTopStyle }
      : { x: off, y: off, drawn: style.outlineStyle };
    return { borderTop: style.borderTopWidth, borderColor: style.borderTopColor, ...gaps };
  });
  expect(frame.borderTop).toBe('1px');
  expect(frame.borderColor).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(frame.drawn).toBe('solid');
  expect(frame.x).toBeGreaterThanOrEqual(3);
  // A tight line (closer than 9 pt to its neighbours) is tinted: no top or bottom edge, the tint covers the whole glyph box.
  expect(frame.y).toBeGreaterThanOrEqual(0);
  if (await text.evaluate(node => node.classList.contains('is-tint-frame'))) {
    expect(await text.evaluate(node => getComputedStyle(node, '::before').borderTopWidth), 'no top edge over the text').toBe('0px');
  }
  const box = (await text.boundingBox())!;
  // The baseline hit target is at least 8 px high. The handles must clear the actual
  // 7 pt text. Measure it independently of the editor's frame using the PDF bounds.
  const glyph = (await nativeObjects(page)).find(obj => obj.text === LINE)!.bounds;
  const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  const ink = {
    left: surface.x + glyph.left * surface.width / 595, right: surface.x + glyph.right * surface.width / 595,
    top: surface.y + (842 - glyph.top) * surface.height / 842, bottom: surface.y + (842 - glyph.bottom) * surface.height / 842,
  };
  expect(ink.right).toBeGreaterThan(ink.left);
  expect(ink.bottom).toBeGreaterThan(ink.top);
  for (const name of ['nw', 'ne', 'se', 'sw']) {
    const handle = (await text.locator(`.oo-pdf-resize.${name}`).boundingBox())!;
    const overlapsX = handle.x < ink.right && handle.x + handle.width > ink.left;
    const overlapsY = handle.y < ink.bottom && handle.y + handle.height > ink.top;
    expect(overlapsX && overlapsY, `${name} handle covers the text`).toBe(false);
  }

  // Double-click: the editor starts at the box origin and the caret lands
  // where the user clicked, not at the start of the line.
  await page.mouse.dblclick(box.x + box.width * 0.62, box.y + box.height / 2);
  const editor = text.locator('textarea');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await expect(editor).toHaveValue(LINE);
  const editorBox = (await editor.boundingBox())!;
  expect(Math.abs(editorBox.x - box.x)).toBeLessThan(0.75);
  expect(Math.abs(editorBox.y - box.y)).toBeLessThan(0.75);
  const geometry = await editor.evaluate((node) => {
    const style = getComputedStyle(node);
    return { padding: style.paddingLeft, border: style.borderLeftWidth, caret: (node as HTMLTextAreaElement).selectionStart };
  });
  expect(geometry.padding).toBe('0px');
  expect(geometry.border).toBe('0px');
  expect(geometry.caret).toBeGreaterThan(12);
  expect(geometry.caret).toBeLessThan(24);

  // Longer text is not clipped at the frame edge while typing.
  await page.keyboard.type(' und Kollegen');
  const clipped = await editor.evaluate(node => node.scrollWidth > node.clientWidth + 1);
  expect(clipped).toBe(false);
});

test.describe('touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('editing small text on a phone zooms in and returns afterwards', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('small-text.pdf');
    await smallTextFixture(fixture);
    await openFixture(page, fixture);
    const text = page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`).first();
    await text.scrollIntoViewIfNeeded();
    const before = await zoomPercent(page);
    expect(before * 7 / 100).toBeLessThan(12);
    const box = (await text.boundingBox())!;
    const point = { x: box.x + box.width * 0.5, y: box.y + box.height / 2 };
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForTimeout(700);
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(point.x, point.y);
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => zoomPercent(page), { timeout: 15_000 }).toBeGreaterThan(before);
    const during = await zoomPercent(page);
    expect(during * 7 / 100).toBeGreaterThanOrEqual(12);
    // The zoomed frame starts inside the viewport.
    const zoomedBox = (await editor.boundingBox())!;
    expect(zoomedBox.x).toBeGreaterThanOrEqual(0);
    expect(zoomedBox.x).toBeLessThan(200);

    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => zoomPercent(page), { timeout: 15_000 }).toBe(before);
  });
});
