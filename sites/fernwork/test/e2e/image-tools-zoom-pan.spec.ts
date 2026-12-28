import { expect, test, type Browser, type Page } from '@playwright/test';
import { chooseImageTool, imagePanel } from './image-tools-ui';
import {
  canvasOrigin, imageAt, openImage, pinch, readView, screenOf, settledView, touchDrag, touchSession, touchTap,
  type View,
} from './image-tools-touch';

// The photo and the canvas around it pan and zoom as one surface (owner report 2026-10-16): Ctrl+wheel and pinch
// zoom around the cursor / the fingers, two fingers also pan, presets keep the middle of the view, double-tap
// toggles Fit, and the dot grid behind the photo is anchored to it.

const PHONE = { viewport: { width: 390, height: 664 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

async function phonePage(browser: Browser) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  return { context, page };
}

/** Darkest luminance in a 2×2 CSS px window of the canvas bitmap around a canvas-relative point. */
async function darkest(page: Page, x: number, y: number) {
  return page.locator('.oo-img-canvas').evaluate((node: HTMLCanvasElement, [cx, cy]) => {
    const dpr = node.width / node.getBoundingClientRect().width;
    const size = Math.max(2, Math.round(2 * dpr));
    const data = node.getContext('2d')!.getImageData(Math.round(cx * dpr - size / 2), Math.round(cy * dpr - size / 2), size, size).data;
    let min = 255;
    for (let i = 0; i < data.length; i += 4) min = Math.min(min, 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    return min;
  }, [x, y]);
}

/** Where the always-visible (coarse) grid dots must be for a view: multiples of a power of two in image px. */
function coarseGap(view: View) {
  return 2 ** (Math.floor(Math.log2(24 / view.scale)) + 1) * view.scale;
}

test.describe('Image Tools zoom and pan', () => {
  test('Ctrl+wheel zooms toward the cursor and the dot grid zooms with the photo', async ({ page }) => {
    await openImage(page, 300, 200);
    const origin = await canvasOrigin(page);
    const before = await settledView(page);
    // Dots sit on the image's own grid (a power of two in image px), not on a fixed 24 px screen grid.
    const expectGridOf = async (view: View) => {
      const gap = coarseGap(view);
      const dotX = view.x - gap * 3;
      const dotY = view.y + gap * 2;
      const dot = await darkest(page, dotX, dotY);
      const between = await darkest(page, dotX + gap / 4, dotY + gap / 4);
      expect(dot, `dot at gap ${gap.toFixed(2)}`).toBeLessThan(between - 12);
    };
    await expectGridOf(before);

    const cursor = { x: origin.x + before.x + 60, y: origin.y + before.y + 40 };
    const under = imageAt(before, origin, cursor);
    await page.mouse.move(cursor.x, cursor.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    const after = await settledView(page);
    expect(after.scale).toBeGreaterThan(before.scale * 1.1);
    const stillUnder = imageAt(after, origin, cursor);
    expect(Math.abs(stillUnder.x - under.x) * after.scale).toBeLessThan(1);
    expect(Math.abs(stillUnder.y - under.y) * after.scale).toBeLessThan(1);
    await expectGridOf(after);
  });

  test('in Scroll wheel mode the wheel without Ctrl pans photo and grid together', async ({ page }) => {
    await openImage(page, 300, 200);
    await page.locator('.fw-zoom__pct').click();
    await page.getByRole('radio', { name: 'Scroll' }).click();
    await page.keyboard.press('Escape');
    const before = await settledView(page);
    const box = (await page.locator('.oo-img-canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(30, 50);
    const after = await settledView(page);
    expect(after.scale).toBe(before.scale);
    expect(after.x).toBeCloseTo(before.x - 30, 0);
    expect(after.y).toBeCloseTo(before.y - 50, 0);
    const gap = coarseGap(after);
    const dot = await darkest(page, after.x - gap * 2, after.y + gap);
    const between = await darkest(page, after.x - gap * 2 + gap / 4, after.y + gap + gap / 4);
    expect(dot).toBeLessThan(between - 12);
  });

  test('panning stops before the photo leaves the screen', async ({ page, browser }) => {
    await openImage(page, 1200, 800);
    const box = (await page.locator('.oo-img-canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 12; i += 1) await page.mouse.wheel(2000, 2000);
    let view = await settledView(page);
    // Some of the photo is still on screen at the top-left corner of the stage.
    expect(view.x + 1200 * view.scale).toBeGreaterThanOrEqual(Math.min(96, 1200 * view.scale) - 1);
    expect(view.y + 800 * view.scale).toBeGreaterThanOrEqual(Math.min(96, 800 * view.scale) - 1);
    for (let i = 0; i < 24; i += 1) await page.mouse.wheel(-2000, -2000);
    view = await settledView(page);
    expect(view.x).toBeLessThanOrEqual(box.width - Math.min(96, 1200 * view.scale) + 1);
    expect(view.y).toBeLessThanOrEqual(box.height - Math.min(96, 800 * view.scale) + 1);

    // A finger flick on a phone stops the same way.
    const { context, page: phone } = await phonePage(browser);
    await openImage(phone, 1200, 800);
    await chooseImageTool(phone, 'Pan');
    const client = await touchSession(phone);
    const start = await screenOf(phone, { x: 600, y: 400 });
    await touchDrag(client, start, { x: start.x + 2000, y: start.y + 3000 }, 20);
    const flung = await settledView(phone);
    const stage = (await phone.locator('.oo-img-canvas').boundingBox())!;
    expect(flung.x).toBeLessThan(stage.width);
    expect(flung.y).toBeLessThan(stage.height);
    await context.close();
  });

  test('zoom presets and 100 % keep the middle of the view in place', async ({ page }) => {
    await openImage(page, 2400, 1600);
    const origin = await canvasOrigin(page);
    const box = (await page.locator('.oo-img-canvas').boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const before = await settledView(page);
    const under = imageAt(before, origin, middle);
    await page.getByRole('button', { name: /^\d+%$/ }).click();
    await page.getByRole('group', { name: 'Zoom presets' }).getByRole('button', { name: '200 %' }).click();
    const zoomed = await settledView(page);
    expect(zoomed.scale).toBeCloseTo(2, 5);
    const after = imageAt(zoomed, origin, middle);
    expect(Math.abs(after.x - under.x)).toBeLessThan(1);
    expect(Math.abs(after.y - under.y)).toBeLessThan(1);
    await page.getByRole('button', { name: 'Actual size' }).click();
    const actual = await settledView(page);
    expect(actual.scale).toBe(1);
    const again = imageAt(actual, origin, middle);
    expect(Math.abs(again.x - under.x)).toBeLessThan(1);
  });

  test('pinch zooms around the fingers and follows them while they move', async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    await openImage(page, 2400, 1600);
    const client = await touchSession(page);
    const origin = await canvasOrigin(page);
    const before = await settledView(page);
    const center = await screenOf(page, { x: 900, y: 700 });
    const under = imageAt(before, origin, center);
    await pinch(client, center, 80, 200, { x: 40, y: -20 });
    const after = await settledView(page);
    expect(after.scale / before.scale).toBeGreaterThan(2.3);
    expect(after.scale / before.scale).toBeLessThan(2.7);
    const end = { x: center.x + 40, y: center.y - 20 };
    const nowUnder = imageAt(after, origin, end);
    expect(Math.abs(nowUnder.x - under.x) * after.scale, 'image point stays under the fingers (x)').toBeLessThan(2);
    expect(Math.abs(nowUnder.y - under.y) * after.scale, 'image point stays under the fingers (y)').toBeLessThan(2);

    // One finger keeps panning after the other lifts.
    await touchDrag(client, end, { x: end.x - 30, y: end.y + 10 });
    const panned = await settledView(page);
    expect(panned.scale).toBe(after.scale);
    expect(panned.x).toBeCloseTo(after.x - 30, 0);
    await context.close();
  });

  test('double-tap zooms in at the tapped point and double-tap again fits', async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    await openImage(page, 2400, 1600);
    const client = await touchSession(page);
    const origin = await canvasOrigin(page);
    const fit = await settledView(page);
    const at = await screenOf(page, { x: 1800, y: 400 });
    const under = imageAt(fit, origin, at);
    await touchTap(client, at);
    await page.waitForTimeout(80);
    await touchTap(client, at);
    const zoomed = await settledView(page);
    expect(zoomed.scale).toBeGreaterThan(fit.scale * 2);
    const nowUnder = imageAt(zoomed, origin, at);
    expect(Math.abs(nowUnder.x - under.x) * zoomed.scale).toBeLessThan(1.5);
    await page.waitForTimeout(400);
    await touchTap(client, at);
    await page.waitForTimeout(80);
    await touchTap(client, at);
    const back = await settledView(page);
    expect(back.scale).toBeCloseTo(fit.scale, 5);
    await context.close();
  });

  test('two fingers never fill, sample or add text with a tap tool; a tap still does', async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    await openImage(page, 2400, 1600);
    const client = await touchSession(page);
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    const layers = page.locator('.oo-img-layer-row');

    await chooseImageTool(page, 'Fill');
    const center = await screenOf(page, { x: 600, y: 400 });
    await pinch(client, center, 60, 120);
    await page.waitForTimeout(400);
    await expect(undo).toBeDisabled();

    await chooseImageTool(page, 'Text');
    await expect(layers).toHaveCount(1);
    const target = await screenOf(page, { x: 600, y: 400 });
    await pinch(client, target, 60, 120);
    await page.waitForTimeout(300);
    await expect(layers).toHaveCount(1);
    await expect(page.locator('.oo-img-inline-text')).toHaveCount(0);

    // A one-finger drag with a tap tool pans instead of acting.
    const view = await settledView(page);
    const start = await screenOf(page, { x: 600, y: 400 });
    await touchDrag(client, start, { x: start.x + 25, y: start.y });
    expect((await settledView(page)).x).toBeCloseTo(view.x + 25, 0);
    await expect(layers).toHaveCount(1);

    const tapAt = await screenOf(page, { x: 600, y: 400 });
    await touchTap(client, tapAt);
    await expect(page.locator('.oo-img-inline-text')).toBeVisible();
    await expect(imagePanel(page)).toBeVisible();
    expect((await readView(page)).scale).toBeGreaterThan(0);
    await context.close();
  });
});
