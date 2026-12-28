import { expect, type CDPSession, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';

// Shared helpers for Image Tools gesture and layout specs: real touch input through CDP, the drawn view
// (`data-view` on the canvas: x, y in CSS px and scale) and the crop box (`data-crop`, image px).

export type View = { x: number; y: number; scale: number };
export type Point = { x: number; y: number };

/** A PNG with four coloured quadrants, so positions on the canvas are easy to tell apart. */
export function quadrants(width: number, height: number) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const colors = ['#e11d48', '#2563eb', '#16a34a', '#f59e0b'];
  context.fillStyle = colors[0];
  context.fillRect(0, 0, width / 2, height / 2);
  context.fillStyle = colors[1];
  context.fillRect(width / 2, 0, width / 2, height / 2);
  context.fillStyle = colors[2];
  context.fillRect(0, height / 2, width / 2, height / 2);
  context.fillStyle = colors[3];
  context.fillRect(width / 2, height / 2, width / 2, height / 2);
  return canvas.toBuffer('image/png');
}

export async function openImage(page: Page, width = 2400, height = 1600, name = 'photo.png') {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name, mimeType: 'image/png', buffer: quadrants(width, height),
  });
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
  await expect(page.locator('.oo-img-canvas')).toHaveAttribute('data-view', /./);
  await page.waitForTimeout(300);
}

export async function readView(page: Page): Promise<View> {
  const value = await page.locator('.oo-img-canvas').getAttribute('data-view');
  const [x, y, scale] = String(value).split(',').map(Number);
  return { x, y, scale };
}

export async function readCrop(page: Page) {
  const value = await page.locator('.oo-img-canvas').getAttribute('data-crop');
  if (!value) return null;
  const [x, y, w, h] = value.split(',').map(Number);
  return { x, y, w, h };
}

/** The crop box once the last pointer move has been drawn. */
export async function settledCrop(page: Page) {
  let previous = JSON.stringify(await readCrop(page));
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(50);
    const next = JSON.stringify(await readCrop(page));
    if (next === previous) return JSON.parse(next) as { x: number; y: number; w: number; h: number } | null;
    previous = next;
  }
  return JSON.parse(previous);
}

/** Wait until the drawn view stops changing (zoom/pan updates are batched per frame). */
export async function settledView(page: Page) {
  let previous = await readView(page);
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(60);
    const next = await readView(page);
    if (next.x === previous.x && next.y === previous.y && next.scale === previous.scale) return next;
    previous = next;
  }
  return previous;
}

/** Canvas-relative point → page point. */
export async function canvasOrigin(page: Page): Promise<Point> {
  const box = (await page.locator('.oo-img-canvas').boundingBox())!;
  return { x: box.x, y: box.y };
}

/** Screen (page) point of an image pixel under the current view. */
export async function screenOf(page: Page, imagePoint: Point) {
  const view = await readView(page);
  const origin = await canvasOrigin(page);
  return { x: origin.x + view.x + imagePoint.x * view.scale, y: origin.y + view.y + imagePoint.y * view.scale };
}

/** Image pixel under a page point for the given view. */
export function imageAt(view: View, origin: Point, page: Point) {
  return { x: (page.x - origin.x - view.x) / view.scale, y: (page.y - origin.y - view.y) / view.scale };
}

export async function touchSession(page: Page) {
  return page.context().newCDPSession(page);
}

export async function touchTap(client: CDPSession, at: Point) {
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y, id: 1 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

export async function touchDrag(client: CDPSession, from: Point, to: Point, steps = 10) {
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let i = 1; i <= steps; i += 1) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, id: 1 }],
    });
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Two-finger pinch: the fingers spread from startGap to endGap px while their midpoint moves by `shift`. */
export async function pinch(client: CDPSession, center: Point, startGap: number, endGap: number, shift: Point = { x: 0, y: 0 }, steps = 12) {
  const fingers = (gap: number, k: number) => [
    { x: center.x - gap / 2 + shift.x * k, y: center.y + shift.y * k, id: 1 },
    { x: center.x + gap / 2 + shift.x * k, y: center.y + shift.y * k, id: 2 },
  ];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(startGap, 0) });
  for (let i = 1; i <= steps; i += 1) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(startGap + ((endGap - startGap) * i) / steps, i / steps) });
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Page rect of the image as drawn. */
export async function imageRect(page: Page, width: number, height: number) {
  const view = await readView(page);
  const origin = await canvasOrigin(page);
  return { x: origin.x + view.x, y: origin.y + view.y, w: width * view.scale, h: height * view.scale };
}
