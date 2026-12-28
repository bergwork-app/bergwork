// Shift on a corner handle (behaviour since the placed-image step, PDF-XChange/Acrobat/Office): it keeps the proportions
// of objects that resize freely, without Shift the corner follows the pointer freely, and a Shift press on a handle of the
// selected object keeps it selected (it used to toggle it out). One oracle each for a drawn shape, a native path and a
// turned shape, as the user meets them (rotate handle as shipped, real mouse with steps). Shift-click on a second
// object still adds it to the selection.
import { writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { test, expect, Page, Locator } from '@playwright/test';
import { openPdfTools, uploadPdf, selectAllObjects, selectPdfTool, setSelectableType } from './util';

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

/** A page with one filled rectangle path (220 × 90 pt). */
async function pathFixture(path: string) {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawRectangle({ x: 150, y: 500, width: 220, height: 90, color: rgb(0.2, 0.5, 0.9) });
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
  return path;
}

async function open(page: Page, file: string) {
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await openPdfTools(page, 'document', { realRotateHandle: true });
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}

/** Draws a rectangle with the Rect tool (page-surface coordinates) and returns to selecting. */
async function drawRect(page: Page, from: { x: number, y: number }, to: { x: number, y: number }) {
  await selectPdfTool(page, 'Rect');
  const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  const before = await revision(page);
  await page.mouse.move(surface.x + from.x, surface.y + from.y);
  await page.mouse.down();
  await page.mouse.move(surface.x + to.x, surface.y + to.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await selectAllObjects(page);
}

/** The frame's own size (unrotated: a turned frame keeps its width and height in its style box). */
const frameSize = (object: Locator) => object.evaluate((node: HTMLElement) => {
  const w = parseFloat(node.style.width); const h = parseFloat(node.style.height);
  if (w > 0 && h > 0) return { w, h };
  const r = node.getBoundingClientRect();
  return { w: r.width, h: r.height };
});
const ratio = (size: { w: number, h: number }) => size.w / size.h;

const selectedCount = (page: Page) => page.locator(
  '.oo-pdf-textbox.is-selected, .oo-pdf-imagebox.is-selected, .oo-pdf-native-object.is-selected, .oo-pdf-object.is-selected').count();

/** Presses the selected object's corner handle and pulls it by (dx, dy) on screen, with or without Shift held. */
async function pullCorner(page: Page, object: Locator, corner: string, dx: number, dy: number, shift: boolean) {
  const box = (await object.locator(`.oo-pdf-resize.${corner}`).first().boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // The pointer is what the user sees there: the handle, not a neighbour or a rotate zone.
  expect(await object.evaluate((node, [x, y]) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && node.contains(hit) && !!hit.closest('.oo-pdf-resize');
  }, [at.x, at.y]), `${corner} handle is what the pointer meets`).toBe(true);
  const before = await revision(page);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 10 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(300);
}

/** Without Shift the corner resizes freely; with Shift it keeps the proportions; the object stays the only selection. */
async function checkCorner(page: Page, object: Locator, label: string, pull = { dx: 60, dy: 6 }) {
  await expect(object).toHaveClass(/is-selected/);
  let before = await frameSize(object);
  await pullCorner(page, object, 'se', pull.dx, pull.dy, false);
  let after = await frameSize(object);
  expect(after.w, `${label}: the corner drag resized it`).toBeGreaterThan(before.w + 20);
  expect(Math.abs(ratio(after) - ratio(before)), `${label}: free without Shift (${ratio(before).toFixed(2)} → ${ratio(after).toFixed(2)})`)
    .toBeGreaterThan(0.2);
  await expect(object, `${label}: still selected after the plain corner drag`).toHaveClass(/is-selected/);

  before = after;
  await pullCorner(page, object, 'se', pull.dx, pull.dy, true);
  after = await frameSize(object);
  expect(after.w, `${label}: the Shift corner drag resized it`).toBeGreaterThan(before.w + 20);
  expect(Math.abs(ratio(after) - ratio(before)), `${label}: Shift keeps the proportions (${ratio(before).toFixed(3)} → ${ratio(after).toFixed(3)})`)
    .toBeLessThan(0.03);
  await expect(object, `${label}: still selected after the Shift press on its handle`).toHaveClass(/is-selected/);
  expect(await selectedCount(page), `${label}: the only selection`).toBe(1);
  await expect(page.locator('.oo-pdf-multi-selection')).toHaveCount(0);
}

test('a drawn shape: Shift on a corner keeps its proportions, without Shift it is free, it stays selected', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, 'text-basic.pdf');
  await drawRect(page, { x: 140, y: 260 }, { x: 340, y: 340 });
  const rect = page.locator('.oo-pdf-object.type-rect').first();
  await rect.click();
  await checkCorner(page, rect, 'shape');
  await page.screenshot({ path: test.info().outputPath('shape.png') });
});

test('a native path: Shift on a corner keeps its proportions, without Shift it is free, it stays selected', async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page, await pathFixture(info.outputPath('rect-path.pdf')));
  await selectAllObjects(page);
  await setSelectableType(page, 'Paths', true);
  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await expect(path).toBeVisible({ timeout: 30_000 });
  await path.click();
  await checkCorner(page, page.locator('.oo-pdf-native-object.is-selected').first(), 'path');
  await page.screenshot({ path: info.outputPath('path.png') });
});

test('a turned shape: Shift on a corner keeps its proportions, without Shift it is free, it stays selected', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, 'text-basic.pdf');
  await drawRect(page, { x: 140, y: 260 }, { x: 340, y: 340 });
  const rect = page.locator('.oo-pdf-object.type-rect').first();
  await rect.click();
  // Turn it by 30° with the keyboard on its rotate handle (the mouse turns it from the zones outside the corners).
  const turned = await revision(page);
  await rect.locator('.oo-pdf-rotate-handle').first().focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(turned);
  await page.waitForTimeout(800);
  const corner = async (name: string) => {
    const b = (await rect.locator(`.oo-pdf-resize.${name}`).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const [nw, ne] = [await corner('nw'), await corner('ne')];
  expect(Math.abs(ne.y - nw.y), 'the frame is turned').toBeGreaterThan(10);
  const angle = Math.atan2(ne.y - nw.y, ne.x - nw.x);
  // Pull the bottom-right corner along the frame's own width axis, a little across it: free changes the ratio a lot.
  const pull = { dx: Math.cos(angle) * 60 - Math.sin(angle) * 6, dy: Math.sin(angle) * 60 + Math.cos(angle) * 6 };
  await checkCorner(page, rect, 'turned shape', pull);
  // Still turned after both drags.
  const [nw2, ne2] = [await corner('nw'), await corner('ne')];
  expect(Math.abs(Math.atan2(ne2.y - nw2.y, ne2.x - nw2.x) - angle), 'the angle is kept').toBeLessThan(0.02);
  await page.screenshot({ path: test.info().outputPath('turned.png') });
});

test('Shift-click on a second object still adds it to the selection', async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page, await pathFixture(info.outputPath('rect-path.pdf')));
  await drawRect(page, { x: 140, y: 420 }, { x: 300, y: 500 });
  await setSelectableType(page, 'Paths', true);
  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  const rect = page.locator('.oo-pdf-object.type-rect').first();
  await expect(path).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await path.click();
  await expect(path).toHaveClass(/is-selected/);
  const box = (await rect.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await expect(path).toHaveClass(/is-selected/);
  await expect(rect).toHaveClass(/is-selected/);
  expect(await selectedCount(page)).toBe(2);
  await page.screenshot({ path: info.outputPath('shift-click.png') });
});
