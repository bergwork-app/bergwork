import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

// T-IMG-2: the wheel can zoom at the pointer (CAD style, like Fernwork's PDF Tools). Fernwork's Image Pro starts in that
// mode; berg:work Image keeps the scrolling wheel by default. Both have the switch "Mouse wheel: Scroll | Zoom".

test.use({ viewport: { width: 1440, height: 900 } });

async function newCanvas(page: import('@playwright/test').Page) {
  await mountForTest(page);
  await page.getByTestId('widthInput').fill('400');
  await page.getByTestId('heightInput').fill('300');
  await page.getByTestId('createCanvas').click();
  await expect(page.getByTestId('zoomStatus')).not.toHaveText('–');
}

const view = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const s = (window as any).__editorForTests.session;
  return { zoom: s.viewport.zoom as number, pan: { ...s.viewport.pan } as { x: number; y: number }, pixelsPer: s.viewport.pointsPerPixel as number, size: { ...s.viewport.viewSize } };
});
const pixelAt = (page: import('@playwright/test').Page, x: number, y: number) => page.evaluate(([px, py]) => {
  const s = (window as any).__editorForTests.session;
  return s.viewport.documentPoint({ x: px, y: py }, s.document) as { x: number; y: number };
}, [x, y]);

test('berg:work Image keeps a scrolling wheel until the switch says Zoom; then the wheel zooms at the pointer', async ({ page }) => {
  await newCanvas(page);
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const at = { x: pane.x + pane.width / 2 + 70, y: pane.y + pane.height / 2 + 40 };
  await page.mouse.move(at.x, at.y);
  const start = await view(page);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await view(page)).pan.y).not.toBe(start.pan.y);
  expect((await view(page)).zoom).toBe(start.zoom);

  await page.getByRole('radio', { name: 'Zoom' }).click();
  await expect(page.getByRole('radio', { name: 'Zoom' })).toHaveAttribute('aria-checked', 'true');
  await page.mouse.move(at.x, at.y);
  const local = { x: at.x - pane.x, y: at.y - pane.y };
  const before = await view(page);
  const under = await pixelAt(page, local.x, local.y);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await view(page)).zoom).toBeGreaterThan(before.zoom * 1.1);
  const after = await view(page);
  const still = await pixelAt(page, local.x, local.y);
  expect(Math.abs(still.x - under.x) * after.pixelsPer).toBeLessThan(2);
  expect(Math.abs(still.y - under.y) * after.pixelsPer).toBeLessThan(2);

  // Shift+wheel moves sideways without zooming.
  const zoomed = after;
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 40);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await view(page)).pan.x).not.toBe(zoomed.pan.x);
  expect((await view(page)).zoom).toBe(zoomed.zoom);
});
