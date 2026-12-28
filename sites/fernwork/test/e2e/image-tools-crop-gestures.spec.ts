import { expect, test, type Browser, type Page } from '@playwright/test';
import { imagePanel, openImageMode } from './image-tools-ui';
import {
  openImage, pinch, readView, screenOf, settledCrop as readCrop, settledView, touchDrag, touchSession, touchTap,
} from './image-tools-touch';

// Crop must behave like a photo editor on touch and with a mouse (owner report 2026-10-16): only a drag inside
// the box moves it, handles and edges resize it, a tap or click outside never changes it, and on touch one
// finger outside the box pans while two fingers zoom.

const PHONE = { viewport: { width: 390, height: 664 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const W = 2400;
const H = 1600;

async function phonePage(browser: Browser) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  return { context, page };
}

async function startCrop(page: Page, ratio = 'free') {
  const panel = await openImageMode(page, 'Edit');
  await panel.getByRole('button', { name: 'Crop', exact: true }).click();
  await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-crop/);
  // On a phone the sheet collapses for cropping; open it for the ratio and collapse it again.
  const showOptions = panel.getByRole('button', { name: 'Show options' });
  const collapsed = await showOptions.isVisible();
  if (collapsed) await showOptions.click();
  await panel.getByLabel('Tool options').getByText('Ratio').locator('..').locator('select').selectOption(ratio);
  if (collapsed) await panel.getByRole('button', { name: 'Collapse panel' }).click();
  await expect(page.locator('.oo-img-canvas')).toHaveAttribute('data-crop', /./);
  await page.waitForTimeout(200);
  return panel;
}

