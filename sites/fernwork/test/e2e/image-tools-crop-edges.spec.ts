import { expect, test, type Page } from '@playwright/test';
import { openImageMode } from './image-tools-ui';
import { openImage, screenOf, settledCrop, settledView, type Point } from './image-tools-touch';

// Crop box at the image border (owner report 2026-10-22): dragging an edge, a corner or the whole box past the
// image edge stops it at the edge. The opposite edge never moves, the box never flips, and with a ratio lock
// the box stops growing as soon as any edge reaches the border.

const W = 2400;
const H = 1600;

type Rect = { x: number; y: number; w: number; h: number };

async function startCrop(page: Page, ratio: string) {
  const panel = await openImageMode(page, 'Edit');
  await panel.getByRole('button', { name: 'Crop', exact: true }).click();
  await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-crop/);
  await panel.getByLabel('Tool options').getByText('Ratio').locator('..').locator('select').selectOption(ratio);
  await expect(page.locator('.oo-img-canvas')).toHaveAttribute('data-crop', /./);
  return (await settledCrop(page)) as Rect;
}

/** Mouse drag from an image point to a screen offset, in small steps (past the canvas edge is fine). */
async function drag(page: Page, from: Point, by: Point) {
  const start = await screenOf(page, from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + by.x, start.y + by.y, { steps: 16 });
  await page.mouse.up();
  return (await settledCrop(page)) as Rect;
}

const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;

function expectInside(r: Rect) {
  expect(r.x).toBeGreaterThanOrEqual(0);
  expect(r.y).toBeGreaterThanOrEqual(0);
  expect(right(r)).toBeLessThanOrEqual(W);
  expect(bottom(r)).toBeLessThanOrEqual(H);
}

test.describe('Image Tools crop box at the image edge', () => {
  test.beforeEach(async ({ page }) => {
    await openImage(page, W, H);
  });

  test('an edge or corner dragged past the border stops there; the opposite edges stay put', async ({ page }) => {
    const start = await startCrop(page, 'free');
    await settledView(page);

    const left = await drag(page, { x: start.x, y: start.y + start.h / 2 }, { x: -600, y: 0 });
    expect(left.x).toBe(0);
    expect(right(left)).toBe(right(start));
    expect(left.y).toBe(start.y);
    expect(left.h).toBe(start.h);

    const corner = await drag(page, { x: right(left), y: bottom(left) }, { x: 600, y: 600 });
    expect(right(corner)).toBe(W);
    expect(bottom(corner)).toBe(H);
    expect(corner.x).toBe(left.x);
    expect(corner.y).toBe(left.y);

    const top = await drag(page, { x: corner.x + corner.w / 2, y: corner.y }, { x: 0, y: -600 });
    expect(top.y).toBe(0);
    expect(bottom(top)).toBe(H);
    expectInside(top);
  });

  test('dragging an edge across the opposite one stops at a small box instead of flipping', async ({ page }) => {
    const start = await startCrop(page, 'free');
    const { scale } = await settledView(page);
    const shrunk = await drag(page, { x: right(start), y: start.y + start.h / 2 }, { x: -(start.w * scale + 300), y: 0 });
    expect(shrunk.x).toBe(start.x);
    expect(shrunk.w).toBeGreaterThan(0);
    expect(shrunk.w).toBeLessThan(start.w / 10);
    expect(shrunk.y).toBe(start.y);
    expect(shrunk.h).toBe(start.h);
  });

  test('moving the box past the border stops it at the border without resizing it', async ({ page }) => {
    const start = await startCrop(page, 'free');
    const moved = await drag(page, { x: W / 2, y: H / 2 }, { x: -900, y: -900 });
    expect(moved).toEqual({ x: 0, y: 0, w: start.w, h: start.h });
    const back = await drag(page, { x: moved.w / 2, y: moved.h / 2 }, { x: 2000, y: 2000 });
    expect(back).toEqual({ x: W - start.w, y: H - start.h, w: start.w, h: start.h });
  });

  test('with a ratio lock the box keeps its ratio and stops growing when any edge reaches the border', async ({ page }) => {
    const start = await startCrop(page, '1:1');
    expect(start.w).toBe(start.h);

    const corner = await drag(page, { x: right(start), y: bottom(start) }, { x: 900, y: 300 });
    expect(corner.x).toBe(start.x);
    expect(corner.y).toBe(start.y);
    expect(Math.abs(corner.w - corner.h)).toBeLessThanOrEqual(1);
    expectInside(corner);
    expect(bottom(corner)).toBe(H);

    const edge = await drag(page, { x: corner.x, y: corner.y + corner.h / 2 }, { x: -1200, y: 0 });
    expect(right(edge)).toBe(right(corner));
    expect(Math.abs(edge.w - edge.h)).toBeLessThanOrEqual(1);
    expectInside(edge);
    expect(edge.y === 0 || bottom(edge) === H || edge.x === 0).toBe(true);
  });
});
