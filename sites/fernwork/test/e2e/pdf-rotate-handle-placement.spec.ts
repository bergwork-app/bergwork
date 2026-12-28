import { test, expect, Page, Locator } from '@playwright/test';
import { openPdfTools, uploadPdf, selectAllObjects, selectPdfTool, setSelectableType } from './util';

const centre = async (locator: Locator) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

async function rotateBy30(page: Page, object: Locator) {
  const before = await revision(page);
  const handle = object.locator('.oo-pdf-rotate-handle').first();
  await expect(handle).toBeVisible();
  await handle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(800);
}

test('the rotate handle sits 32px above the rotated top edge of source text', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await text.click();
  await rotateBy30(page, text);
  const moved = page.locator('.oo-pdf-textbox.is-selected').first();
  const [nw, ne, se, sw] = await Promise.all(['nw', 'ne', 'se', 'sw'].map(name => centre(moved.locator(`.oo-pdf-resize.${name}`))));
  const mid = { x: (nw.x + ne.x) / 2, y: (nw.y + ne.y) / 2 };
  const centroid = { x: (nw.x + ne.x + se.x + sw.x) / 4, y: (nw.y + ne.y + se.y + sw.y) / 4 };
  const length = Math.hypot(mid.x - centroid.x, mid.y - centroid.y);
  // The handle stands 32 px above the glyph box's top edge; the drawn frame and its corner handles stand 4.75 px
  // outside the glyph box (design review of wave 3b), so 27.25 px above the handles' top edge.
  const above = 32 - 4.75;
  const expected = { x: mid.x + (mid.x - centroid.x) / length * above, y: mid.y + (mid.y - centroid.y) / length * above };
  // The frame really is rotated (top edge is not horizontal).
  expect(Math.abs(ne.y - nw.y)).toBeGreaterThan(10);
  const actual = await centre(moved.locator('.oo-pdf-rotate-handle').first());
  expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(4);
});

test('the rotate handle follows a rotated drawn rectangle', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectPdfTool(page, 'Rect');
  const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.move(surface.x + 140, surface.y + 260);
  await page.mouse.down();
  await page.mouse.move(surface.x + 340, surface.y + 340, { steps: 6 });
  await page.mouse.up();
  const rect = page.locator('.oo-pdf-object.type-rect').first();
  await expect(rect).toBeVisible();
  await selectAllObjects(page);
  await rect.click();
  await rotateBy30(page, rect);
  const box = (await rect.boundingBox())!;
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const angle = Math.PI / 6;
  // The frame itself is rotated, so its own height comes from the style box.
  const frameHeight = await rect.evaluate((node: HTMLElement) => parseFloat(node.style.height));
  // Top-edge midpoint of the rectangle rotated about its centre, plus 32px along the normal.
  const expected = { x: c.x + Math.sin(angle) * (frameHeight / 2 + 32), y: c.y - Math.cos(angle) * (frameHeight / 2 + 32) };
  // Outline and corner handles turn with the shape.
  const [nw, ne] = await Promise.all(['nw', 'ne'].map(name => centre(rect.locator(`.oo-pdf-resize.${name}`))));
  expect(Math.abs(ne.y - nw.y)).toBeGreaterThan(10);
  const actual = await centre(rect.locator('.oo-pdf-rotate-handle').first());
  expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(4);
});

test('a rotated native path gets an oriented frame and handle', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const { writeFileSync } = await import('node:fs');
  const { PDFDocument, rgb } = await import('pdf-lib');
  const fixture = testInfo.outputPath('rect-path.pdf');
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawRectangle({ x: 150, y: 500, width: 220, height: 90, color: rgb(0.2, 0.5, 0.9), borderColor: rgb(0, 0, 0), borderWidth: 2 });
  writeFileSync(fixture, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await setSelectableType(page, 'Paths', true);
  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await expect(path).toBeVisible({ timeout: 30_000 });
  await path.click();
  await rotateBy30(page, page.locator('.oo-pdf-native-object.is-selected').first());
  const selected = page.locator('.oo-pdf-native-object.is-selected').first();
  const handle = selected.locator('.oo-pdf-rotate-handle').first();
  // PDFium has no rotated bounds for paths; the worker derives them from the
  // path hull and matrix, so the handle turns with the frame (30 degrees).
  await expect(handle).toHaveCSS('transform', /matrix\(0\.86/);
  const box = (await selected.boundingBox())!;
  const actual = await centre(handle);
  const uprightSpot = { x: box.x + box.width / 2, y: box.y - 32 };
  expect(Math.hypot(actual.x - uprightSpot.x, actual.y - uprightSpot.y)).toBeGreaterThan(15);
});