test.describe('Image Tools crop gestures', () => {
  test('touch: taps inside, outside the box or beside the image never change the crop box', async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    await openImage(page, W, H);
    await startCrop(page);
    const before = await readCrop(page);
    expect(before).toEqual({ x: 240, y: 160, w: 1920, h: 1280 });
    const client = await touchSession(page);

    const onImageOutsideBox = await screenOf(page, { x: 30, y: H / 2 });
    await touchTap(client, onImageOutsideBox);
    await page.waitForTimeout(150);
    expect(await readCrop(page), 'tap on the image outside the box').toEqual(before);

    const insideBox = await screenOf(page, { x: W / 2, y: H / 2 });
    await touchTap(client, insideBox);
    await page.waitForTimeout(150);
    expect(await readCrop(page), 'tap inside the box').toEqual(before);

    const aboveImage = await screenOf(page, { x: W / 2, y: -60 });
    await touchTap(client, aboveImage);
    await page.waitForTimeout(150);
    expect(await readCrop(page), 'tap beside the image').toEqual(before);
    await context.close();
  });

  test('touch: dragging inside moves the box, edges and corners resize it', async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    await openImage(page, W, H);
    await startCrop(page);
    const client = await touchSession(page);
    const { scale } = await settledView(page);
    const tolerance = 1.5 / scale;

    const start = (await readCrop(page))!;
    const center = await screenOf(page, { x: W / 2, y: H / 2 });
    await touchDrag(client, center, { x: center.x + 20, y: center.y + 12 });
    const moved = (await readCrop(page))!;
    expect(Math.abs(moved.x - (start.x + 20 / scale))).toBeLessThanOrEqual(tolerance);
    expect(Math.abs(moved.y - (start.y + 12 / scale))).toBeLessThanOrEqual(tolerance);
    expect(moved.w).toBe(start.w);
    expect(moved.h).toBe(start.h);

    // The middle of the right edge (between the handles) is a resize target for a finger.
    const rightEdge = await screenOf(page, { x: moved.x + moved.w, y: moved.y + moved.h * 0.3 });
    await touchDrag(client, { x: rightEdge.x - 4, y: rightEdge.y }, { x: rightEdge.x - 34, y: rightEdge.y });
    const narrower = (await readCrop(page))!;
    expect(narrower.x).toBe(moved.x);
    expect(narrower.y).toBe(moved.y);
    expect(narrower.h).toBe(moved.h);
    expect(Math.abs(narrower.w - (moved.w - 30 / scale))).toBeLessThanOrEqual(tolerance);

    const corner = await screenOf(page, { x: narrower.x, y: narrower.y + narrower.h });
    await touchDrag(client, { x: corner.x + 6, y: corner.y - 6 }, { x: corner.x + 26, y: corner.y - 16 });
    const smaller = (await readCrop(page))!;
    expect(Math.abs(smaller.x - (narrower.x + 20 / scale))).toBeLessThanOrEqual(tolerance);
    expect(Math.abs(smaller.h - (narrower.h - 10 / scale))).toBeLessThanOrEqual(tolerance);
    expect(smaller.y).toBe(narrower.y);
    await context.close();
  });

  test('touch: one finger outside the box pans, two fingers zoom, and neither moves the box', async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    await openImage(page, W, H);
    await startCrop(page);
    const client = await touchSession(page);
    const before = await readCrop(page);
    const view = await settledView(page);

    const outside = await screenOf(page, { x: 30, y: H / 2 });
    await touchDrag(client, outside, { x: outside.x + 30, y: outside.y + 20 });
    const panned = await settledView(page);
    expect(panned.x).toBeCloseTo(view.x + 30, 0);
    expect(panned.y).toBeCloseTo(view.y + 20, 0);
    expect(panned.scale).toBe(view.scale);
    expect(await readCrop(page)).toEqual(before);

    // The first finger lands inside the box: the pinch must not drag it.
    const center = await screenOf(page, { x: W / 2, y: H / 2 });
    await pinch(client, center, 60, 140);
    const zoomed = await settledView(page);
    expect(zoomed.scale).toBeGreaterThan(panned.scale * 1.8);
    expect(await readCrop(page)).toEqual(before);
    await expect(imagePanel(page)).toBeVisible();
    await context.close();
  });

  test('mouse: a click outside the box does nothing, a drag outside draws a new box', async ({ page }) => {
    await openImage(page, W, H);
    await startCrop(page);
    const before = (await readCrop(page))!;
    const { scale } = await settledView(page);

    const outside = await screenOf(page, { x: 60, y: H / 2 });
    await page.mouse.click(outside.x, outside.y);
    await page.waitForTimeout(150);
    expect(await readCrop(page)).toEqual(before);

    const from = await screenOf(page, { x: 60, y: 60 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 50, from.y + 40, { steps: 6 });
    await page.mouse.move(from.x + 100, from.y + 80, { steps: 6 });
    await page.mouse.up();
    const drawn = (await readCrop(page))!;
    expect(Math.abs(drawn.x - 60)).toBeLessThanOrEqual(1.5 / scale);
    expect(Math.abs(drawn.y - 60)).toBeLessThanOrEqual(1.5 / scale);
    expect(Math.abs(drawn.w - 100 / scale)).toBeLessThanOrEqual(1.5 / scale);
    expect(Math.abs(drawn.h - 80 / scale)).toBeLessThanOrEqual(1.5 / scale);

    // Dragging inside the new box moves it instead of starting another one.
    const inside = await screenOf(page, { x: drawn.x + drawn.w / 2, y: drawn.y + drawn.h / 2 });
    await page.mouse.move(inside.x, inside.y);
    await page.mouse.down();
    await page.mouse.move(inside.x + 40, inside.y + 30, { steps: 8 });
    await page.mouse.up();
    const moved = (await readCrop(page))!;
    expect(moved.w).toBe(drawn.w);
    expect(moved.h).toBe(drawn.h);
    expect(Math.abs(moved.x - (drawn.x + 40 / scale))).toBeLessThanOrEqual(1.5 / scale);
    expect((await readView(page)).scale).toBe(scale);
  });
});
